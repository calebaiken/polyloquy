"""Run the actual guest dependency command offline with two synthetic package locks."""
import base64
from hashlib import sha512
from io import BytesIO
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
packages = runpy.run_path(str(HERE / "make-seed.py"))["npm_packages"]
PACKAGE = "polyloquy-test-dependency"


def pin(root, version):
    content = json.dumps({"name": PACKAGE, "version": version,
                          "scripts": {"install": 'node -e "process.exit(42)"'}}).encode()
    stream = BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        member = tarfile.TarInfo("package/package.json")
        member.size = len(content)
        archive.addfile(member, BytesIO(content))
    data = stream.getvalue()
    digest = sha512(data)
    key = digest.hexdigest()
    path = root / "_cacache/content-v2/sha512" / key[:2] / key[2:4] / key[4:]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return {"version": version, "resolved": f"https://registry.invalid/{PACKAGE}-{version}.tgz",
            "integrity": "sha512-" + base64.b64encode(digest.digest()).decode()}


def release(folder, dep):
    target = folder / "release"
    target.mkdir(parents=True)
    manifest = {"name": "fixture", "version": "1.0.0", "dependencies": {PACKAGE: dep["version"]}}
    (target / "package.json").write_text(json.dumps(manifest))
    lock = dict(manifest, lockfileVersion=3, packages={"": manifest, "node_modules/" + PACKAGE: dep})
    (target / "package-lock.json").write_text(json.dumps(lock))


class OfflineInstall(unittest.TestCase):
    def test_offline_upgrade_ignores_previous_cache_and_preserves_stages(self):
        bash = (str(Path(os.environ["ProgramFiles"]) / "Git/bin/bash.exe")
                if sys.platform == "win32" else shutil.which("bash"))
        self.assertTrue(bash and Path(bash).is_file(), "Install Bash or Git for Windows")
        with TemporaryDirectory(prefix="pq offline ") as temp:
            root = Path(temp)
            script = (HERE / "stage-dependencies.sh").read_bytes().replace(b"\r\n", b"\n")
            (root / "install.sh").write_bytes(script)
            cache = root / "cache"
            old, new = pin(cache, "1.0.0"), pin(cache, "1.1.0")
            for name, deps in [("old.tar", [old]), ("both.tar", [old, new])]:
                with (root / name).open("wb") as media:
                    packages(cache, {dep["integrity"] for dep in deps}, media)
            release(root / "missing", new)
            release(root / "upgrade", new)
            release(root / "previous", old)
            release(root / "occupied", new)
            marker = root / "occupied/release/node_modules/keep"
            marker.parent.mkdir()
            marker.write_bytes(b"preserve")

            def run(folder, media):
                env = {k: v for k, v in os.environ.items() if k.upper() in
                       {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR"}}
                env.update(HOME=temp, USERPROFILE=temp, npm_config_offline="true", npm_config_update_notifier="false")
                return subprocess.run([bash, "--noprofile", "--norc", "-c",
                                       'bash install.sh "$PWD/$1" "$PWD/$2"', "--", folder, media],
                                      cwd=root, env=env, capture_output=True, text=True, timeout=90)

            failed = run("missing", "old.tar")
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn("ENOTCACHED", failed.stderr)
            self.assertNotEqual(run("occupied", "both.tar").returncode, 0)
            self.assertEqual(marker.read_bytes(), b"preserve")
            for folder, dep in [("previous", old), ("upgrade", new)]:
                installed = run(folder, "both.tar")
                self.assertEqual(installed.returncode, 0, installed.stderr)
                found = root / folder / "release/node_modules" / PACKAGE / "package.json"
                self.assertEqual(json.loads(found.read_bytes())["version"], dep["version"])
                self.assertNotEqual(run(folder, "both.tar").returncode, 0)
                self.assertTrue(found.is_file())


if __name__ == "__main__":
    unittest.main()
