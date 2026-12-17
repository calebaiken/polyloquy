"""Check a completed rehearsal from the host, after the disposable guest exits."""
import argparse
from contextlib import closing
from hashlib import file_digest
from itertools import zip_longest
import json
from pathlib import Path
import re
import shutil
import sqlite3
from tempfile import TemporaryDirectory


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_stopped_copy(path, immutable):
    # Even a read-only SQLite connection can create the shared-memory index and
    # an empty WAL. Use a private copy for the normal reader to preserve evidence.
    with TemporaryDirectory() as tmp:
        for suffix in ("", ".lock", "-journal", "-wal", "-shm"):
            source = Path(str(path) + suffix)
            require(not source.is_symlink(), "Linked evidence file")
            if suffix and not source.exists():
                continue
            require(source.is_file() and suffix not in (".lock", "-journal")
                    and (suffix != "-wal" or source.stat().st_size == 0),
                    "Use the cleanly stopped database")
            shutil.copyfile(source, Path(tmp) / source.name)
        uri = (Path(tmp) / path.name).as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as normal:
            for reader in (immutable, normal):
                reader.execute("PRAGMA trusted_schema=OFF")
                require(reader.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Database integrity")
                require(not reader.execute("PRAGMA foreign_key_check").fetchone(), "Invalid relationships")
            require(all(a == b for a, b in zip_longest(immutable.iterdump(), normal.iterdump())),
                    "WAL-aware and immutable readers disagree")


def inspect_database(path):
    path = path.absolute()
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        check_stopped_copy(path, db)
        identity = json.loads(db.execute(
            "SELECT data FROM settings WHERE id='agency-security-v1'").fetchone()[0])["identity"]
        grants = {d["id"]: d for data, in db.execute("SELECT data FROM security_devices")
                  for d in [json.loads(data)]}
        history = {}
        for table in ("rooms", "threads", "agents", "messages", "communications", "deliveries",
                      "agent_tasks", "runs", "usage", "artifacts", "jobs", "requests",
                      "snapshots", "models", "approvals"):
            history[table] = [json.loads(row[0]) for row in db.execute(
                f"SELECT data FROM {table} ORDER BY rowid")]
        resets = db.execute("SELECT count(*) FROM events WHERE type='security.epoch_reset'").fetchone()[0]
    return identity, grants, history, resets


def check_work(history):
    run, = history["runs"]
    job, = history["jobs"]
    usage, = history["usage"]
    artifact, = history["artifacts"]
    task, = history["agent_tasks"]
    sent, result = history["communications"]
    require(run["state"] == task["state"] == "completed" and run["invocations"] == job["attempts"] == 1,
            "Unexpected invocation count or state")
    require(all(row["runId"] == run["id"] for row in (task, job, usage, artifact)), "Unrelated task rows")
    delivery, = (row for row in history["deliveries"] if row["id"] == task["deliveryId"])
    require(delivery["communicationId"] == task["communicationId"] == sent["id"]
            and delivery["agentId"] == task["agentId"] == result["sender"]["agentId"]
            and delivery["taskId"] == task["id"] and delivery["readBy"] == "activation",
            "Broken activation lineage")
    require(usage["jobId"] == job["id"] and usage["modelId"] == "mock-alpha"
            and task["responseCommunicationId"] == result["id"] and result["parentId"] == sent["id"]
            and result["sender"]["messageId"] in task["resultMessageIds"]
            and result["sender"]["messageId"] in {row["id"] for row in history["messages"]},
            "Broken result lineage")
    return task, result


def verify(serial, previous, restored, archive, old_sha256, new_sha256):
    text = serial.read_text(encoding="utf-8", errors="replace").replace("\r", "")
    require(not re.search("PQ-(?:EXERCISE-)?FAILED|PQ-END [1-9]", text), "Failed stage in serial log")
    boots = re.findall(r"PQ-BEGIN ([a-f0-9-]{36})", text)
    require(len(boots) == len(set(boots)) == 2, "Expected two distinct guest boots")
    pins = re.findall(r"PQ-SELECTED ([0-9a-f]{40})", text)
    require(len(pins) == 4 and pins[:2] == pins[2:] and pins[0] != pins[1], "Release sequence")
    restart = re.findall(r"PQ-SUPERVISED-RESTART before=(\d+) after=(\d+)", text)
    require(len(restart) == 1 and restart[0][0] != restart[0][1], "Service PID failed to change")
    old, new = ("PQ-SELECTED " + rev for rev in pins[:2])
    require(all(re.fullmatch("[0-9a-f]{64}", sha) for sha in (old_sha256, new_sha256))
            and old_sha256 != new_sha256, "Supply two distinct pinned SHA-256 values")
    payloads = [f"PQ-PAYLOAD {rev} {sha}" for rev, sha in zip(pins[:2], (old_sha256, new_sha256))]
    require(re.findall(r"PQ-PAYLOAD [0-9a-f]{40} [0-9a-f]{64}", text) == payloads * 2,
            "Unexpected release bytes")
    offset = 0
    for marker in ("PQ-BEGIN " + boots[0], *payloads, old, "PQ-ENROLLED",
                   "PQ-HEALTH anonymous=401 devices=2 scheduler=running",
                   "PQ-COLD-START", "PQ-ACTIVATED passiveUntilExplicit=true", "PQ-DATABASE",
                   "PQ-READBACK", "PQ-SECOND-OWNER-REFUSED", "PQ-STOP clean", new,
                   "PQ-READBACK", "PQ-CHECKPOINT upgraded", "PQ-OWNER pid=" + restart[0][0] + " ",
                   "PQ-OWNER pid=" + restart[0][1] + " ", "PQ-READBACK", "PQ-SUPERVISED-RESTART",
                   "PQ-STOP clean", old, "PQ-READBACK", "PQ-ROLLBACK-OK", "PQ-STOP clean", new,
                   "PQ-READBACK", "PQ-REQUEST-REBOOT", "PQ-BEGIN " + boots[1], *payloads, "PQ-READBACK",
                   "PQ-BOOT-RECOVERED", "PQ-INVALID-INPUT-REFUSED", "PQ-ONLINE-BACKUP",
                   "PQ-STOP clean", "PQ-RESTORED-HEALTH oldGrantsDenied=2 newGrantAccepted=1",
                   "PQ-READBACK", "PQ-STOP clean", "PQ-DATABASE", "PQ-LIFECYCLE-PASS",
                   "PQ-END 0", "reboot: Power down"):
        position = text.find(marker, offset)
        require(position >= 0, "Missing or out-of-order evidence for " + marker)
        offset = position + len(marker)
    with archive.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    require("PQ-ONLINE-BACKUP sha256=" + digest in text, "Backup bytes changed")
    a, old, history, before = inspect_database(previous)
    b, now, recovered, after = inspect_database(restored)
    require(history == recovered, "Agency data changed during recovery or retry")
    require(a["epoch"] != b["epoch"] and {**a, "epoch": b["epoch"]} == b and
            before == 0 and after == 1, "Incorrect restore identity or epoch")
    require(len(old) == 2 and len(now) == 3 and old.keys() < now.keys(), "Missing installation")
    for key, grant in old.items():
        require(grant["state"] == "active" and grant["epoch"] == a["epoch"]
                and now[key]["state"] == "revoked" and now[key].get("revokedAt")
                and now[key]["clientId"] == grant["clientId"], "Old installation was not retired")
    fresh, = now.keys() - old.keys()
    require(now[fresh]["state"] == "active" and now[fresh]["epoch"] == b["epoch"],
            "No new installation under the restored epoch")
    task, result = check_work(history)
    reads = [json.loads(line) for line in re.findall(r"PQ-READBACK (\{[^\n]+\})", text)]
    require([r["boot"] for r in reads] == [boots[0]] * 5 + [boots[1]] * 2
            and [r["restored"] for r in reads] == [False] * (len(reads)-1) + [True],
            "Incomplete service readbacks")
    for row in reads:
        require(row["task"] == task["id"] and row["result"] == result["id"] and row["retries"] == 2
                and row["invocations"] == row["usage"] == row["artifacts"] == 1, "Unstable task or result")
    return dict(revisions=pins[:2], packageSha256=[old_sha256, new_sha256],
                boots=boots, restarted=list(restart[0]), readbacks=len(reads),
                retries=sum(r["retries"] for r in reads), archiveSha256=digest, invocations=1,
                usage=1, artifacts=1, retired=2, active=1, restoredEpochChanged=True,
                coldSessionRefusals=text.count("PQ-COLD-SESSION-REFUSED"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("serial", "previous", "restored", "archive"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--old-sha256", required=True, type=str.lower)
    parser.add_argument("--new-sha256", required=True, type=str.lower)
    print(json.dumps(verify(**vars(parser.parse_args())), indent=2))
