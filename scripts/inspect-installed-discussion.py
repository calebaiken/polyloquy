"""Read a stopped Windows roundtable fixture and compare it to the Activity tab."""
import argparse
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import sqlite3


def require(condition, description):
    if not condition:
        raise ValueError(description)


def millis(value):
    instant = datetime.fromisoformat(value)
    require(instant.utcoffset() is not None, "Expected an absolute timestamp")
    return int(instant.timestamp() * 1000)


def inspect(root, displayed_id):
    def load(name):
        return json.loads((root / name).read_text(encoding="utf-8-sig"))

    ready = load("ready.json")
    observed = load("observed.json")
    first = load("installation/result.json")
    second = first["relaunch"]
    require(first["result"] == "PASS_START_LAUNCH" and first["finalProductState"] == -1 and
            first["uninstallExitCode"] == 0 and first["preservedUnownedFile"] is True, "Incomplete MSI lifecycle")
    require(first["registeredVersion"] == "0.1.15" and first["msiSha256"] ==
            "7531d26cde43c3e411a59454ceafa81e7813a6ff5a6d4355594a86ae9a175180", "Unexpected MSI")
    for launch in (first, second):
        require(launch["verifiedFiles"] == 18 and launch["windowExitCode"] == 0 and
                len(launch["localCrtModules"]) == 3 and launch["observation"]["pid"] == launch["pid"],
                "Incomplete launch evidence")
    require(observed["serverPid"] == ready["serverPid"], "Server changed during test")
    require(first["observation"].get("endRequested") is True, "Missing server request to close the client")
    exited, reopened = millis(first["exitedUtc"]), millis(second["startedUtc"])
    require(observed["attempts"] == len(observed["postTimes"]) == 1, "Repeated or missing submission")
    submitted, = observed["postTimes"]
    edited, = observed["editTimes"]
    require(observed["readTimes"] and reopened <= observed["readTimes"][0] <= edited <= millis(second["exitedUtc"]),
            "Profile edit must follow a discussion read after relaunch")
    require(millis(first["startedUtc"]) <= submitted < exited < reopened, "Incorrect submission or exit times")

    path = (root / "forum.sqlite").resolve(strict=True)
    for suffix in (".lock", "-wal", "-shm", "-journal"):
        require(not Path(str(path) + suffix).exists(), "Require stopped and checkpointed fixture")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)] and
                not db.execute("PRAGMA foreign_key_check").fetchall(), "Invalid SQLite fixture")

        def rows(table):
            return [json.loads(row[0]) for row in db.execute(f"SELECT data FROM {table} ORDER BY rowid")]

        run, = rows("runs")
        request, = rows("requests")
        require(displayed_id == request["runId"] == run["id"] and request["id"] == run["requestKey"] and
                run["threadId"] == ready["threadId"] and run["roomId"] == ready["roomId"], "Wrong discussion or request")
        require(run["state"] == "completed" and run["mode"] == "roundtable" and
                run["invocations"] == run["limits"]["maxInvocations"] == 4 and run["limits"]["maxRetries"] == 0 and
                run["limits"]["rounds"] == 2 and run["spentUsd"] == run["reservedUsd"] == 0, "Unexpected run limits or cost")
        speakers = run["participants"]
        ids = [speaker["agentId"] for speaker in speakers]
        require(len(set(ids)) == 2 and [speaker["label"] for speaker in speakers] == ["Reviewer", "Analyst"] and
                all(s["agentVersion"] == 1 and s["modelId"] == "mock-alpha" for s in speakers), "Unexpected profile order")
        profiles = {a["id"]: a for a in rows("agents")}
        require(set(profiles) == set(ids) and
                [(profiles[i]["label"], profiles[i]["version"]) for i in ids] ==
                [("Reviewer", 1), ("Analyst prime", 2)], "Profile history mismatch")
        require(observed["readTimes"][0] <= millis(profiles[ids[1]]["updatedAt"]) <= edited, "Edit outside second launch")
        prompt, *replies = rows("messages")
        require(prompt["id"] == run["promptMessageId"] and prompt["content"] == "Review the orbital period" and
                [m["agentId"] for m in replies] == ids * 2 and
                all(m["agentVersion"] == 1 and m["status"] == "complete" for m in replies),
                "Prompt or response order differs")
        jobs, usage, artifacts = rows("jobs"), rows("usage"), rows("artifacts")
        require(len(jobs) == len(usage) == len(artifacts) == 4 and not rows("approvals"), "Unexpected work count")
        require(all(row["runId"] == displayed_id for row in jobs + usage + artifacts + replies), "Unexpected run link")
        require({u["jobId"] for u in usage} == {j["id"] for j in jobs} == {m["jobId"] for m in replies} and
                all(j["attempts"] == j["accountedAttempt"] == 1 and j["state"] == "completed" for j in jobs),
                "Missing or repeated attempt")
        require(all(not u["estimated"] and u["costUsd"] == 0 for u in usage), "Expected measured zero-price mock calls")
        require(sorted(a["name"] for a in artifacts) ==
                sorted(f"{s['label']} - response {n}" for s in speakers for n in (1, 2)),
                "Historical artifact labels changed")
        require(sorted(a["content"] for a in artifacts) == sorted(m["content"] for m in replies),
                "Artifact text differs from the recovered conversation")
        completed, = [row[0] for row in db.execute(
            """SELECT created_at FROM events WHERE run_id=? AND type='run.updated'
               AND json_extract(data,'$.state')='completed'""", (displayed_id,))]
        require(all(exited < millis(t) < reopened
                    for t in [completed, run["updatedAt"]] + [item["createdAt"] for item in usage + artifacts]),
                "Work did not finish entirely within the client absence")
    return {"run": displayed_id, "version": first["registeredVersion"], "usageRecords": len(usage),
            "matchingArtifacts": len(artifacts), "exitToCompletionMs": millis(run["updatedAt"]) - exited,
            "completionToRelaunchMs": reopened - millis(run["updatedAt"])}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("displayed_run_id", help="ID read from Activity after relaunch")
    args = parser.parse_args()
    print(json.dumps(inspect(args.evidence, args.displayed_run_id)))
