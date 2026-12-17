"""Read the stopped identity rehearsal from outside the disposable guest."""
import argparse
from contextlib import ExitStack
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
import subprocess

helpers = runpy.run_path(str(Path(__file__).with_name("identity.py")))
require, digest, check_copy = (helpers[name] for name in ("require", "digest", "check_copy"))


def dump_rows(binary, data):
    # Ask the pinned PostgreSQL tool for a data-only script on stdout. Never
    # execute this SQL. Hash individual COPY rows, preserving duplicates.
    result = subprocess.run([binary, "--file=-", "--data-only", "--no-owner", "--no-privileges"],
                            input=data, capture_output=True, timeout=60, check=True)
    return parse_copy_rows(result.stdout)


def parse_copy_rows(export):
    tables = {}
    current = None
    for raw in export.split(b"\n"):
        line = raw.removesuffix(b"\r")
        if current is not None:
            if line == b"\\.":
                tables[current].sort()
                current = None
            else:
                tables[current].append(sha256(line).digest())
        elif line.startswith(b"COPY "):
            require(line.startswith(b"COPY public.") and line.endswith(b" FROM stdin;")
                    and line not in tables, "Unexpected COPY block")
            current = line
            tables[current] = []
    require(current is None and tables, "Incomplete PostgreSQL data stream")
    return tables


def verify_counts(tables, summary):
    counts = {heading.split(b" ", 2)[1]: len(rows) for heading, rows in tables.items()}
    require(len(counts) == len(tables) == summary["tables"] and sum(counts.values()) == summary["rows"]
            and counts.get(b"public.offline_client_session") == summary["sessions"] > 0,
            "Provider counts disagree")


def read_archives(args, expected, saved, saved_sha, epoch, summary):
    require(digest(args.report) == args.report_sha256 and expected["archive"] == args.archive_sha256,
            "Untrusted input receipt")
    windows = runpy.run_path(str(Path(__file__).resolve().parents[1] / "inspect-identity-recovery.py"))
    work, binary, _ = windows["trusted_laboratory"](args)
    with ExitStack() as stack:
        original, _ = windows["unpack"](work, binary, stack, work / "archive/agency-with-identity.cms",
                                          args.archive_sha256)
        returned, _ = windows["unpack"](work, binary, stack, saved, saved_sha)
        original_db = windows["database"](original["forum.sqlite"], stack)
        returned_db = windows["database"](returned["forum.sqlite"], stack)
        require(windows["binding"](original_db) == expected["identity"] and
                windows["binding"](returned_db) == {**expected["identity"], "epoch": epoch},
                "Embedded agency mismatch")
        for db, state in ((original_db, "active"), (returned_db, "revoked")):
            device, = windows["table"](db, "security_devices")
            grant = json.loads(device[0])
            require(grant["id"] == expected["device"] and grant["state"] == state
                    and grant["epoch"] == expected["identity"]["epoch"] and
                    bool(grant.get("revokedAt")) == (state == "revoked"), "Embedded grant mismatch")
        for table in helpers["TABLES"]:
            rows = windows["table"](original_db, table)
            require(rows == windows["table"](returned_db, table) and
                    sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest() == expected["tables"][table],
                    "Embedded history mismatch")
        name, = expected["files"]
        require(original[name] == returned[name] and sha256(original[name]).hexdigest() == expected["files"][name],
                "Embedded workspace mismatch")
        baseline = dump_rows(binary, original["keycloak.dump"])
        require(baseline == dump_rows(binary, returned["keycloak.dump"]), "Restored provider rows changed")
        verify_counts(baseline, summary)


def boot_id(log, *, restart=False):
    end = "PQ-REQUEST-REBOOT" if restart else "PQ-END 0"
    shutdown = "reboot: Restarting system" if restart else "reboot: Power down"
    boots = re.findall(r"^PQ-BEGIN ([a-f0-9-]{36})$", log, re.MULTILINE)
    require(len(boots) == log.count("PQ-BEGIN ") == 1 and log.count("PQ-END ") == int(not restart)
            and log.count("PQ-REQUEST-REBOOT") == int(restart)
            and log.count("reboot: Restarting system") == int(restart)
            and log.count("reboot: Power down") == int(not restart)
            and not re.search(r"PQ-(?:[\w-]+-)?FAILED|Traceback \(most recent|Input/output error|"
                              r"I/O error, dev vd[a-z]|EXT4-fs error|aborted journal", log, re.IGNORECASE)
            and log.find(shutdown) > log.find(end + "\n") > log.index("PQ-BEGIN "),
            "Incomplete or failed guest")
    return boots[0]


def audit(args):
    stage, serial, expected, extracted = args.stage, args.serial, args.expected, args.extracted
    revision, package_sha256 = args.revision, args.package_sha256
    record = json.loads(expected.read_bytes())
    check = stage.read_text(encoding="utf-8", errors="replace").replace("\r", "")
    text = serial.read_text(encoding="utf-8", errors="replace").replace("\r", "")
    require(boot_id(check) != boot_id(text), "Reused guest boot")
    packages = json.loads(Path(__file__).with_name("pg18-packages.json").read_text(encoding="utf-8"))
    require(all(package + ".deb: OK" in check for package in packages)
            and "PQ-PG-STAGED" in check, "PostgreSQL staging")
    for name in ("postgres", "initdb", "pg_ctl", "psql", "pg_dump", "pg_restore"):
        require(name + " (PostgreSQL) 18.7 " in check, "PostgreSQL version")
    require(re.fullmatch("[a-f0-9]{40}", revision) and re.fullmatch("[a-f0-9]{64}", package_sha256),
            "Expected pinned package and revision")
    saved = extracted / "pqdr/sealed/agency-with-identity.cms"
    sealed_hash = digest(saved)
    require(not (extracted / "pqlabpg/data/postmaster.pid").exists(), "Cluster still live")
    require(sealed_hash != record["archive"] and saved.stat().st_size > record["identityBytes"], "Sealed backup")
    cursor = 0
    for label in (f"PQ-DR-PACKAGE {revision} {package_sha256}", f"PQ-DR-START {revision} " + record["archive"],
                  "PQ-DR-IMPORTED ", "PQ-DR-OCCUPIED-REFUSED", "PQ-DR-CONNECTED-REFUSED",
                  "PQ-DR-CAPTURE " + sealed_hash, "PQ-DR-DATABASES ", "PQ-DR-VERIFIED", "PQ-DR-STOPPED",
                  "PQ-END 0", "reboot: Power down"):
        require(text.count(label) == 1 and text.find(label, cursor) >= 0, "Missing or repeated " + label)
        cursor = text.index(label, cursor) + len(label)
    summary = json.loads(text.split("PQ-DR-DATABASES ")[1].splitlines()[0])
    require(summary["sessions"] > 0 and summary["tables"] >= 5 and summary["rows"] > 0 and
            re.fullmatch("[a-f0-9]{64}", summary["fingerprint"]) and
            f"PQ-DR-IMPORTED {summary['tables']} {summary['rows']}\n" in text, "Database evidence")
    epoch = check_copy(extracted / "pqdr/first", record, record["identity"]["epoch"])
    check_copy(extracted / "pqdr/second", record, epoch)
    read_archives(args, record, saved, sealed_hash, epoch, summary)
    return dict(revision=revision, releaseSha256=package_sha256, sourceSha256=record["archive"],
                sealedSha256=sealed_hash, guestPostgres=summary, applicationTables=len(record["tables"]),
                workspaceFiles=len(record["files"]), rotations=2, copiedGrantActive=False,
                populatedTargetRefused=True, connectedCaptureRefused=True,
                providerSessionsRetired=False, keycloakStartedOnLinux=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("stage", "serial", "expected", "extracted"):
        parser.add_argument(key, type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--package-sha256", type=str.lower, required=True)
    parser.add_argument("--lab", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    for pin in ("runtime-sha256", "report-sha256", "archive-sha256"):
        parser.add_argument("--" + pin, required=True, type=str.lower)
    print(json.dumps(audit(parser.parse_args()), indent=2))
