"""Read back a stopped, synthetic Windows pair fixture. Never open bootstrap files."""
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from pathlib import Path


class VerificationError(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise VerificationError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def instant_ms(created):
    instant = datetime.fromisoformat(created.replace("Z", "+00:00"))
    require(instant.tzinfo is not None, "Audit timestamp has no time zone")
    return round(instant.timestamp() * 1000)


def verify_restart(details, finished, launches, timestamps, *, pending=False):
    restart = details["agencyRestart"]
    old, new = restart["originalPid"], restart["replacementPid"]
    require(len(launches) == (7 if pending else 6) and all(type(row[key]) is int and row[key] > 0
                                      for row in launches for key in ("pid", "started", "exited")),
            "Invalid client process record")
    require(all(type(pid) is int and pid > 0 for pid in (old, new)) and old != new and
            new not in {row["pid"] for row in launches[2:]} and
            old not in {row["pid"] for row in launches},
            "Agency process identity mismatch")
    offline, ready = restart["offlineAt"], restart["readyAt"]
    require(all(type(restart[key]) is int for key in
                ("offlineAt", "readyAt", "closedAt", "unavailable", "unauthenticated", "exitCode")) and
            restart["unavailable"] == 502 and restart["unauthenticated"] == 401 and restart["exitCode"] == 0 and
            finished < offline < ready <= launches[2]["started"] and
            launches[-1]["exited"] <= restart["closedAt"], "Missing disconnected restart")
    # After the restart, either the peer replays both requests, or only
    # the owner writes (revoke, create a discussion, sign out).
    phases = [0] * 6 + [1, 1] + ([3, 6, 6] if pending else [2, 2, 3, 5])
    require(len(timestamps) == len(phases), "Restart requires both enrollment and mail")
    for created, phase in zip(timestamps, phases):
        when = instant_ms(created)
        require(launches[phase]["started"] <= when <= launches[phase]["exited"],
                "Command outside client lifetime")
    # The two probes bracket the handoff. They do not time the exact outage.
    return {"restartVerified": True, "probeIntervalMs": ready - offline,
            "postRestartCommands": 3 if pending else 4, "replacementExit": 0}


def verify_pending(db, details, launches, run, sent, threads):
    original, followup = threads
    require(original["id"] == run["threadId"] and original["roomId"] == run["roomId"] == followup["roomId"] and
            original["title"] == "One request" and followup["title"] == "Owner continuity" and
            launches[-1]["started"] <= instant_ms(followup["createdAt"]) <= launches[-1]["exited"],
            "Owner did not create a discussion after denial")
    keys = [run["requestKey"], sent["id"].removeprefix("communication:" + run["roomId"] + ":")]
    require(all(keys) and len(set(keys)) == 2 and
            details["pendingRevocation"]["keyDigest"] == sha(json.dumps(keys, separators=(",", ":")).encode()),
            "Restored pending requests differ from persisted admissions")
    # One anonymous TLS probe per engine, plus the revoked restore. The
    # proxy also probes before the first engine and during the handoff.
    denied = db.execute("SELECT created_at, data FROM events WHERE type='security.auth_denied' ORDER BY id")
    times = []
    for created, data in denied:
        event = json.loads(data)
        require(event["route"] == "/api/session" and event["method"] == "GET", "Unexpected denied operation")
        times.append(instant_ms(created))
    require(len(times) == 10 and times[0] <= launches[0]["started"] and
            launches[1]["exited"] <= times[3] <= launches[2]["started"], "Missing proxy probes")
    for at, phase in zip(times[1:3] + times[4:], [0, 1, 2, 3, 4, 4, 5, 6]):
        require(launches[phase]["started"] <= at <= launches[phase]["exited"], "Denial outside client lifetime")


def verify(root, report_path, *, require_restart=False, require_pending=False):
    report_bytes = report_path.read_bytes()
    report = json.loads(report_bytes)
    cluster = report["recoveryCluster"]
    require(report["result"] == report["clusterCleanup"] == "PASS" and
            report["cleanup"].startswith("PASS:") and report["postgresCleanup"]["realmRows"] == 0 and
            cluster["fastStop"] == 0 and cluster["finalStatus"] == 3, "Unconfirmed shutdown")
    details = report["checks"][-1]["details"]
    require(re.fullmatch(r"api-[a-zA-Z0-9]{6}", details["agency"]), "Unexpected agency directory")
    path = root / details["agency"] / "agency.sqlite"
    require(path.resolve(strict=True) == path and path.is_file(), "Unexpected database location")
    # These client observations have no equivalent in SQLite. Refuse missing
    # or contradictory evidence even when the service committed both revocations.
    require(details["pkce"] == "S256" and details["otpLogins"] == 2 and
            details["providerSessions"] == [1, 1] and details["rejectedUntrustedTLS"] is True and
            details["authenticatedSessions"] == [200] * 6 + [401, 200] and
            details["peerRestore"] == 401 and details["ownerStillAuthorized"] is True and
            details["separateDrafts"] is True and details["rotatedBoth"] is True and
            details["vaultCleanup"] is True and details["localRevocations"] == 2 and
            details["providerRetirement"] == "pending until disposable realm removal",
            "Unexpected authentication, local cleanup or revocation evidence")
    launches = details["launches"]
    pending = report.get("pendingRevocationRequired", False)
    require(type(pending) is bool and pending == ("pendingRevocation" in details) and
            (not pending or (report.get("restartRequired") is True and not require_restart)) and
            (pending or not require_pending), "Pending revocation profile mismatch")
    phases = (["prepare", "submit", "pending", "revoke", "denied", "purged", "logout"] if pending else
              ["prepare", "submit", "retry", "revoke", "denied", "logout"])
    require([p["phase"] for p in launches] == phases
            and all(p["started"] < p["exited"] for p in launches)
            and all(a["exited"] <= b["started"] for a, b in zip(launches, launches[1:])),
            "Client sequence changed")

    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
                not db.execute("PRAGMA foreign_key_check").fetchall(), "SQLite integrity failure")

        def rows(table):
            return [json.loads(row[0]) for row in db.execute("SELECT data FROM " + table + " ORDER BY rowid")]

        def events(kind):
            return [json.loads(row[0]) for row in db.execute(
                "SELECT data FROM events WHERE type=? ORDER BY id", ("security." + kind,))]

        (run,), (job,), (usage,), (artifact,) = map(rows, ("runs", "jobs", "usage", "artifacts"))
        requests = rows("requests")
        request, = [r for r in requests if r.get("runId") == run["id"]]
        # The original two-installation check contained just the discussion run.
        # Require both pieces of evidence for the extended Inbox exercise.
        mail = "mailCodes" in details
        require(mail == ("mailHistory" in details) and len(requests) == 1 + int(mail),
                "Unexpected request count")
        if mail:
            (message,), (delivery,), (agent,) = map(rows, ("communications", "deliveries", "agents"))
            sent, = [r for r in requests if r.get("communicationId") == message["id"]]
            require(sent["id"].startswith("communication:" + run["roomId"] + ":") and
                    message["kind"] == "work_request" and message["sender"] == {"kind": "human"} and
                    message["roomId"] == delivery["roomId"] == run["roomId"] == agent["roomId"] and
                    message["threadId"] == delivery["threadId"] == run["threadId"] and
                    message["recipientAgentIds"] == [agent["id"]] and delivery["agentId"] == agent["id"] and
                    delivery["communicationId"] == message["id"] and delivery["status"] == "delivered" and
                    "taskId" not in delivery and not rows("agent_tasks"), "Unexpected delivery or activation")
            content = [message["id"], delivery["id"], agent["id"], message["body"]]
            require(sha(json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode()) == details["mailHistory"],
                    "Inbox history mismatch")
        prompt, response = rows("messages")
        require(run["state"] == job["state"] == "completed" and
                run["invocations"] == job["attempts"] == job["accountedAttempt"] == 1 and
                usage["costUsd"] == run["spentUsd"] == run["reservedUsd"] == 0 and not usage["estimated"] and
                request["id"] == run["requestKey"] and prompt["id"] == run["promptMessageId"] and
                all(item["runId"] == run["id"] for item in (request, job, usage, artifact, response)) and
                usage["jobId"] == job["id"] == response["jobId"] and job["messageId"] == response["id"] and
                response["content"] == artifact["content"], "Inconsistent job or usage")
        projection = [run["id"], [prompt["id"], prompt["content"]], [response["id"], response["content"]]]
        require(sha(json.dumps(projection, ensure_ascii=False, separators=(",", ":")).encode()) == details["history"],
                "Client history mismatch")
        finished = round(datetime.fromisoformat(run["updatedAt"].replace("Z", "+00:00")).timestamp() * 1000)
        elapsed = finished - launches[1]["exited"]
        require(0 < elapsed == details["exitToCompletionMs"] and finished < launches[2]["started"],
                "Missing interval with both clients closed")

        owner, peer = rows("security_devices")
        require(issuer_matches(report, rows("security_cleanup"), [owner, peer]), "Retirement binding mismatch")
        expected = [(owner["id"], "/api/rooms", 201), (owner["id"], "/api/rooms/:id/threads", 201),
                    (owner["id"], "/api/rooms/:id/agents", 201), (peer["id"], "/api/threads/:id/runs", 503),
                    (owner["id"], "/api/devices/:id/revoke", 200), (owner["id"], "/api/session/logout", 200)]
        if pending:
            expected.insert(-1, (owner["id"], "/api/rooms/:id/threads", 201))
        else:
            expected.insert(4, (peer["id"], "/api/threads/:id/runs", 201))
        results = events("command_result")
        def command_identity(event):
            return tuple(event[key] for key in ("requestId", "deviceId", "accountId", "route", "method"))

        require([command_identity(e) for e in results] ==
                [command_identity(e) for e in events("command_attempt")] and
                len({e["requestId"] for e in results}) == len(results), "Command audit mismatch")
        actual = [(r["deviceId"], r["route"], r["statusCode"]) for r in results]
        if mail:
            route = "/api/rooms/:roomId/communications"
            expected.insert(3, (peer["id"], route, 503))
            if not pending:
                expected.insert(6, (peer["id"], route, 201))
            require([code for _, path, code in actual if path == route] == details["mailCodes"],
                    "Inbox receipt mismatch")
        run_codes = [code for _, path, code in actual if path == "/api/threads/:id/runs"]
        grants = rows("security_enrollments")
        invited = "enrollment" in details
        require(len(grants) == int(invited) and invited == ("enrollmentTrace" in report),
                "Enrollment evidence missing or inconsistent")
        if invited:
            require(mail, "Inbox evidence missing for enrolled device")
            invite = details["enrollment"]
            calls = [["token", 200], ["create", 201], ["read", 200],
                     ["enforce", 200], ["read", 200], ["read", 200]]
            require(report["enrollmentTrace"] == invite["provider"] == calls and
                    invite["restrictedRole"] == "create-client" and invite["denied"] == [403] * 6 and
                    invite["outOfProfile"] == 403 and invite["anonymous"] in (400, 401, 403),
                    "Registration authority or profile check failed")
            grant, = grants
            require(grant["state"] == "consumed" and grant["createOutstanding"] is False and
                    "secretHash" not in grant and grant["claimAttempts"] == 1 and
                    grant["actorDeviceId"] == owner["id"] and grant["deviceId"] == peer["id"] and
                    grant["clientId"] == peer["clientId"] and grant["idpClientId"] == peer["idpClientId"] and
                    grant["epoch"] == peer["epoch"] == owner["epoch"] and
                    grant["issuer"] == "https://127.0.0.1:18181/realms/" + report["realm"] and
                    grant["platform"] == "windows" and grant["redirectUri"] == "http://127.0.0.1:18282/callback" and
                    grant["createdAt"] <= grant["consumedAt"] < grant["expiresAt"] == grant["createdAt"] + 600000 and
                    launches[0]["started"] <= grant["createdAt"] <= launches[0]["exited"] and
                    launches[1]["started"] <= grant["consumedAt"] <= launches[1]["exited"],
                    "Enrollment binding or expiration mismatch")
            for stage in ("reserved", "provisioning", "ready", "claim_attempt", "consumed"):
                entry, = events("enrollment_" + stage)
                require(entry["enrollmentId"] == grant["id"], "Unexpected enrollment event")
                if stage in ("reserved", "consumed"):
                    require(entry["actorDeviceId"] == owner["id"], "Wrong enrolling installation")
            require(entry["deviceId"] == peer["id"] and not events("enrollment_uncertain") and
                    not events("enrollment_retired"), "Unexpected enrollment outcome")
            routes = ["/api/enrollments"] + ["/api/enrollments/:id/delivery"] * 2 + ["/api/enrollments/claim"] * 2
            codes = [200, 200, 409, 200, 409]
            outcomes = events("enrollment_http_result")
            require([e["requestId"] for e in outcomes[:3]] == [e["requestId"] for e in results[3:6]] and
                    len({e["requestId"] for e in outcomes}) == len(routes) and invite["codes"] == codes and
                    [(e["method"], e["route"], e["statusCode"]) for e in outcomes] ==
                    list(zip(["POST"] * 5, routes, codes)), "Unexpected enrollment audit")
            expected[3:3] = [(owner["id"], path, code) for path, code in zip(routes[:3], codes[:3])]
        require(actual == expected and run_codes == details["responseCodes"],
                "Unexpected command, actor or receipt")
        restart = report.get("restartRequired", False)
        require(type(restart) is bool and restart == ("agencyRestart" in details) and
                (restart or not require_restart), "Restart evidence missing or inconsistent")
        restart_proof = {}
        if restart:
            require(mail and invited and "scripts/support/reopened-agency.mjs" in report["sourceFiles"],
                    "Restart evidence is incomplete")
            timestamps = db.execute("SELECT created_at FROM events WHERE type='security.command_result' ORDER BY id")
            restart_proof = verify_restart(details, finished, launches, [row[0] for row in timestamps], pending=pending)
            if pending:
                verify_pending(db, details, launches, run, sent, rows("threads"))
                restart_proof.update(pendingKeysMatched=2, replays=0, ownerWriteAfterDenial=True)
        require([(e["actorDeviceId"], e["deviceId"]) for e in events("device_revoked")] ==
                [(owner["id"], peer["id"]), (owner["id"], owner["id"])], "Unexpected revocation order")
    return {"reportSha256": sha(report_bytes), "integrity": "ok", "commands": len(actual), **restart_proof,
            "submissions": details["responseCodes"], "invocations": run["invocations"],
            **({"enrollment": codes, "consumed": 1} if invited else {}),
            **({"passiveDeliveries": 1, "inboxReceipts": details["mailCodes"], "activations": 0} if mail else {}),
            "closedToFinishMs": elapsed, "finishToNextStartMs": launches[2]["started"] - finished,
            "historySha256": details["history"], "revoked": 2}


def issuer_matches(report, jobs, devices):
    issuer = "https://127.0.0.1:18181/realms/" + report["realm"]
    return (len(jobs) == 2 and all(len({d[key] for d in devices}) == 2 for key in ("id", "clientId", "idpClientId"))
            and all(d["state"] == "revoked" and d["idpCleanup"] == "pending" and
                    any(j["issuer"] == issuer and j["deviceId"] == d["id"] and j["clientId"] == d["clientId"]
                        and j["idpClientId"] == d["idpClientId"] and j["state"] == "pending" for j in jobs)
                    for d in devices))


if __name__ == "__main__":
    try:
        strict = sys.argv[1:2] == ["--require-restart"]
        pending = sys.argv[1:2] == ["--require-revoke-pending"]
        root_path, receipt = map(Path, sys.argv[2:] if strict or pending else sys.argv[1:])
        print(json.dumps(verify(root_path.resolve(strict=True), receipt, require_restart=strict,
                                require_pending=pending)))
    except VerificationError as exc:
        sys.exit(str(exc))
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError, sqlite3.Error):
        sys.exit("Unable to verify the supplied fixture")
