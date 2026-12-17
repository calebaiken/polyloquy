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


def verify(root, report_path):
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
    launches = details["launches"]
    require([p["phase"] for p in launches] == ["prepare", "submit", "retry", "revoke", "denied", "logout"]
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
                    (peer["id"], "/api/threads/:id/runs", 201), (owner["id"], "/api/devices/:id/revoke", 200),
                    (owner["id"], "/api/session/logout", 200)]
        actual = [(r["deviceId"], r["route"], r["statusCode"]) for r in events("command_result")]
        if mail:
            route = "/api/rooms/:roomId/communications"
            expected.insert(3, (peer["id"], route, 503))
            expected.insert(6, (peer["id"], route, 201))
            require([code for _, path, code in actual if path == route] == details["mailCodes"],
                    "Inbox receipt mismatch")
        run_codes = [code for _, path, code in actual if path == "/api/threads/:id/runs"]
        require(actual == expected and run_codes == details["responseCodes"],
                "Unexpected command, actor or receipt")
        require([(e["actorDeviceId"], e["deviceId"]) for e in events("device_revoked")] ==
                [(owner["id"], peer["id"]), (owner["id"], owner["id"])], "Unexpected revocation order")
    return {"reportSha256": sha(report_bytes), "integrity": "ok", "commands": len(actual),
            "submissions": details["responseCodes"], "invocations": run["invocations"],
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
        root_path, receipt = map(Path, sys.argv[1:])
        print(json.dumps(verify(root_path.resolve(strict=True), receipt)))
    except VerificationError as exc:
        sys.exit(str(exc))
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError, sqlite3.Error):
        sys.exit("Unable to verify the supplied fixture")
