"""Recreate the v13 rehearsal sources in a new directory. This command starts no services."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import subprocess


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def normalized(path):
    return path.read_text(encoding="utf-8").encode("utf-8")


def v13_source(repo, name, expected):
    working = normalized(repo / name)
    if digest(working) == expected:
        return working
    # Later rehearsals may update the working files. The published v13 tree is
    # immutable, and the independent LF digest below still checks each input.
    revision = "a3dc93d059d9bd2ca6cad0088f5a47060519ed3a"
    blob = subprocess.run(["git", "-C", str(repo), "show", revision + ":" + name],
                          check=True, capture_output=True, timeout=15).stdout
    return blob.decode("utf-8").replace("\r\n", "\n").encode("utf-8")


def emit(root, name, data):
    path = root / name
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("xb") as handle:
        handle.write(data)


def source_bytes(reference, name, expected):
    # A Windows Git checkout may translate newlines. Recover the recorded bytes.
    lf = normalized(reference / name)
    for candidate in [lf, lf.replace(b"\n", b"\r\n")]:
        if digest(candidate) == expected:
            return candidate
    raise ValueError("Reference source changed: " + name)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="new staging directory")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--observer", type=Path, help="exact pinned historical Capacity.exe")
    group.add_argument("--compiler", type=Path, help="pinned x64 .NET Framework csc.exe")
    args = parser.parse_args()
    ref = Path(__file__).resolve().parent
    repo = ref.parents[1]
    spec = json.loads((ref / "reference.json").read_bytes())
    require(spec["schema"] == 1, "Unknown reference schema")
    files = {}
    allowed = {"scripts/native-keycloak-fixture.mjs", "scripts/native-bootstrap-retirement.mjs",
               "scripts/postgres-lab.mjs", "scripts/start-native-keycloak-lab.ps1",
               "scripts/verify-native-keycloak.mjs", "tests/native-bootstrap-retirement.test.mjs"}
    for row in spec["files"]:
        name = row["path"]
        relative = Path(name)
        require(name in allowed and name not in files and not relative.is_absolute() and
                ".." not in relative.parts, "Invalid or duplicate output path")
        source = (repo / name).resolve()
        require(source.is_relative_to(repo) and source.is_file(), "Invalid reference source")
        original = v13_source(repo, name, row["baseLFsha256"])
        require(digest(original) == row["baseLFsha256"], "Source differs: " + name)
        lines = original.decode("utf-8").splitlines(keepends=True)
        for change in reversed(row["changes"]):
            start = change["line"] - 1
            end = start + change["remove"]
            require(0 <= start <= end <= len(lines), "Invalid source delta")
            lines[start:end] = change["insert"]
        content = "".join(lines).encode("utf-8")
        require(digest(content) == row["stagedSha256"], "Staged source differs: " + name)
        files[name] = content
    require(set(files) == allowed, "Incomplete reference file set")
    files["Capacity.cs"] = source_bytes(ref, "Capacity.cs", spec["Capacity.cs"])
    files["run-v13.ps1"] = source_bytes(ref, "controller.ps1", spec["controller.ps1"])
    expected = spec["observerExeSha256"]
    if args.observer:
        image = args.observer.read_bytes()
        require(digest(image) == expected, "Historical observer image differs")
    else:
        compiler = args.compiler.resolve(strict=True)
        require(digest(compiler.read_bytes()) == spec["frameworkCompilerSha256"], "Compiler differs")
    output = args.output.resolve()
    output.mkdir(exist_ok=False)
    emit(output, "Capacity.cs", files.pop("Capacity.cs"))
    if args.observer:
        emit(output, "Capacity.exe", image)
    else:
        executable = output / "Capacity.exe"
        subprocess.run([str(compiler), "/nologo", "/noconfig", "/platform:x64", "/optimize+",
                        "/checked+", "/target:exe", "/out:" + str(executable), str(output / "Capacity.cs")],
                       check=True, timeout=30)
        rebuilt = digest(executable.read_bytes())
        verifier = "scripts/verify-native-keycloak.mjs"
        old = expected.encode("ascii")
        require(files[verifier].count(old) == 1, "Cannot locate exact observer pin")
        files[verifier] = files[verifier].replace(old, rebuilt.encode("ascii"))
    for name, data in files.items():
        emit(output, name, data)
    print(json.dumps({"mode": "historical" if args.observer else "fresh compiler output",
                      "observerSha256":digest((output / "Capacity.exe").read_bytes()),
                      "verifierSha256": digest(files["scripts/verify-native-keycloak.mjs"])}))


if __name__ == "__main__":
    main()
