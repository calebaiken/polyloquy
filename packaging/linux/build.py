"""Build a deterministic Polyloquy server bundle from a clean Git checkout."""

import argparse
import gzip
import hashlib
import io
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STATIC_FILES = (
    "package.json",
    "package-lock.json",
    "packaging/linux/Containerfile",
    "packaging/linux/README.md",
    "packaging/linux/polyloquy.service",
    "docs/A2_SEARCH_AND_OBJECTIVES.md",
    "docs/ALPHA_SECURITY_DESIGN.md",
    "docs/C_PROJECT_BINDINGS.md",
    "docs/D_PROACTIVE_MONITORING.md",
    "docs/DEVICE_CLEANUP.md",
    "docs/E1_APPROVAL.md",
    "docs/E1_BOUNDARY.md",
    "docs/ENCRYPTED_AGENCY_BACKUP.md",
    "docs/NATIVE_AUTH.md",
    "scripts/check-private-https.mjs",
    "scripts/export-native-setup.mjs",
)
WEB_ASSET = re.compile(r"dist/web/assets/[A-Za-z0-9_-]+\.(?:css|js)")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def clean_revision():
    rev = git("rev-parse", "HEAD").decode().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", rev):
        raise ValueError("Expected a Git SHA-1 commit")
    if git("status", "--porcelain", "--untracked-files=normal"):
        raise ValueError("Build from a clean Git checkout")
    if git("ls-files", "--others", "--ignored", "--exclude-standard", "--", "server", "shared", "web"):
        raise ValueError("Remove or relocate ignored build inputs beneath server, shared, and web")
    return rev


def tracked_paths(revision, *directories):
    entries = git("ls-tree", "-r", "-z", revision, "--", *directories).split(b"\0")
    paths = set()
    for entry in filter(None, entries):
        attributes, name = entry.split(b"\t", 1)
        if attributes.split(b" ", 1)[0] not in {b"100644", b"100755"}:
            raise ValueError(f"Build input is not a regular tracked file: {name.decode()}")
        paths.add(name.decode())
    return paths


def file_bytes(path):
    info = path.lstat()
    # Reject junctions and other reparse points as well as POSIX symlinks.
    if not stat.S_ISREG(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise ValueError(f"Expected a regular build output: {path.name}")
    return path.read_bytes()


def build(stage, node, env):
    tsc = ROOT / "node_modules/typescript/bin/tsc"
    vite = ROOT / "node_modules/vite/bin/vite.js"
    for args in (
        [tsc, "--noEmit"],
        [tsc, "-p", "tsconfig.server.json", "--outDir", stage / "dist"],
        [vite, "build", "--outDir", stage / "dist/web"],
    ):
        subprocess.run([node, *map(str, args)], cwd=ROOT, env=env, check=True)


def collect(stage, revision):
    dist = stage / "dist"
    paths = set()
    for parent, directories, names in os.walk(dist):
        for directory in directories:
            path = Path(parent) / directory
            if path.is_symlink() or getattr(path.lstat(), "st_file_attributes", 0) & 0x400:
                raise ValueError("Unexpected link in build output")
        paths.update((Path(parent) / name).relative_to(stage).as_posix() for name in names)
    server = {
        f"dist/{name[:-3]}.js"
        for name in tracked_paths(revision, "server", "shared")
        if name.endswith(".ts") and not name.endswith(".d.ts")
    }
    public = {"dist/web/" + name.removeprefix("web/public/") for name in tracked_paths(revision, "web/public")}
    assets = {name for name in paths if WEB_ASSET.fullmatch(name)}
    expected = server | public | assets | {"dist/web/index.html"}
    if paths != expected or not any(name.endswith(".js") for name in assets) or not any(name.endswith(".css") for name in assets):
        raise ValueError("Build output differs from the expected server, web assets or tracked public files")
    files = {name: file_bytes(stage / name) for name in paths}
    for name in public:
        original = "web/public/" + name.removeprefix("dist/web/")
        if files[name] != git("show", f"{revision}:{original}"):
            raise ValueError(f"Published copy differs from the Git asset: {original}")
    for name in tracked_paths(revision, *STATIC_FILES):
        files[name] = git("show", f"{revision}:{name}")
    if not set(STATIC_FILES) <= files.keys():
        raise ValueError("Missing committed release documents or configuration")
    return files


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def write_archive(path, files):
    with path.open("xb") as destination:
        with gzip.GzipFile(filename="", fileobj=destination, mode="wb", mtime=0, compresslevel=9) as zipped:
            with tarfile.open(fileobj=zipped, mode="w|", format=tarfile.USTAR_FORMAT) as archive:
                for name, data in sorted(files.items()):
                    info = tarfile.TarInfo(name)
                    info.mode = 0o644
                    info.size = len(data)
                    archive.addfile(info, io.BytesIO(data))


def package(output):
    output = output.resolve(strict=True)
    if not output.is_dir() or output.is_relative_to(ROOT):
        raise ValueError("Choose an existing output directory outside this checkout")
    if sys.version_info < (3, 12):
        raise ValueError("Python 3.12 or later is required")
    revision = clean_revision()
    name = f"polyloquy-linux-{revision}.tar.gz"
    sidecar = name + ".sha256"
    if any(os.path.lexists(output / file) for file in (name, sidecar)):
        raise ValueError("A release or checksum with this revision already exists in the output directory")
    # Build with a minimal environment so user credentials, environment
    # loaders, npm configuration and Vite overrides cannot enter the release.
    inherited = {"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR"}
    env = {key: value for key, value in os.environ.items() if key.upper() in inherited}
    env.update({"CI": "true", "TZ": "UTC", "SOURCE_DATE_EPOCH": "0", "GOMAXPROCS": "2"})
    node = shutil.which("node")
    npm = shutil.which("npm")
    if not node or not npm:
        raise ValueError("Install the locked development dependencies with Node and npm first")
    node_version = subprocess.check_output([node, "--version"], cwd=ROOT, env=env, text=True).strip()
    npm_version = subprocess.check_output([npm, "--version"], cwd=ROOT, env=env, text=True).strip()
    node_match = re.fullmatch(r"v24\.(\d+)\.\d+", node_version)
    if not node_match or int(node_match.group(1)) < 13:
        raise ValueError("Build with a supported Node 24 release, at least 24.13.0")
    if not re.fullmatch(r"11\.\d+\.\d+", npm_version):
        raise ValueError("npm 11 is required")
    with tempfile.TemporaryDirectory(prefix=".polyloquy-build-", dir=output) as temp:
        stage = Path(temp)
        build(stage, node, env)
        files = collect(stage, revision)
        if clean_revision() != revision:
            raise ValueError("Git revision changed during the build")
        release = {
            "schema": 1,
            "revision": revision,
            "node": node_version,
            "npm": npm_version,
            "python": platform.python_version(),
            "zlib": zlib.ZLIB_RUNTIME_VERSION,
            "files": {
                path: {"sha256": sha256(data), "bytes": len(data)} for path, data in sorted(files.items())
            },
        }
        files["release.json"] = (json.dumps(release, indent=2) + "\n").encode()
        archive = stage / name
        write_archive(archive, files)
        with archive.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        (stage / sidecar).write_bytes(f"{digest}  {name}\n".encode())
        # Publish only complete files and refuse to overwrite a prior build.
        os.link(archive, output / name)
        os.link(stage / sidecar, output / sidecar)
    print(f"{digest}  {output / name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        package(args.output)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Build failed: {error}\n")
