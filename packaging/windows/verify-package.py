"""Read a pinned Polyloquy MSI without installing it. Run on Windows with Python -I -S."""
import argparse
import ctypes as c
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
RUNTIMES = {"msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return sha256(data).hexdigest()


def checked(code):
    if code:
        raise OSError(code, "Windows Installer read failed")


def field(api, record, index, binary):
    if not binary:
        text = c.create_unicode_buffer(4096)
        size = c.c_uint(len(text))
        checked(api.MsiRecordGetStringW(record, index, text, c.byref(size)))
        return text.value
    data = bytearray()
    chunk = c.create_string_buffer(65536)
    while True:
        size = c.c_uint(len(chunk))
        checked(api.MsiRecordReadStream(record, index, chunk, c.byref(size)))
        if not size.value:
            return data
        data.extend(chunk.raw[:size.value])


def inspect_msi(path):
    api = c.WinDLL("msi.dll", winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
    db = c.c_uint()
    checked(api.MsiOpenDatabaseW(str(path), None, c.byref(db)))  # read-only

    def query(table, *columns, stream=None):
        rows = []
        view = c.c_uint()
        sql = "SELECT " + ", ".join(f"`{col}`" for col in columns) + f" FROM `{table}`"
        if stream:
            require(re.fullmatch(r"[a-zA-Z0-9_.-]+", stream), "Invalid stream identifier")
            sql += f" WHERE `Name`='{stream}'"
        checked(api.MsiDatabaseOpenViewW(db, sql, c.byref(view)))
        try:
            checked(api.MsiViewExecute(view, 0))
            while True:
                record = c.c_uint()
                status = api.MsiViewFetch(view, c.byref(record))
                if status == 259:  # ERROR_NO_MORE_ITEMS
                    return rows
                checked(status)
                try:
                    rows.append(tuple(field(api, record, i + 1, stream) for i in range(len(columns))))
                finally:
                    api.MsiCloseHandle(record)
        finally:
            api.MsiCloseHandle(view)

    try:
        properties = dict(query("Property", "Property", "Value"))
        rules = query("Upgrade", "UpgradeCode", "VersionMin", "VersionMax", "Attributes", "ActionProperty")
        directories = {key: (parent, name) for key, parent, name in
                       query("Directory", "Directory", "Directory_Parent", "DefaultDir")}
        components = dict(query("Component", "Component", "Directory_"))
        files = query("File", "File", "Component_", "FileName", "FileSize")
        [(cabinet,)] = query("Media", "Cabinet")
        require(cabinet.startswith("#") and len(cabinet) > 1, "Expected one embedded cabinet")
        [(payload,)] = query("_Streams", "Data", stream=cabinet[1:])
        return properties, rules, directories, components, files, payload
    finally:
        api.MsiCloseHandle(db)


def target_path(directories, directory, filename):
    parts = [filename.split("|")[-1]]
    seen = set()
    while directory != "AppDirectory":
        require(directory not in seen and directory in directories, "Unexpected installation directory")
        seen.add(directory)
        directory, name = directories[directory]
        parts.append(name.split(":")[0].split("|")[-1])
    require(all(re.fullmatch(r"[\w.-]+", p) and p not in (".", "..") for p in parts), "Invalid path")
    return "/".join(reversed(parts))


def verify_package(installer, archive, pin):
    release = json.loads((ROOT / "release.json").read_text(encoding="utf-8-sig"))
    product = ET.parse(ROOT / "Polyloquy.wxs").find("{*}Product")
    version = release["productVersion"]
    msi = installer / f"Polyloquy-Alpha-{version}-x64.msi"
    manifest = json.loads((installer / "installer-manifest.json").read_text(encoding="utf-8-sig"))
    require(digest(msi.read_bytes()) == pin.lower() == manifest["msiSha256"], "MSI hash mismatch")
    require(digest(archive.read_bytes()) == release["zipSha256"] == manifest["applicationZipSha256"]
            and manifest["appRevision"] == release["appRevision"], "ZIP or source mismatch")

    props, rules, directories, components, files, payload = inspect_msi(msi)
    code = "{" + product.attrib["Id"] + "}"
    family = "{" + product.attrib["UpgradeCode"] + "}"
    require(props["ProductCode"] == manifest["productCode"] == code and props["UpgradeCode"] == family
            and props["ProductVersion"] == manifest["productVersion"] == product.attrib["Version"] == version,
            "Installer identity mismatch")
    require(sorted(rules) == sorted([(family, "", version, "1", "WIX_UPGRADE_DETECTED"),
                                     (family, version, "", "2", "WIX_DOWNGRADE_DETECTED")]),
            "Unexpected upgrade or downgrade rules")
    parent, name = directories["AppDirectory"]
    require(parent == "LocalAppDataFolder" and name.split("|")[-1] == "Polyloquy Alpha",
            "Unexpected installation root")
    expected = {entry["path"]: entry["sha256"] for entry in manifest["files"]}
    require(len(files) == len(manifest["files"]) == len(expected) == 18, "Unexpected payload count")
    with ZipFile(archive) as client:
        names = [f.filename for f in client.infolist() if not f.is_dir()]
        require(len(names) == 15 and set(names) == set(expected) - RUNTIMES, "Unexpected ZIP contents")
        require(all(digest(client.read(n)) == expected[n] for n in names), "ZIP payload mismatch")

    # Cabinet entries are MSI file keys. Resolve actual destination paths via
    # the Component and Directory tables, including the nested asset folders.
    with TemporaryDirectory(prefix="polyloquy-package-") as temp:
        folder = Path(temp)
        cab = folder / "payload.cab"
        cab.write_bytes(payload)
        dest = folder / "expanded"
        dest.mkdir()
        system = c.create_unicode_buffer(32768)
        length = c.WinDLL("kernel32.dll", winmode=0x800).GetSystemDirectoryW(system, len(system))
        require(0 < length < len(system), "Windows system directory unavailable")
        subprocess.run([str(Path(system.value) / "expand.exe"), str(cab), "-F:*", str(dest)],
                       check=True, capture_output=True, timeout=60)
        keys = {row[0] for row in files}
        require(len(keys) == len(files) and keys == {p.name for p in dest.iterdir()}, "Cabinet keys differ")
        actual = {}
        for key, component, filename, size in files:
            path = target_path(directories, components[component], filename)
            data = (dest / key).read_bytes()
            require(len(data) == int(size), "Cabinet size mismatch")
            actual[path] = digest(data)
        require(actual == expected, "Installed paths or bytes differ from manifest")
    return {"version": version, "product": code, "msiSha256": pin.lower(), "upgradeRules": rules,
            "payload": len(actual), "zipFiles": len(names), "appRevision": release["appRevision"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("installer", type=Path, help="Directory containing the MSI and installer manifest")
    parser.add_argument("archive", type=Path, help="The pinned application ZIP")
    parser.add_argument("sha256", help="Independent SHA-256 of the MSI")
    args = parser.parse_args()
    try:
        result = verify_package(args.installer.resolve(strict=True), args.archive, args.sha256)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Package verification failed ({error})\n")
    print(json.dumps(result))
