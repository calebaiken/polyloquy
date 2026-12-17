"""Independent readback of the small, trusted Windows recovery rehearsal only."""
import argparse
from contextlib import ExitStack, closing
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
import sqlite3
import subprocess

LOCAL = Path(__file__).resolve().parents[1] / "docs/local"
LIMIT = 8 * 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError("Fixture verification failed")


def small(path):
    require(path.absolute() == path.resolve(strict=True) and path.is_file() and path.stat().st_size <= LIMIT)
    return path.read_bytes()


def table(db, name):
    return db.execute("SELECT data FROM " + name + " ORDER BY rowid").fetchall()


def binding(db):
    rows = db.execute("SELECT data FROM settings WHERE json_extract(data,'$.identity.issuer') IS NOT NULL").fetchall()
    require(len(rows) == 1)
    return json.loads(rows[0][0])["identity"]


def trusted_laboratory(args):
    lab = args.lab.absolute()
    require(os.name == "nt" and lab == lab.resolve(strict=True) and lab.parent == LOCAL
            and re.fullmatch("keycloak-postgres-runtime-[0-9a-f-]{36}", lab.name))
    manifest = small(lab / "verified-runtime.json")
    require(sha256(manifest).hexdigest() == args.runtime_sha256)
    binary = "database/pgsql/bin/pg_restore.exe"
    require(sha256(small(lab / binary)).hexdigest() == json.loads(manifest)["files"][binary])
    receipt = json.loads(small(args.report))
    group = receipt["recoveryCluster"]
    require(receipt["result"] == receipt["clusterCleanup"] == "PASS" and group["finalStatus"] == 3
            and group["fastStop"] == 0 and receipt["restoredRealmRowsAfterCleanup"] == 0
            and receipt["postgresCleanup"]["realmRows"] == 0 and re.fullmatch("dr-[a-zA-Z0-9_-]{6}", group["folder"]))
    work = lab / group["folder"]
    return work, lab / binary, receipt


def database(data, stack):
    db = stack.enter_context(closing(sqlite3.connect(":memory:")))
    require(data[:16] == b"SQLite format 3\x00" and data[18:20] in (b"\x01\x01", b"\x02\x02"))
    # sqlite3_deserialize needs rollback-journal flags on a standalone WAL snapshot.
    # This only changes a private memory copy after the original digest check.
    db.deserialize(data[:18] + b"\x01\x01" + data[20:])
    db.execute("PRAGMA trusted_schema=OFF")
    db.execute("PRAGMA query_only=ON")
    require(db.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",))
    return db


def unpack(work, binary, stack, archive, expected_sha256):
    sealed = small(archive)
    require(sha256(sealed).hexdigest() == expected_sha256)
    openssl = Path(os.environ["ProgramFiles"]) / "Git/mingw64/bin/openssl.exe"
    plain = subprocess.run([openssl, "cms", "-decrypt", "-binary", "-inform", "DER",
                            "-recip", work / "test.crt", "-inkey", work / "test.key"],
                           capture_output=True, input=sealed, timeout=30, check=True).stdout

    bundle = database(plain, stack)
    require(bundle.execute("PRAGMA application_id").fetchone() == (0x50515732,))
    members = {}
    for seq, name, size, digest in bundle.execute(
            "SELECT seq,path,bytes,digest FROM entries WHERE kind='file' ORDER BY seq"):
        parts = bundle.execute("SELECT data FROM chunks WHERE entry=? ORDER BY part", (seq,))
        data = b"".join(row[0] for row in parts)
        require(len(data) == size and sha256(data).hexdigest() == digest)
        members[name] = data
    require(list(members)[:2] == ["forum.sqlite", "keycloak.dump"] and len(members) == 3)
    dump = members["keycloak.dump"]
    require(dump.startswith(b"PGDMP"))
    inventory = subprocess.run([binary, "--list"], input=dump, capture_output=True,
                               timeout=30, check=True).stdout
    tables = ["realm", "user_entity", "credential", "client", "offline_client_session"]
    for name in tables:
        require(b" TABLE DATA public " + name.encode() + b" " in inventory)
    return members, tables


def check_device_sessions(binary, dump, agency):
    # pg_restore writes COPY data to a pipe only. Never execute SQL from the export.
    result = subprocess.run([binary, "--file=-", "--data-only", "--no-owner", "--no-privileges",
                             "--table=client", "--table=offline_client_session"],
                            input=dump, capture_output=True, timeout=60, check=True)
    blocks = {}
    current = None
    for row in result.stdout.split(b"\n"):
        row = row.removesuffix(b"\r")
        if current is not None:
            if row == b"\\.":
                current = None
            else:
                blocks[current].append(dict(zip(columns, row.split(b"\t"), strict=True)))
        elif row.startswith(b"COPY "):
            match = re.fullmatch(rb"COPY public\.(client|offline_client_session) \(([^)]+)\) FROM stdin;", row)
            require(match and match[1] not in blocks)
            current = match[1]
            columns = match[2].split(b", ")
            blocks[current] = []
    require(current is None and len(blocks) == 2)
    expected = {device["idpClientId"].encode(): device["clientId"].encode()
                for data, in table(agency, "security_devices") for device in [json.loads(data)]}
    clients = {c[b"id"]: c[b"client_id"] for c in blocks[b"client"] if c[b"client_id"].startswith(b"polyloquy-device-")}
    sessions = [s[b"client_id"] for s in blocks[b"offline_client_session"] if s[b"client_id"] in clients]
    require(len(expected) == 2 and clients == expected and sorted(sessions) == sorted(expected))
    return len(sessions)


def inspect(args, stack):
    work, binary, receipt = trusted_laboratory(args)
    archive = work / "archive/agency-with-identity.cms"
    members, tables = unpack(work, binary, stack, archive, args.archive_sha256)
    dump = members["keycloak.dump"]
    file = list(members)[2]
    require(re.fullmatch(r"workspaces/[a-f0-9-]{36}/mock-result\.txt", file))
    require(members[file] == small(work / "agency" / file) == small(work / "restored" / file))
    require(not (work / "restored/keycloak.dump").exists() and not list((work / "scratch").iterdir()))
    for folder in ("agency", "restored"):
        wal = work / folder / "forum.sqlite-wal"
        require(not wal.exists() or wal.stat().st_size == 0)
    archived = database(members["forum.sqlite"], stack)
    source = database(small(work / "agency/forum.sqlite"), stack)
    restored = database(small(work / "restored/forum.sqlite"), stack)
    old, new = binding(source), binding(restored)
    require(binding(archived) == old and old["epoch"] != new["epoch"] and dict(old, epoch=new["epoch"]) == new)
    require(old["issuer"] == "https://127.0.0.1:18181/realms/" + receipt["realm"])
    if args.recovery_work:
        checks = receipt["checks"]
        require(len(checks) == 9 and all(c["status"] == "PASS" for c in checks))
        kc = runpy.run_path(str(Path(__file__).with_name("linux-rehearsal") / "audit-keycloak.py"))
        kc["receipt"](dict(receipt, checks=[checks[1], *checks[4:]]), archive, work=True)
        devices = [json.loads(r[0]) for r in table(restored, "security_devices")]
        require(all(d["epoch"] == (new if d["state"] == "active" else old)["epoch"] for d in devices))
        helper = Path(__file__).with_name("linux-rehearsal") / "audit-work.py"
        work_audit = runpy.run_path(str(helper))
        proof = work_audit["inspect_history"](source, restored, receipt, archived)
        proof["controlsRejected"] = work_audit["verify_controls"](source, restored, receipt)
        proof["archivedClientSessions"] = check_device_sessions(binary, dump, archived)
        return {"archiveSha256": args.archive_sha256, "identityBytes": len(dump), "inspectedPostgresTables": tables,
                "fileBytes": len(members[file]), "newEpoch": True, "privateDumpInRestoredTree": False, **proof}
    counts = {}
    for name in ["rooms", "threads", "agents", "runs", "messages", "artifacts", "usage", "jobs", "approvals"]:
        original = table(source, name)
        require(original == table(archived, name) == table(restored, name))
        counts[name] = len(original)
    require(counts["runs"] == counts["approvals"] == counts["artifacts"] == 1 and counts["usage"] == 2)
    original = json.loads(table(source, "security_devices")[0][0])
    devices = [json.loads(row[0]) for row in table(restored, "security_devices")]
    require(original["state"] == "active" and len(devices) == 2)
    require(any(d["id"] == original["id"] and d["state"] == "revoked" for d in devices))
    require(any(d["state"] == "active" and d["epoch"] == new["epoch"] and d["id"] != original["id"] for d in devices))
    return {"archiveSha256": args.archive_sha256, "identityBytes": len(dump), "inspectedPostgresTables": tables,
            "equalAgencyTables": counts, "fileBytes": len(members[file]), "originalDevice": "revoked",
            "newDevice": "active", "newEpoch": True, "privateDumpInRestoredTree": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lab", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("runtime_sha256")
    parser.add_argument("archive_sha256")
    parser.add_argument("--recovery-work", action="store_true")
    try:
        with ExitStack() as resources:
            print(json.dumps(inspect(parser.parse_args(), resources)))
    except Exception:
        parser.exit(1, "Independent Windows recovery readback failed. Preserve the private fixture.\n")
