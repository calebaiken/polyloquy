"""Check a Polyloquy Linux release and its sidecar without extracting it."""

import argparse
import gzip
import hashlib
import json
import re
import sys
import tarfile
import zlib
from pathlib import Path


MANIFEST = "release.json"
LOOPBACK_HTTPS = "packaging/linux/loopback-https.conf"
# Keep this isolated listener bound to the reviewed configuration even when
# a modified release includes a self-consistent inventory and checksum.
LOOPBACK_HTTPS_SHA256 = {
    2: "ababad371f5855cba8d50967200b6d1fdb52e8c73e89ac26b098bf3ff53f8f0d",
    3: "cc43bbb36ee7939864a7e1f651ff66fcaaaaf78dfbe14f0b9e92665ec9462543",
}
REQUIRED_FILES = {
    "package.json",
    "package-lock.json",
    "packaging/linux/README.md",
    "packaging/linux/polyloquy.service",
    "docs/ALPHA_SECURITY_DESIGN.md",
    "docs/DEVICE_CLEANUP.md",
    "docs/E1_APPROVAL.md",
    "docs/E1_BOUNDARY.md",
    "docs/ENCRYPTED_AGENCY_BACKUP.md",
    "docs/NATIVE_AUTH.md",
    "scripts/check-private-https.mjs",
    "scripts/export-native-setup.mjs",
    "dist/server/main.js",
    "dist/server/operator.js",
    "dist/server/agency-backup.js",
    "dist/web/index.html",
    "dist/web/fonts/eb-garamond-LICENSE.txt",
    "dist/web/fonts/eb-garamond-latin-400-normal.woff2",
    "dist/web/fonts/inter-LICENSE.txt",
    "dist/web/fonts/inter-latin-400-normal.woff2",
    "dist/web/fonts/inter-latin-500-normal.woff2",
    "dist/web/fonts/inter-latin-600-normal.woff2",
    "dist/web/fonts/jetbrains-mono-LICENSE.txt",
    "dist/web/fonts/jetbrains-mono-latin-400-normal.woff2",
}
JSON_FILES = {MANIFEST, "package.json", "package-lock.json"}
RELEASE_NAME = re.compile(r"polyloquy-linux-([a-f0-9]{40})\.tar\.gz")
SHA256 = re.compile(r"[a-f0-9]{64}")
SHA512_INTEGRITY = re.compile(r"sha512-[A-Za-z0-9+/]{86}==")
COMPONENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
WEB_ASSET = re.compile(r"dist/web/assets/[A-Za-z0-9_-]+\.(?:js|css)")
SEMVER = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
ZLIB_VERSION = re.compile(r"[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:[.-][A-Za-z0-9-]+)*")
MAX_RELEASE_BYTES = 64 * 1024 * 1024
MAX_JSON_BYTES = 4 * 1024 * 1024
MAX_MEMBERS = 1024


class VerificationError(ValueError):
    pass


class ReleaseMember(tarfile.TarInfo):
    @classmethod
    def frombuf(cls, buf, encoding, errors):
        try:
            member = super().frombuf(buf, encoding, errors)
        except tarfile.EOFHeaderError:
            raise
        except tarfile.HeaderError as error:
            # tarfile may treat an invalid header after a valid member as EOF.
            raise VerificationError("Invalid archive header") from error
        if buf[257:265] != tarfile.POSIX_MAGIC or member.type != tarfile.REGTYPE:
            raise VerificationError("Archive must contain only regular USTAR files")
        if (member.mode, member.uid, member.gid, member.mtime) != (0o644, 0, 0, 0):
            raise VerificationError("Archive member has noncanonical mode, owner or timestamp")
        if member.uname or member.gname or member.linkname or member.devmajor or member.devminor:
            raise VerificationError("Archive member has unexpected owner, link or device metadata")
        return member


def allowed_file(name):
    parts = name.split("/")
    if any(not COMPONENT.fullmatch(part) or part.endswith(".") for part in parts):
        return False
    if name in (MANIFEST, LOOPBACK_HTTPS) or name in REQUIRED_FILES or WEB_ASSET.fullmatch(name):
        return True
    return (len(parts) >= 3 and parts[0] == "dist"
            and parts[1] in ("server", "shared") and parts[-1].endswith(".js"))


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise VerificationError("A JSON object contains duplicate keys")
    return result


def load_object(raw):
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    if not isinstance(value, dict):
        raise VerificationError("Expected a JSON object")
    return value


def verify_lock(package, lock):
    if (package.get("private") is not True or package.get("type") != "module"
            or package.get("scripts", {}).get("start") != "node dist/server/main.js"
            or package.get("engines", {}).get("node") != ">=24.13.0 <25"):
        raise VerificationError("Unexpected release package runtime contract")
    if lock.get("lockfileVersion") != 3 or not isinstance(lock.get("packages"), dict):
        raise VerificationError("A version 3 npm lockfile is required")
    root = lock["packages"].get("")
    fields = ("name", "version", "dependencies", "devDependencies", "engines")
    if (not isinstance(root, dict) or not isinstance(package.get("dependencies"), dict)
            or not package["dependencies"]
            or any(root.get(field) != package.get(field) for field in fields)
            or any(lock.get(field) != package.get(field) for field in ("name", "version"))):
        raise VerificationError("Release package and lockfile root disagree")
    if any(package.get(field) for field in ("workspaces", "optionalDependencies")):
        raise VerificationError("Workspace and optional root dependencies are out of scope")
    production = 0
    for name, entry in lock["packages"].items():
        if name == "":
            continue
        if (not name.startswith("node_modules/") or not isinstance(entry, dict)
                or entry.get("link") or entry.get("inBundle")
                or not str(entry.get("resolved", "")).startswith("https://registry.npmjs.org/")
                or not SHA512_INTEGRITY.fullmatch(str(entry.get("integrity", "")))):
            raise VerificationError("Lock entry is not a pinned npm registry package")
        if entry.get("dev") is not True:
            if any(key in entry for key in ("hasInstallScript", "os", "cpu", "libc", "optional")):
                raise VerificationError("Production lock includes a script or platform-specific package")
            production += 1
    if any(not isinstance(lock["packages"].get("node_modules/" + name), dict)
           or lock["packages"]["node_modules/" + name].get("dev") is True
           for name in package["dependencies"]):
        raise VerificationError("A production dependency is missing from the lock")
    return production


def verify_manifest(manifest, revision, actual):
    if set(manifest) != {"schema", "revision", "node", "npm", "python", "zlib", "files"}:
        raise VerificationError("Unexpected release manifest schema")
    if type(manifest["schema"]) is not int or manifest["schema"] not in (1, 2, 3) or manifest["revision"] != revision:
        raise VerificationError("Archive name and release revision disagree")
    expected_proxy = LOOPBACK_HTTPS_SHA256.get(manifest["schema"])
    if (LOOPBACK_HTTPS in actual) != (expected_proxy is not None):
        raise VerificationError("Loopback HTTPS configuration disagrees with release schema")
    if expected_proxy is not None and actual[LOOPBACK_HTTPS]["sha256"] != expected_proxy:
        raise VerificationError("Unexpected loopback HTTPS configuration")
    for field, prefix in (("node", "v"), ("npm", ""), ("python", "")):
        value = manifest[field]
        if not isinstance(value, str) or not value.startswith(prefix) or not SEMVER.fullmatch(value[len(prefix):]):
            raise VerificationError("A release tool version is missing or malformed")
    if not isinstance(manifest["zlib"], str) or not ZLIB_VERSION.fullmatch(manifest["zlib"]):
        raise VerificationError("The release compression library version is malformed")
    node_version = tuple(map(int, manifest["node"][1:].split(".")))
    if node_version[0] != 24 or node_version[1] < 13 or not manifest["npm"].startswith("11."):
        raise VerificationError("Release has unsupported Node or npm versions")
    if not isinstance(manifest["files"], dict) or manifest["files"].keys() != actual.keys():
        raise VerificationError("Archive inventory and manifest disagree")
    for name, record in manifest["files"].items():
        if (not isinstance(record, dict) or record.keys() != {"sha256", "bytes"}
                or type(record["bytes"]) is not int or not isinstance(record["sha256"], str)
                or not SHA256.fullmatch(record["sha256"]) or record != actual[name]):
            raise VerificationError("Archive member bytes do not match the manifest")


def read_members(raw):
    inventory = {}
    documents = {}
    required = REQUIRED_FILES.copy()
    previous = ""
    names = set()
    total = 0
    with gzip.GzipFile(fileobj=raw, mode="rb") as expanded:
        with tarfile.open(fileobj=expanded, mode="r:", tarinfo=ReleaseMember) as archive:
            for member in archive:
                name = member.name
                if not allowed_file(name) or name <= previous or name.casefold() in names:
                    raise VerificationError("Archive inventory contains a disallowed, duplicate or unsorted path")
                previous = name
                names.add(name.casefold())
                total += member.size
                if len(names) > MAX_MEMBERS or member.size < 0 or total > MAX_RELEASE_BYTES:
                    raise VerificationError("Release exceeds verification limits")
                with archive.extractfile(member) as stream:
                    if name == "dist/server/agency-backup.js":
                        # Older rollback packages have a database-only operator.
                        content = stream.read()
                        if b"./workspace-backup.js" in content:
                            required.add("dist/server/workspace-backup.js")
                        if b"./identity-backup.js" in content:
                            required.add("dist/server/identity-backup.js")
                        sha256 = hashlib.sha256(content).hexdigest()
                    elif name in JSON_FILES:
                        if member.size > MAX_JSON_BYTES:
                            raise VerificationError("Release metadata exceeds verification limits")
                        content = stream.read()
                        documents[name] = load_object(content)
                        sha256 = hashlib.sha256(content).hexdigest()
                    else:
                        sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
                if name != MANIFEST:
                    inventory[name] = {"bytes": member.size, "sha256": sha256}
            # USTAR terminates with two zero blocks and is padded to a record.
            end = archive.offset + 2 * tarfile.BLOCKSIZE
            padded = ((end + tarfile.RECORDSIZE - 1) // tarfile.RECORDSIZE) * tarfile.RECORDSIZE
            remaining = padded - expanded.tell()
            if expanded.read(remaining + 1) != bytes(remaining):
                raise VerificationError("Release has invalid tar padding or trailing members")
    if (not required <= inventory.keys() or MANIFEST not in documents
            or not any(name.startswith("dist/shared/") for name in inventory)
            or not any(name.startswith("dist/web/assets/") and name.endswith(".js") for name in inventory)):
        raise VerificationError("Release is missing a runtime, client asset or operator file")
    return inventory, documents


def verify(path):
    filename = RELEASE_NAME.fullmatch(path.name)
    if not filename:
        raise VerificationError("Expected a full-revision Linux archive name")
    revision = filename[1]
    with path.open("rb") as raw:
        if path.stat().st_size > MAX_RELEASE_BYTES:
            raise VerificationError("Compressed release exceeds verification limits")
        sha256 = hashlib.file_digest(raw, "sha256").hexdigest()
        expected_sidecar = f"{sha256}  {path.name}\n".encode("ascii")
        with Path(str(path) + ".sha256").open("rb") as sidecar:
            if sidecar.read(len(expected_sidecar) + 1) != expected_sidecar:
                raise VerificationError("SHA-256 sidecar does not match the named archive")
        raw.seek(0)
        gzip_header = raw.read(10)
        if len(gzip_header) != 10 or gzip_header[:8] != b"\x1f\x8b\x08\x00\x00\x00\x00\x00":
            raise VerificationError("GZIP header contains an unexpected filename, timestamp or format")
        raw.seek(0)
        inventory, documents = read_members(raw)
    verify_manifest(documents[MANIFEST], revision, inventory)
    production = verify_lock(documents["package.json"], documents["package-lock.json"])
    return {"revision": revision, "archiveSha256": sha256,
            "payloadFiles": len(inventory), "productionPackages": production}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    try:
        result = verify(args.archive)
    except (OSError, ValueError, TypeError, AttributeError, EOFError, tarfile.TarError, zlib.error) as error:
        print(f"Release verification failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
