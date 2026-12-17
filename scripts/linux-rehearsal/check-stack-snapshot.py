"""Independent audit and negative controls on a disposable process fixture."""
from contextlib import closing
import json
from pathlib import Path
import runpy
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory

audit = runpy.run_path(str(Path(__file__).with_name("audit-stack.py")))
check, require, digest = (audit[key] for key in ("verify_database", "require", "digest"))


def verify(source, record, fixture, node):
    require(fixture in ("synthetic", "keycloak"), "Expected a local fixture")
    original = digest(source)
    replayed = check(source, record, fixture=fixture)
    # Work exclusively on scratch copies. Each change must actually affect
    # the expected evidence and fail its own check, not an unrelated check.
    changes = (
        ("UPDATE runs SET data=json_set(data,'$.invocations',2) WHERE id=?",
         "run", "Incorrect interrupted accounting"),
        ("UPDATE usage SET data=json_set(data,'$.costUsd',0) WHERE run_id=?",
         "run", "Incorrect interrupted accounting"),
        ("UPDATE messages SET data=json_set(data,'$.content','altered') WHERE id=?",
         "message", "Broken stream recovery"),
        ("UPDATE agent_tasks SET data=json_set(data,'$.state','completed') WHERE id=?",
         "task", "Missing partial reply or false completion"),
        ("DELETE FROM events WHERE type='usage.recorded' AND json_extract(data,'$.runId')=?",
         "run", "Wrong replay interval"),
        ("UPDATE events SET data=json_set(data,'$.costUsd',0) WHERE type='usage.recorded' "
         "AND json_extract(data,'$.runId')=?", "run", "Interrupted accounting or retry out of order"),
    )
    for sql, key, expected in changes:
        with TemporaryDirectory() as tmp:
            target = Path(tmp) / "control.sqlite"
            shutil.copyfile(source, target)
            with closing(sqlite3.connect(target)) as conn:
                conn.execute("PRAGMA trusted_schema=OFF")
                require(conn.execute(sql, (record["interrupted"][key],)).rowcount == 1, "Mutation missed")
                conn.commit()
            try:
                check(target, record, fixture=fixture)
            except ValueError as error:
                require(str(error) == expected, "Unexpected rejection")
            else:
                raise ValueError("Changed evidence accepted")
    require(digest(source) == original, "Source snapshot changed")
    retries = audit["check_retries"](source, record, node)
    return {"replayedEvents": replayed, "negativeControls": len(changes), "snapshotUnchanged": True,
            "coldRetries": retries}


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1]), json.load(sys.stdin), sys.argv[2], Path(sys.argv[3]))))
