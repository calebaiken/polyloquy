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


def verify(root, report):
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
        def rows(table):
            return [json.loads(r[0]) for r in db.execute("SELECT data FROM " + table + " ORDER BY rowid")]

        def events(name):
            return [json.loads(r[0]) for r in db.execute(
                "SELECT data FROM events WHERE type=? ORDER BY id", ("security." + name,))]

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
        attempts, results, http = map(events, ("command_attempt", "command_result", "enrollment_http_result"))
        route = "/api/enrollments"
        delivery, retire = route + "/:id/delivery", route + "/:id/retire"
        paths = [route] * 3 + [route, delivery, retire] * 3 + [route, delivery, delivery, retire]
        codes = [code for _, statuses, _ in expected for code in statuses]
        require(len(attempts) == len(results) == len(http) == len(paths), "Missing audit observations")
        request_ids = [r["requestId"] for r in attempts]
        require(len(set(request_ids)) == len(paths) and all(UUID.fullmatch(v) for v in request_ids),
                "Request ID reused or malformed")
        for i, (path, code) in enumerate(zip(paths, codes)):
            admission = dict(requestId=request_ids[i], method="POST", route=path)
            outcome = dict(admission, statusCode=code)
            operator = dict(deviceId=owner["id"], accountId=grants[0]["accountId"])
            require(attempts[i] == admission | operator and results[i] == outcome | operator and http[i] == outcome,
                    "Command and enrollment receipts differ")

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
    return {"commands": len(results), "uniqueRequestIds": len(set(request_ids)), "interrupted": 3,
            "addedGrants": 0, "newDelivery": 1, "orphanRemoved": 1, "unresolvedBeforeRealmRemoval": 2}


if __name__ == "__main__":
    try:
        raw = Path(sys.argv[2]).read_bytes()
        source = json.loads(raw)
        receipt = verify(Path(sys.argv[1]), source)
        check_build(Path(__file__).resolve().parents[1], source)
        print(json.dumps(dict(receipt, reportSha256=hashlib.sha256(raw).hexdigest())))
    except Exception as failure:
        # Never print an upstream payload, SQLite error detail, credential or path.
        reason = str(failure) if isinstance(failure, VerificationError) else "Invalid fixture"
        sys.exit("Registration verification failed. " + reason)
