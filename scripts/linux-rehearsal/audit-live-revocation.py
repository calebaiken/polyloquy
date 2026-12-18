"""Independent, read-only audit for the Windows live revocation exercise."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(value):
    data = json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(data).hexdigest()


def verify(db, observed):
    def rows(table):
        return [json.loads(row[0]) for row in db.execute("SELECT data FROM " + table + " ORDER BY rowid")]

    def events(kind):
        return [json.loads(row[0]) for row in db.execute(
            "SELECT data FROM events WHERE type=? ORDER BY id", ("security." + kind,))]

    devices = rows("security_devices")
    owner, peer = [r["id"] for r in devices]
    cleanup = rows("security_cleanup")
    require(len(cleanup) == 2 and all(len({d[k] for d in devices}) == 2
            for k in ("id", "clientId", "idpClientId")) and
            all(d["state"] == "revoked" and d["idpCleanup"] == "pending" and
                any(j["deviceId"] == d["id"] and j["clientId"] == d["clientId"] and
                    j["idpClientId"] == d["idpClientId"] and j["state"] == "pending"
                    for j in cleanup) for d in devices), "Device retirement linkage")
    expected = [
        (owner, "/api/rooms", 201),
        (owner, "/api/rooms/:id/threads", 201),
        (owner, "/api/rooms/:id/agents", 201),
        (peer, "/api/rooms/:roomId/communications", 201),
        (peer, "/api/threads/:id/runs", 201),
        (owner, "/api/devices/:id/revoke", 200),
        (owner, "/api/rooms/:id/threads", 201),
        (owner, "/api/session/logout", 200),
    ]
    attempts, results = events("command_attempt"), events("command_result")
    identity = ("requestId", "deviceId", "accountId", "route", "method")
    require([(r["deviceId"], r["route"], r["statusCode"]) for r in results] == expected and
            len({r["requestId"] for r in results}) == len(expected) and
            all(r["method"] == "POST" for r in results) and
            [[r[k] for k in identity] for r in attempts] == [[r[k] for k in identity] for r in results],
            "Unexpected command or replay")
    require([(e["actorDeviceId"], e["deviceId"]) for e in events("device_revoked")] ==
            [(owner, peer), (owner, owner)], "Revocation order")
    first, last = [r[0] for r in db.execute("SELECT id FROM events WHERE type='security.device_revoked' ORDER BY id")]
    require([(e["route"], e["method"]) for e in events("auth_denied")] ==
            [("/api/session", "GET"), ("/api/state", "GET")], "Expected readiness probe and reconnect refusal")
    require(db.execute("SELECT count(*) FROM events WHERE id>? AND id<? AND type='security.auth_denied'",
                       (first, last)).fetchone()[0] == 1, "Denial outside revocation window")

    (run,), (job,), (charge,), (artifact,) = map(rows, ("runs", "jobs", "usage", "artifacts"))
    (mail,), (delivery,), (agent,) = map(rows, ("communications", "deliveries", "agents"))
    prompt, answer = rows("messages")
    require(run["state"] == job["state"] == "completed" and
            run["invocations"] == job["attempts"] == job["accountedAttempt"] == 1 and
            charge["estimated"] is False and charge["costUsd"] == 0 and
            run["promptMessageId"] == prompt["id"] and charge["jobId"] == job["id"] == answer["jobId"] and
            artifact["content"] == answer["content"] and answer["content"] and
            all(r["runId"] == run["id"] for r in (job, charge, answer, artifact)), "Execution linkage")
    require(mail["id"] == delivery["communicationId"] and mail["kind"] == "work_request" and
            mail["roomId"] == delivery["roomId"] == run["roomId"] == agent["roomId"] and
            mail["threadId"] == delivery["threadId"] == run["threadId"] and
            delivery["agentId"] == agent["id"] and mail["recipientAgentIds"] == [agent["id"]] and
            delivery["status"] == "delivered" and "taskId" not in delivery and not rows("agent_tasks"),
            "Passive delivery changed")
    requests = rows("requests")
    sent, = [r for r in requests if r.get("communicationId") == mail["id"]]
    prefix = "communication:" + run["roomId"] + ":"
    require(len(requests) == 2 and sent["id"].startswith(prefix) and
            any(r.get("runId") == run["id"] and r["id"] == run["requestKey"] for r in requests) and
            observed["keys"] == digest([run["requestKey"], sent["id"][len(prefix):]]), "Request identity")
    require(observed["history"] == digest([run["id"], mail["id"],
            [prompt["id"], prompt["content"]], [answer["id"], answer["content"]]]), "History mismatch")
    before, after = rows("threads")
    require(before["id"] == run["threadId"] and after["title"] == "Owner continuity", "Owner continuity")
    interval = db.execute("SELECT id,type FROM events WHERE room_id=? ORDER BY id", (run["roomId"],)).fetchall()
    start, = [i for i, kind in interval if kind == "communication.created"]
    original = [i for i, _ in interval if start <= i < first]
    require(original and observed["peer"] == original, "Missing or extra peer events")
    marker, = [i for i, kind in interval if first < i < last and kind == "thread.created"]
    require(observed["owner"] == original + [marker], "Missing or extra owner events")
    return dict(commands=len(expected), pendingKeys=2, mockInvocations=1, passiveDeliveries=1,
                activations=0, sharedEvents=len(original), ownerOnlyEvents=1, automaticWrites=0,
                pendingRetirements=len(cleanup))


def audit(path, observed):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
                not db.execute("PRAGMA foreign_key_check").fetchall(), "SQLite integrity failure")
        result = verify(db, observed)
        # Prove the checker distinguishes a leaked marker, a missing owner
        # event, a duplicate, an altered request identity and stale history.
        changes = [
            {"peer": observed["owner"]}, {"owner": observed["peer"]},
            {"peer": observed["peer"] * 2}, {"keys": None}, {"history": None},
        ]
        for change in changes:
            try:
                verify(db, {**observed, **change})
            except ValueError:
                continue
            raise ValueError("Corrupt trace accepted")
        return {**result, "negativeChecks": len(changes)}


if __name__ == "__main__":
    try:
        print(json.dumps(audit(Path(sys.argv[1]).resolve(strict=True), json.load(sys.stdin))))
    except Exception as error:
        tb = error.__traceback__
        while tb.tb_next:
            tb = tb.tb_next
        print("Revocation audit failed at line", tb.tb_lineno, type(error).__name__, file=sys.stderr)
        sys.exit(1)
