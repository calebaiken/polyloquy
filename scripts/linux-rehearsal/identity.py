"""Evidence for a disposable cross-OS restore of the synthetic Keycloak lab only."""
import argparse
from contextlib import closing, ExitStack
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import runpy
import sqlite3

TABLES = ("rooms", "threads", "agents", "runs", "messages", "artifacts", "usage", "jobs", "approvals")


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def snapshot(folder):
    path = folder / "forum.sqlite"
    require(path.is_file() and path.resolve() == path.absolute(), "Expected regular database")
    require(not any(Path(str(path) + ext).exists() for ext in (".lock", "-journal")), "Database still owned")
    wal = Path(str(path) + "-wal")
    require(not wal.exists() or wal.stat().st_size == 0, "Uncheckpointed database")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Integrity")
        require(not db.execute("PRAGMA foreign_key_check").fetchone(), "Relationships")
        identity = json.loads(db.execute(
            "SELECT data FROM settings WHERE id='agency-security-v1'").fetchone()[0])["identity"]
        tables = {}
        for table in TABLES:
            rows = db.execute("SELECT data FROM " + table + " ORDER BY rowid").fetchall()
            tables[table] = sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()
        grants = [json.loads(data) for data, in db.execute("SELECT data FROM security_devices")]
        rotations = db.execute("SELECT count(*) FROM events WHERE type='security.epoch_reset'").fetchone()[0]
    files = [f for f in (folder / "workspaces").rglob("*") if f.is_file()]
    require(len(files) == 1 and files[0].resolve() == files[0].absolute(), "Workspace inventory")
    relative = files[0].relative_to(folder).as_posix()
    require(re.fullmatch(r"workspaces/[a-f0-9-]{36}/mock-result\.txt", relative), "Wrong file")
    return identity, tables, {relative: digest(files[0])}, grants, rotations


def prepare(args):
    # Bind to the existing Windows rehearsal and its independent evidence. Do
    # not accept arbitrary CMS archives, credentials or production databases.
    require(digest(args.report) == args.report_sha256, "Windows report changed")
    receipt = json.loads(args.report.read_bytes())
    require(receipt["version"] == "26.8.2" and
            receipt["evidenceClass"].startswith("Windows two-database restore, isolated PostgreSQL cluster"),
            "Wrong source exercise")
    inspect = runpy.run_path(str(Path(__file__).resolve().parents[1] / "inspect-identity-recovery.py"))["inspect"]
    with ExitStack() as stack:
        checked = inspect(args, stack)
    work = args.lab / receipt["recoveryCluster"]["folder"]
    identity, tables, files, grants, rotations = snapshot(work / "agency")
    require(len(grants) == 1 and grants[0]["state"] == "active" and not rotations, "Original grant")
    info = dict(identity=identity, tables=tables, files=files, device=grants[0]["id"],
                certificate=digest(work / "test.crt"), archive=checked["archiveSha256"],
                identityBytes=checked["identityBytes"])
    with args.output.open("x", encoding="utf-8") as out:
        json.dump(info, out)
    print("Windows source verified, nine tables, one workspace file, one original grant")


def check_copy(folder, expected, predecessor):
    identity, tables, files, grants, rotations = snapshot(folder)
    epoch = identity["epoch"]
    original = expected["identity"]
    require(epoch != predecessor and epoch != original["epoch"] and
            identity == {**original, "epoch": epoch}, "Restore identity")
    require(tables == expected["tables"] and files == expected["files"], "Restore history or workspace mismatch")
    require(len(grants) == 1 and grants[0]["id"] == expected["device"] and
            grants[0]["state"] == "revoked" and grants[0].get("revokedAt") and
            grants[0]["epoch"] == original["epoch"], "Stale grant survived")
    require(rotations == (1 if predecessor == original["epoch"] else 2), "Epoch events")
    require(not (folder / "keycloak.dump").exists(), "Plain dump in recovery tree")
    return epoch


def guest(args):
    # Never execute against a deployed database. Both targets, the per-run role
    # and the private working directory were created by guest-identity.sh.
    import os
    import pwd
    import subprocess
    import time

    marker = Path("/run/pqdr-guest")
    require(marker.is_file() and not marker.is_symlink() and marker.stat().st_uid == 0
            and marker.stat().st_mode & 0o777 == 0o444 and marker.read_text().strip() == "PQ-DISPOSABLE-1215"
            and re.fullmatch("[0-9a-f]{40}", args.revision)
            and os.listdir("/sys/class/net") == ["lo"] and pwd.getpwuid(os.getuid()).pw_name == "polyloquy"
            and Path.cwd() == Path("/run/pqmedia"), "Expected disposable guest")
    work, private = Path("/var/lib/pqdr"), Path("/run/pqdr")
    expected = json.loads((private / "receipt").read_bytes())
    original = expected["identity"]
    archive, cert, key = (private / name for name in ("archive", "cert", "key"))
    require(digest(archive) == expected["archive"] and digest(cert) == expected["certificate"],
            "Incorrect input")
    tool = Path("/opt/polyloquy/releases") / args.revision / "dist/server/agency-backup.js"
    bindir = "/usr/lib/postgresql/18/bin"
    common = dict(version=1, bin=bindir, port=15432, user="pqrestore", passfile=str(private / "pgpass"),
                  issuer=original["issuer"], subject=original["subject"])
    left, right = "pqfirst", "pqsecond"

    def config(name, database, action):
        path = private / name
        with path.open("x") as out:
            json.dump(dict(common, action=action, database=database), out)
        return path

    restore_one = config("first.json", left, "restore-to-empty")
    restore_two = config("second.json", right, "restore-to-empty")
    capture = config("capture.json", left, "capture")
    env = dict(PGHOST="127.0.0.1", PGPORT="15432", PGUSER="pqrestore", PGPASSFILE=common["passfile"],
               PGCONNECT_TIMEOUT="5", PGSSLMODE="disable", PGGSSENCMODE="disable", LC_ALL="C")
    psql = [bindir + "/psql", "-X", "-qAtw", "-v", "ON_ERROR_STOP=1"]

    def sql(database, statement):
        result = subprocess.run([*psql, database], env=env, input=statement + "\n", capture_output=True,
                                text=True, timeout=90)
        require(not result.returncode, "Independent PostgreSQL read failed")
        return result.stdout.strip()

    def database_summary(database):
        # Stable order and byte-level row fingerprints, including matching
        # multiplicities. Only the aggregate hash and counts leave this process.
        rows = sql(database, r"""
SELECT format(
  $cmd$SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(
       row_to_json(t)::text, E'\n' ORDER BY row_to_json(t)::text COLLATE "C"),''),'UTF8')),'hex')
       FROM public.%I AS t$cmd$, tablename, tablename)
FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE "C"
\gexec
""")
        summary = {}
        for line in rows.splitlines():
            name, count, value = line.split("|")
            require(re.fullmatch("[0-9a-f]{64}", value) and name not in summary, "Invalid table result")
            summary[name] = int(count)
        for name in ("realm", "user_entity", "credential", "client", "offline_client_session"):
            require(summary.get(name, 0) > 0, "Missing Keycloak state")
        return dict(tables=len(summary), rows=sum(summary.values()), sessions=summary["offline_client_session"],
                    fingerprint=sha256(rows.encode()).hexdigest())

    def backup(*arguments, refusal=None):
        attempt = subprocess.run(["node", "--max-old-space-size=128", tool, *arguments],
                                 capture_output=True, timeout=700)
        if refusal is not None:
            require(attempt.returncode == 1 and not attempt.stdout and not refusal.exists()
                    and b"Identity database precondition" in attempt.stderr, "Missing clean refusal")
            return
        require(attempt.returncode == 0, "Recovery operator failed")
        data = json.loads(attempt.stdout)
        require(data["workspaceFiles"] == 1 and data["identityBytes"] > 0 and
                data["agencyId"] == original["id"], "Recovery receipt")
        return data

    require(sql(left, "SHOW server_version_num;") == "180007" and
            sql(right, "SELECT count(*) FROM pg_tables WHERE schemaname='public';") == "0", "Expected new targets")
    source = ["restore-with-identity", archive, expected["archive"], cert, key, original["id"], original["epoch"]]
    print("PQ-DR-START", args.revision, expected["archive"], flush=True)
    first = backup(*source, work / "first", restore_one)
    epoch = check_copy(work / "first", expected, original["epoch"])
    require(first["epoch"] == epoch and first["previousEpoch"] == original["epoch"] and
            first["identityBytes"] == expected["identityBytes"], "Windows restore receipt")
    before = database_summary(left)
    print("PQ-DR-IMPORTED", before["tables"], before["rows"], flush=True)
    # Same source, but a populated identity database must not be overwritten.
    backup(*source, work / "occupied", restore_one, refusal=work / "occupied")
    require(database_summary(left) == before, "Occupied database was modified")
    print("PQ-DR-OCCUPIED-REFUSED", flush=True)
    scratch = work / "scratch"
    scratch.mkdir(mode=0o700)
    save = ["capture-with-identity", work / "first", scratch, cert]
    # Keep an idle session to prove capture refuses a database still in use.
    with subprocess.Popen([*psql, left], env={**env, "PGAPPNAME": "pq-occupied-test"},
                          stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as idle:
        try:
            for _ in range(20):
                if sql(left, "SELECT count(*) FROM pg_stat_activity WHERE application_name='pq-occupied-test';") == "1":
                    break
                time.sleep(0.5)
            else:
                raise ValueError("No idle connection")
            backup(*save, work / "connected", capture, refusal=work / "connected")
            require(idle.poll() is None and not list(scratch.iterdir()), "Connected refusal")
        finally:
            idle.stdin.close()
            idle.wait(timeout=30)
    print("PQ-DR-CONNECTED-REFUSED", flush=True)
    saved = backup(*save, work / "sealed", capture)
    new = work / "sealed/agency-with-identity.cms"
    require(saved["sha256"] == digest(new) and saved["epoch"] == epoch and not list(scratch.iterdir()),
            "Linux capture mismatch")
    print("PQ-DR-CAPTURE", saved["sha256"], flush=True)
    second = backup("restore-with-identity", new, saved["sha256"], cert, key,
                    original["id"], epoch, work / "second", restore_two)
    next_epoch = check_copy(work / "second", expected, epoch)
    require(second["previousEpoch"] == epoch and second["epoch"] == next_epoch
            and second["identityBytes"] == saved["identityBytes"], "Linux restore receipt")
    require(before == database_summary(left) == database_summary(right), "Identity state changed")
    print("PQ-DR-DATABASES", json.dumps(before, separators=(",", ":")), flush=True)
    print("PQ-DR-VERIFIED", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    source = sub.add_parser("prepare")
    for name in ("lab", "report", "output"):
        source.add_argument(name, type=Path)
    for name in ("runtime-sha256", "report-sha256", "archive-sha256"):
        source.add_argument("--" + name, type=str.lower, required=True)
    source.set_defaults(run=prepare)
    lab = sub.add_parser("guest")
    lab.add_argument("revision")
    lab.set_defaults(run=guest)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
