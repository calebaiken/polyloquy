"""Read-only check of the stopped registration fault fixture. No credential output."""
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import contextmanager, closing
from pathlib import Path

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
LABELS = ["lost-create", "lost-update", "cancel-update", "control"]


class VerificationError(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise VerificationError(reason)


@contextmanager
def readonly(path):
    require(path.is_file() and path.resolve(strict=True) == path and path.stat().st_nlink == 1,
            "Unexpected database path")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
                not db.execute("PRAGMA foreign_key_check").fetchall(), "Integrity check failed")
        yield db


def check_build(build, report):
    expected = {"scripts/keycloak-profile.mjs", "scripts/support/identity-forms.mjs",
                "scripts/verify-keycloak.mjs", "server/security.ts", "server/app.ts",
                "scripts/postgres-lab.mjs", "scripts/start-keycloak-postgres-lab.ps1"}
    expected.update("scripts/support/" + name + ".mjs" for name in
                    ["registration-faults", "registration-worker", "identity-cluster", "enrollment-lab"])
    expected.update("dist/server/" + name + ".js" for name in
                    ["app", "storage", "security", "enrollment", "enrollment-http", "enrollment-state",
                     "enrollment-vault", "enrollment-profile", "enrollment-coordinator", "enrollment-claim",
                     "keycloak-enrollment"])
    require(set(report["sourceFiles"]) == expected, "Missing or extra build inputs")
    for name in expected:
        path = build / name
        require(path.resolve(strict=True) == path and path.is_file() and
                hashlib.sha256(path.read_bytes()).hexdigest() == report["sourceFiles"][name],
                "Source or executable changed")


def check_commands(events, owner, account, paths, codes):
    attempts, results, http = map(events, ("command_attempt", "command_result", "enrollment_http_result"))
    completed = sum(code is not None for code in codes)
    require(len(attempts) == len(paths) == len(codes) and len(results) == len(http) == completed,
            "Missing or unexpected audit observations")
    request_ids = [r["requestId"] for r in attempts]
    require(len(set(request_ids)) == len(paths) and all(UUID.fullmatch(v) for v in request_ids),
            "Request ID reused or malformed")
    operator = dict(deviceId=owner["id"], accountId=account)
    finished = 0
    for i, (path, code) in enumerate(zip(paths, codes)):
        admission = dict(requestId=request_ids[i], method="POST", route=path)
        require(attempts[i] == admission | operator, "Command admission mismatch")
        if code is not None:
            outcome = dict(admission, statusCode=code)
            require(results[finished] == outcome | operator and http[finished] == outcome,
                    "Command and enrollment receipts differ")
            finished += 1
    return request_ids


def agency_readers(db):
    def rows(table):
        return [json.loads(r[0]) for r in db.execute("SELECT data FROM " + table + " ORDER BY rowid")]

    def events(name):
        return [json.loads(r[0]) for r in db.execute(
            "SELECT data FROM events WHERE type=? ORDER BY id", ("security." + name,))]

    return rows, events


def check_crashes(folder, issuer, details):
    before = details["before"]
    require(len(before) == len(set(before)) == 3 and all(UUID.fullmatch(v) for v in before)
            and details["after"] == before and details["flags"] == ["false", "true"],
            "Interrupted issuer inventory mismatch")
    workers = details["workers"]
    require(len(workers) == len({w["pid"] for w in workers}) == 4
            and all(type(w["pid"]) is int and w["pid"] > 0 for w in workers), "Invalid process history")
    create = [["token", 200], ["create", 201]]
    update = create + [["read", 200], ["enforce", 200]]
    route = "/api/enrollments"
    paths = [route, route, route + "/:id/delivery", route + "/:id/retire", route]
    statuses = [503, 409, 200, 503]
    reservations, requests = [], []
    for i, label in enumerate(["crash-create", "crash-update"]):
        stopped, retry = workers[2 * i:2 * i + 2]
        require(stopped == dict(pid=stopped["pid"], phase=label, provider=[create, update][i],
                                codes=[], exitCode=86) and
                retry == dict(pid=retry["pid"], phase="blocked", provider=[], codes=statuses),
                "Crash or blocked retry trace mismatch")
        with readonly(folder / label / "agency/agency.sqlite") as db:
            rows, events = agency_readers(db)
            owner, = rows("security_devices")
            grant, = rows("security_enrollments")
            reservations.append(grant)
            require(owner["state"] == "active" and owner["idpClientId"] == before[0]
                    and not rows("runs") and not rows("jobs"), "Unexpected grant or work")
            require(grant["label"] == label and grant["state"] == "retired"
                    and grant["reason"] == "operator_retired" and grant["createOutstanding"] is True
                    and grant["issuer"] == issuer and grant["actorDeviceId"] == owner["id"]
                    and grant["epoch"] == owner["epoch"] and grant["deviceId"] != owner["id"]
                    and grant["clientId"] != owner["clientId"] and grant["platform"] == "windows"
                    and grant["redirectUri"] == "http://127.0.0.1:18282/callback"
                    and not set(grant).intersection(["idpClientId", "profileHash", "secretHash",
                                                     "claimAttempts", "consumedAt"]),
                    "Outstanding registration was cleared or adopted")
            history = [r[0] for r in db.execute(
                "SELECT type FROM events WHERE type GLOB 'security.enrollment_*' "
                "AND type != 'security.enrollment_http_result' ORDER BY id")]
            require(history == ["security.enrollment_" + k for k in ("reserved", "provisioning", "retired")],
                    "Unexpected state history after interruption")
            for k in history:
                event, = events(k.removeprefix("security."))
                require(event["enrollmentId"] == grant["id"] and
                        event.get("actorDeviceId", owner["id"]) == owner["id"], "Wrong reservation history")
            # Only the first POST died without an HTTP result. Correlate each
            # later attempt to its own response and to the original operator.
            requests.extend(check_commands(events, owner, grant["accountId"], paths, [None, *statuses]))

        with readonly(folder / label / "custody/credentials.sqlite") as db:
            require(db.execute("SELECT issuer FROM vault_binding").fetchall() == [(issuer,)], "Vault issuer mismatch")
            record, = db.execute("SELECT enrollment_id,client_id,data FROM registration_credentials").fetchall()
            key, client, data = record
            entry = json.loads(data)
            target = dict(enrollmentId=grant["id"], **{k: grant[k] for k in (
                "clientId", "deviceId", "issuer", "platform", "redirectUri")})
            require(key == grant["id"] and client == grant["clientId"] and entry["target"] == target
                    and entry["cleanupAttempts"] == 0 and entry["phase"] == ["creating", "captured"][i],
                    "Interrupted credential custody mismatch")
            if i == 0:
                require(not set(entry).intersection(["registrationToken", "observedId", "observedClientId"]),
                        "Adopted lost creation response")
            else:
                require(entry["observedClientId"] == client and entry["observedId"] == before[i + 1]
                        and 32 <= len(entry["registrationToken"]) <= 16384, "Missing pre-update credential")
    require(len(set(requests)) == 10 and all(reservations[0][k] != reservations[1][k] for k in
            ("id", "agencyId", "clientId", "requestKey", "deviceId")), "Reused fixture identity")
    return dict(abruptExits=2, attempts=len(requests), responses=8, newGrants=0,
                outstandingAfterRetirement=2, retryDispatches=0, unresolvedBeforeRealmRemoval=2)


def verify(root, report, *, abrupt=False):
    cluster = report["recoveryCluster"]
    checks = report["checks"]
    require(report["result"] == report["clusterCleanup"] == "PASS" and
            len(checks) == 5 and all(item["status"] == "PASS" for item in checks) and
            report["cleanup"].startswith("PASS:") and report["postgresCleanup"]["realmRows"] == 0 and
            cluster["fastStop"] == 0 and cluster["finalStatus"] == 3 and
            re.fullmatch(r"dr-[a-zA-Z0-9]{6}", cluster["folder"]), "Unconfirmed fixture or shutdown")
    require(report["realm"].startswith("polyloquy-e1-") and UUID.fullmatch(report["realm"][len("polyloquy-e1-"):]),
            "Unexpected realm")
    require(re.fullmatch(r"keycloak-postgres-runtime-[0-9a-f-]{36}", root.name) and
            root.resolve(strict=True) == root, "Unexpected fixture root")
    folder = root / cluster["folder"]
    issuer = "https://127.0.0.1:18181/realms/" + report["realm"]
    details = checks[-1]["details"]
    evidence = details["evidence"]
    require(evidence["restrictedRole"] == "create-client" and evidence["denied"] == [403] * 6 and
            evidence["outOfProfile"] == 403 and evidence["anonymous"] in (400, 401, 403), "Unexpected authority")
    if abrupt:
        require(checks[-1]["name"] == "Abrupt registration process exit and blocked retries",
                "Wrong interruption mode")
        return check_crashes(folder, issuer, details)
    require(checks[-1]["name"] == "Registration loss, cancellation, restart and orphan retirement",
            "Wrong interruption mode")
    before, after, final = (details[key] for key in ("before", "after", "ids"))
    require(len(before) == len(set(before)) == 4 and all(UUID.fullmatch(id_) for id_ in before) and
            after == before[:3] + [None] and final == after + [final[-1]] and
            UUID.fullmatch(final[-1]) and final[-1] not in before and
            details["flags"] == ["false", "true", "true"], "Provider inventory mismatch")

    workers = details["workers"]
    create = [["token", 200], ["create", 201]]
    update = create + [["read", 200], ["enforce", 200]]
    expected = [("issue", [503] * 3, create + update * 2),
                ("recover", [200, 409, 200] * 3, [["read", 200], ["remove", 204]]),
                ("control", [200, 200, 409, 200], update + [["read", 200]])]
    require(len({w["pid"] for w in workers}) == 3 and all(type(w["pid"]) is int and w["pid"] > 0 for w in workers)
            and [(w["phase"], w["codes"], w["provider"]) for w in workers] == expected,
            "Worker or upstream request mismatch")

    with readonly(folder / "agency/agency.sqlite") as db:
        rows, events = agency_readers(db)

        owner, = rows("security_devices")
        require(owner["state"] == "active" and owner["idpClientId"] == before[0] and
                not rows("runs") and not rows("jobs"), "Unexpected grant or work")
        grants = rows("security_enrollments")
        require([g["label"] for g in grants] == LABELS and
                all(len({g[k] for g in grants}) == 4 for k in ["id", "clientId", "requestKey", "deviceId"]),
                "Missing or repeated reservation")
        ids = [g["id"] for g in grants]
        for i, g in enumerate(grants):
            require(g["state"] == "retired" and g["reason"] == "operator_retired" and
                    g["issuer"] == issuer and g["actorDeviceId"] == owner["id"] and
                    g["epoch"] == owner["epoch"] and g["clientId"] != owner["clientId"] and
                    g["deviceId"] != owner["id"] and g["platform"] == "windows" and
                    g["redirectUri"] == "http://127.0.0.1:18282/callback" and
                    g["expiresAt"] - g["createdAt"] == 600000 and g["createOutstanding"] is False and
                    not set(g).intersection(["claimAttempts", "consumedAt", "secretHash"]) and
                    (g.get("idpClientId") == final[-1] if i == 3 else "idpClientId" not in g),
                    "Reservation binding changed")
        for stage, wanted in [("reserved", ids), ("provisioning", ids), ("create_settled", ids),
                              ("uncertain", ids[:3]), ("retired", ids), ("ready", ids[3:]),
                              ("claim_attempt", []), ("consumed", [])]:
            records = events("enrollment_" + stage)
            require([row["enrollmentId"] for row in records] == wanted, "Enrollment state history mismatch")
            if stage in ("reserved", "retired"):
                require(all(row["actorDeviceId"] == owner["id"] for row in records), "Wrong operator")
        route = "/api/enrollments"
        delivery, retire = route + "/:id/delivery", route + "/:id/retire"
        paths = [route] * 3 + [route, delivery, retire] * 3 + [route, delivery, delivery, retire]
        codes = [code for _, statuses, _ in expected for code in statuses]
        request_ids = check_commands(events, owner, grants[0]["accountId"], paths, codes)

    with readonly(folder / "custody/credentials.sqlite") as db:
        require(db.execute("SELECT issuer FROM vault_binding").fetchall() == [(issuer,)], "Vault issuer mismatch")
        records = db.execute("SELECT enrollment_id,client_id,data FROM registration_credentials ORDER BY rowid").fetchall()
        require(len(records) == len(grants), "Missing credential history")
        for i, (key, client, data) in enumerate(records):
            g, entry = grants[i], json.loads(data)
            target = dict(enrollmentId=g["id"], **{k: g[k] for k in (
                "clientId", "deviceId", "issuer", "platform", "redirectUri")})
            require(key == g["id"] and client == g["clientId"] and entry["target"] == target and
                    entry["phase"] == ["uncertain", "uncertain", "delete_acknowledged", "captured"][i] and
                    entry["cleanupAttempts"] == int(i == 2), "Custody record mismatch")
            if i == 0:
                require(not set(entry).intersection(["registrationToken", "observedId", "observedClientId"]),
                        "Lost response unexpectedly adopted")
            else:
                require(entry["observedClientId"] == client and
                        entry["observedId"] == (before[i + 1] if i < 3 else final[-1]) and
                        32 <= len(entry["registrationToken"]) <= 16384, "Missing bound custody")
    return {"commands": len(codes), "uniqueRequestIds": len(set(request_ids)), "interrupted": 3,
            "addedGrants": 0, "newDelivery": 1, "orphanRemoved": 1, "unresolvedBeforeRealmRemoval": 2}


if __name__ == "__main__":
    try:
        raw = Path(sys.argv[2]).read_bytes()
        source = json.loads(raw)
        require(sys.argv[3:] in ([], ["--crash"]), "Invalid verification mode")
        receipt = verify(Path(sys.argv[1]), source, abrupt=bool(sys.argv[3:]))
        check_build(Path(__file__).resolve().parents[1], source)
        print(json.dumps(dict(receipt, reportSha256=hashlib.sha256(raw).hexdigest())))
    except Exception as failure:
        # Never print an upstream payload, SQLite error detail, credential or path.
        reason = str(failure) if isinstance(failure, VerificationError) else "Invalid fixture"
        sys.exit("Registration verification failed. " + reason)
