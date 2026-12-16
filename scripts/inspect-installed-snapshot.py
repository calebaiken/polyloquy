"""Compare a stopped native snapshot exercise with the run IDs seen in Activity."""
import argparse
from contextlib import closing
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import sqlite3


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def inspect(root, msi, completed_id, paused_id):
    def load(name):
        return json.loads((root / name).read_text(encoding="utf-8-sig"))

    ready = load("ready.json")
    observed = load("observed.json")
    launch = load("installation/result.json")
    with msi.open("rb") as stream:
        digest = sha256(stream.read()).hexdigest()
    require(launch["msiSha256"] == observed["msi"] == digest, "Installer mismatch")
    require(launch["result"] == "PASS_START_LAUNCH" and launch["verifiedFiles"] == 18
            and launch["windowExitCode"] == launch["uninstallExitCode"] == 0
            and launch["finalProductState"] == -1, "Incomplete Windows lifecycle")
    start, end = (datetime.fromisoformat(launch[key]).timestamp() * 1000
                  for key in ("startedUtc", "exitedUtc"))
    order = []
    for request in observed["reads"]:
        if start <= request["time"] <= end:
            require(request["native"] is True, "Unexpected legacy read")
            if not order or request["scope"] != order[-1]:
                order.append(request["scope"])
    require(order == ["directory", "small", "archive", "small"], "Missing installed reads")
    sizes = ready["sizes"]
    require(sizes == observed["sizes"] and 0 < sizes["small"] < sizes["archive"]
            < 4 * 1024**2 < sizes["legacy"], "Snapshot size regression")

    path = (root / "forum.sqlite").resolve(strict=True)
    for suffix in (".lock", "-wal", "-journal"):
        require(not Path(str(path) + suffix).exists(), "Stop the agency before inspection")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        def rows(table):
            return [json.loads(data) for data, in db.execute(f"SELECT data FROM {table} ORDER BY rowid")]

        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Database damaged")
        cursor = db.execute("SELECT max(id) FROM events").fetchone()[0]
        require(cursor == ready["cursor"] == observed["cursor"], "New events during review")
        runs = {run["id"]: run for run in rows("runs")}
        require(len(runs) == 2 and set(runs) == {completed_id, paused_id}, "Wrong Activity IDs")
        for key, scope, state, calls in [(completed_id, "small", "completed", 1),
                                         (paused_id, "archive", "paused", 0)]:
            run = runs[key]
            require((run["roomId"], run["threadId"], run["state"], run["invocations"])
                    == (ready["roomId"], ready[scope], state, calls), "Unexpected run state")
        require([u["runId"] for u in rows("usage")] == [completed_id], "Unexpected inference")
        jobs = rows("jobs")
        require(len(jobs) == 2 and {j["runId"]: j["attempts"] for j in jobs}
                == {completed_id: 1, paused_id: 0}, "Unexpected job execution")
        reports = [a for a in rows("artifacts") if a["runId"] == paused_id]
        require(len(reports) == 23, "Missing reports")
        for i, report in enumerate(reports):
            require(report["name"] == f"Report {i + 1}" and report["content"] == chr(65 + i) * 96000,
                    "Report changed or truncated")
        approvals = rows("approvals")
        require(len(approvals) == 24 and all(a["runId"] == paused_id for a in approvals)
                and sum(a["state"] == "executed" for a in approvals) == 23
                and [a["id"] for a in approvals if a["state"] == "pending"] == [ready["pending"]],
                "Approval changed during review")
        messages = [m for m in rows("messages") if m["threadId"] == ready["small"]]
        require(len(messages) == 2 and messages[0]["content"] == "Check the orbital period"
                and messages[0]["id"] == runs[completed_id]["promptMessageId"]
                and messages[1]["runId"] == completed_id and messages[1]["status"] == "complete"
                and messages[0]["id"] in messages[1]["content"], "Unexpected reply history")
    return {"version": launch["registeredVersion"], "msi": digest, "readOrder": order,
            "cursor": cursor, "reports": len(reports), "pending": 1, "invocations": 1}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("msi", type=Path)
    parser.add_argument("completed_id")
    parser.add_argument("paused_id")
    args = parser.parse_args()
    print(json.dumps(inspect(args.directory, args.msi, args.completed_id, args.paused_id)))
