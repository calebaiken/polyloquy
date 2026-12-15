"""Verify the Windows release copy against its build inputs before pinning a ZIP."""
import argparse
from hashlib import sha1, sha256
import json
from pathlib import Path
import re
import stat
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

REPO = Path(__file__).resolve().parents[2]
X64 = Path("build/windows/x64")
RELEASE = X64 / "runner/Release"
ASSETS = (
    "AssetManifest.bin", "FontManifest.json", "NativeAssetsManifest.json", "NOTICES.Z",
    "fonts/MaterialIcons-Regular.otf", "shaders/ink_sparkle.frag", "shaders/stretch_effect.frag",
)


def inputs(client):
    assets = client / "build/flutter_assets"
    flutter = client / "windows/flutter/ephemeral"
    return {
        "flutter_windows.dll": flutter / "flutter_windows.dll",
        "data/icudtl.dat": flutter / "icudtl.dat",
        "data/app.so": client / "build/windows/app.so",
        "native_assets.json": assets / "NativeAssetsManifest.json",
        **{f"data/flutter_assets/{name}": assets / name for name in ASSETS},
        **{f"{p}_plugin.dll": client / X64 / "plugins" / p / "Release" / f"{p}_plugin.dll"
           for p in ("oidc_windows", "url_launcher_windows", "window_to_front")},
    }


def require_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not info.st_size or path.resolve(strict=True) != path:
        raise ValueError(f"Expected a nonempty regular file at {path}")


def check_source(client, revision):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Use the full application commit ID")
    tree = subprocess.check_output(
        ["git", "ls-tree", "-rz", revision + ":clients/polyloquy"], cwd=REPO
    )
    for row in tree.rstrip(b"\0").split(b"\0"):
        metadata, name = row.split(b"\t", 1)
        mode, kind, oid = metadata.split()
        path = client / name.decode()
        if kind != b"blob" or mode not in (b"100644", b"100755") or path.resolve(strict=True) != path:
            raise ValueError(f"Unexpected source entry {name!r}")
        # Hash as Git does, independent of the checkout's line-ending filters.
        data = path.read_bytes()
        if sha1(b"blob %d\0" % len(data) + data).hexdigest().encode() != oid:
            raise ValueError(f"Source differs from the application commit at {name!r}")


def check_pe(name, data):
    # The executable is linked directly into Release. It has no second copy
    # to compare, so also check the x64 image and all raw section extents.
    offset = int.from_bytes(data[60:64], "little")
    header = data[offset:offset + 24]
    sections = int.from_bytes(header[6:8], "little")
    table = offset + 24 + int.from_bytes(header[20:22], "little")
    if (len(data) < 64 or not data.startswith(b"MZ") or offset < 64
            or not header.startswith(b"PE\0\0\x64\x86") or not sections
            or table + sections * 40 > len(data)):
        raise ValueError(f"Invalid Windows x64 image {name}")
    for start in range(table, table + sections * 40, 40):
        size = int.from_bytes(data[start + 16:start + 20], "little")
        pointer = int.from_bytes(data[start + 20:start + 24], "little")
        if size and (not pointer or pointer + size > len(data)):
            raise ValueError(f"Truncated Windows image {name}")


def inspect(client):
    release = client / RELEASE
    expected = inputs(client)
    actual = {p.relative_to(release).as_posix() for p in release.rglob("*") if not p.is_dir()}
    if actual != set(expected) | {"polyloquy.exe"}:
        raise ValueError("Windows release file set does not match the installer")
    hashes = {}
    for name in sorted(actual):
        path = release / name
        require_file(path)
        data = path.read_bytes()
        if name in expected:
            require_file(expected[name])
            if expected[name].read_bytes() != data:
                raise ValueError(f"Incomplete or stale CMake copy of {name}")
        if name.endswith((".exe", ".dll")):
            check_pe(name, data)
        hashes[name] = sha256(data).hexdigest()
    return hashes


def package(client, destination):
    hashes = inspect(client)
    with ZipFile(destination, "x") as archive:
        for name in hashes:
            entry = ZipInfo(name)  # Stable timestamp, ordering and attributes.
            entry.create_system = 0
            archive.writestr(entry, (client / RELEASE / name).read_bytes(), ZIP_DEFLATED)
    with ZipFile(destination) as archive:
        if archive.namelist() != list(hashes) or any(
            sha256(archive.read(name)).hexdigest() != digest for name, digest in hashes.items()
        ):
            raise ValueError("Portable ZIP verification failed")
    return sha256(destination.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client", type=Path, help="Fresh client build from a Git archive")
    parser.add_argument("revision", help="Full commit used to stage clients/polyloquy")
    parser.add_argument("destination", type=Path, help="New ZIP path")
    args = parser.parse_args()
    client = args.client.resolve(strict=True)
    check_source(client, args.revision)
    digest = package(client, args.destination)
    print(json.dumps({"appRevision": args.revision, "zipSha256": digest}))


if __name__ == "__main__":
    main()
