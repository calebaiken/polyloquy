"""Stage only the pinned Windows identity lab runtimes, one archive at a time.

The parent launcher owns the new private directory. A detached digest, retained
outside that directory, binds the extracted bytes for the later startup check.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile

MIB = 1024 * 1024
PACKAGES = (
    ("database", "pgsql", 384620317,
     "https://get.enterprisedb.com/postgresql/postgresql-18.6-5-windows-x64-binaries.zip",
     "e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2"),
    ("identity", "keycloak-26.8.2", 173780410,
     "https://github.com/keycloak/keycloak/releases/download/26.8.2/keycloak-26.8.2.zip",
     "321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3"),
    ("java", "jdk-25.0.5+8", 141285173,
     "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5%2B8/"
     "OpenJDK25U-jdk_x64_windows_hotspot_25.0.5_8.zip",
     "636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42"),
)
RECEIPT = "verified-runtime.json"
PG_TOOLS = {"initdb.exe", "pg_ctl.exe", "postgres.exe", "psql.exe", "pg_dump.exe",
            "pg_restore.exe", "pg_isready.exe", "pg_controldata.exe", "pg_dumpall.exe"}


def selected(folder, relative):
    if folder == "java":
        return relative != "lib/src.zip" and (relative.split("/")[0] in
                {"bin", "lib", "conf", "legal", "release", "NOTICE"} or relative.startswith("LICENSE"))
    if folder == "database":
        return (relative.startswith("share/") or relative.startswith("doc/license") or
                relative.startswith(("bin/", "lib/")) and relative.endswith(".dll") or
                relative in {"bin/" + name for name in PG_TOOLS} or
                relative in {"LICENSE", "COPYRIGHT"})
    return True


def plan(folder, prefix, archive):
    files = {}
    names = set()
    for item in archive.infolist():
        # Windows ZipInfo normalizes backslashes and strips embedded NULs.
        if item.orig_filename != item.filename:
            raise ValueError("Noncanonical archive path")
        if item.is_dir():
            continue
        path = PurePosixPath(item.filename)
        if (item.filename != path.as_posix() or len(path.parts) < 2 or path.parts[0] != prefix
                or any(part in ("..", ".") or part.endswith((" ", ".")) or ":" in part
                       or "\\" in part for part in path.parts) or stat.S_ISLNK(item.external_attr >> 16)):
            raise ValueError("Unexpected archive path")
        if not selected(folder, "/".join(path.parts[1:])):
            continue
        alias = item.filename.casefold()
        if alias in names:
            raise ValueError("Duplicate runtime entry")
        names.add(alias)
        files[item.filename] = item
    if not files:
        raise ValueError("No runtime files")
    return files


def require_space(root, needed):
    if shutil.disk_usage(root).free < needed + 256 * MIB:
        raise ValueError("Insufficient staging space including temporary archive")


def materialize(root, folder, prefix, size, url, expected):
    require_space(root, size)
    with tempfile.TemporaryFile(dir=root) as download:
        cmd = [str(Path(os.environ["SystemRoot"]) / "System32/curl.exe"),
               "--disable", "--fail", "--show-error", "--silent", "--location",
               "--proto", "=https", "--proto-redir", "=https", "--max-filesize", str(size),
               "--max-time", "300", "--connect-timeout", "20", url]
        subprocess.run(cmd, stdout=download, check=True, timeout=320)
        download.seek(0)
        if os.fstat(download.fileno()).st_size != size or hashlib.file_digest(download, "sha256").hexdigest() != expected:
            raise ValueError("Pinned identity archive mismatch")
        with zipfile.ZipFile(download) as archive:
            files = plan(folder, prefix, archive)
            total = sum(item.file_size for item in files.values())
            require_space(root, total + len(files) * 4096)
            parent = root / folder
            parent.mkdir()
            records = {}
            for name, item in files.items():
                path = parent / name
                path.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                with archive.open(item) as source, path.open("xb") as output:
                    while chunk := source.read(MIB):
                        output.write(chunk)
                        digest.update(chunk)
                records[folder + "/" + name] = digest.hexdigest()
            print(f"Verified {folder} archive. Staged {len(files)} files, {total} bytes.", flush=True)
            return records


def verify(root, expected):
    receipt = root / RECEIPT
    if not re.fullmatch("[a-f0-9]{64}", expected) or receipt.stat().st_size > 8 * MIB:
        raise ValueError("Invalid detached receipt")
    raw = receipt.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("Runtime receipt has changed")
    manifest = json.loads(raw)
    if manifest["packages"] != {p[0]: p[-1] for p in PACKAGES}:
        raise ValueError("Unexpected runtime pins")
    found = {}
    for path in root.rglob("*"):
        info = path.lstat()
        if getattr(info, "st_file_attributes", 0) & 0x400 or path.is_symlink():
            raise ValueError("Unexpected linked path")
        if stat.S_ISDIR(info.st_mode) or path == receipt:
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Expected ordinary runtime files")
        with path.open("rb") as stream:
            found[path.relative_to(root).as_posix()] = hashlib.file_digest(stream, "sha256").hexdigest()
    if found != manifest["files"]:
        raise ValueError("Staged runtime differs from original receipt")
    print(f"Verified {len(found)} staged files against detached receipt.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--download", action="store_true")
    modes.add_argument("--verify")
    args = parser.parse_args()
    root = args.directory.resolve(strict=True)
    local = Path(__file__).resolve().parents[1] / "docs/local"
    if (os.name != "nt" or root != args.directory.absolute() or root.parent != local
            or not re.fullmatch("keycloak-postgres-runtime-[a-f0-9-]{36}", root.name)):
        parser.error("Use a private Windows fixture created by the lab launcher")
    if args.verify:
        verify(root, args.verify)
        return
    if any(root.iterdir()):
        parser.error("Staging requires an empty directory")
    records = {}
    for package in PACKAGES:
        records.update(materialize(root, *package))
    raw = json.dumps({"packages": {p[0]: p[-1] for p in PACKAGES}, "files": records},
                     sort_keys=True, indent=2).encode()
    with (root / RECEIPT).open("xb") as handle:
        handle.write(raw)
    digest = hashlib.sha256(raw).hexdigest()
    verify(root, digest)
    print("Runtime SHA-256 " + digest)


if __name__ == "__main__":
    main()
