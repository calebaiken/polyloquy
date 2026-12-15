"""Offline assembly checks for the Windows x64 alpha distribution."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

portable = runpy.run_path(str(Path(__file__).resolve().parents[1] / "packaging/windows/portable.py"))


def sample_image():
    data = bytearray(256)
    data[:2] = b"MZ"
    data[60] = 64
    data[64:71] = b"PE\0\0\x64\x86\x01"
    data[104] = 128  # First section size.
    data[108] = 128  # First section pointer.
    return bytes(data)


class WindowsPortable(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.client = Path(temp.name).resolve()
        self.release = self.client / portable["RELEASE"]
        self.destination = self.client / "client.zip"
        for name, source in portable["inputs"](self.client).items():
            data = sample_image() if name.endswith(".dll") else source.name.encode()
            for file in (source, self.release / name):
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(data)
        (self.release / "polyloquy.exe").write_bytes(sample_image())

    def reject(self):
        with self.assertRaises((ValueError, FileNotFoundError)):
            portable["package"](self.client, self.destination)
        self.assertFalse(self.destination.exists())

    def test_source_revision_and_exact_git_blob_required(self):
        check = portable["check_source"]
        def git(*args):
            return subprocess.check_output(["git", "-c", "core.autocrlf=false", *args], cwd=portable["REPO"])

        revision = git("rev-parse", "HEAD").decode().strip()
        with self.assertRaises(ValueError):
            check(self.client, revision[:7])
        with ZipFile(BytesIO(git("archive", "--format=zip", revision + ":clients/polyloquy"))) as source:
            source.extractall(self.client)
        check(self.client, revision)
        spec = self.client / "pubspec.yaml"
        spec.write_bytes(spec.read_bytes() + b"\n")
        with self.assertRaises(ValueError):
            check(self.client, revision)
        spec.unlink()
        with self.assertRaises(FileNotFoundError):
            check(self.client, revision)

    def test_empty_truncated_and_stale_copies(self):
        for name in ("data/app.so", "flutter_windows.dll", "native_assets.json",
                     "data/flutter_assets/NOTICES.Z", "oidc_windows_plugin.dll"):
            copy = self.release / name
            data = copy.read_bytes()
            for change in (b"", data[:-1], bytes([data[0] ^ 1]) + data[1:]):
                with self.subTest(name=name, length=len(change)):
                    copy.write_bytes(change)
                    self.reject()
            copy.write_bytes(data)

    def test_launcher_cannot_be_truncated_or_wrong_architecture(self):
        data = sample_image()
        for invalid in (b"MZ", data[:-1], data[:68] + b"\x4c\x01" + data[70:]):
            (self.release / "polyloquy.exe").write_bytes(invalid)
            self.reject()

    def test_extra_or_missing_files(self):
        (self.release / "unexpected.pdb").write_bytes(b"debug")
        self.reject()
        (self.release / "unexpected.pdb").unlink()
        (self.release / "data/app.so").unlink()
        self.reject()

    def test_repeated_build_is_identical_and_cannot_overwrite(self):
        digest = portable["package"](self.client, self.destination)
        self.assertEqual(sha256(self.destination.read_bytes()).hexdigest(), digest)
        with ZipFile(self.destination) as out:
            self.assertEqual(len(out.namelist()), 15)
            for name in out.namelist():
                self.assertEqual(out.read(name), (self.release / name).read_bytes())
        self.assertEqual(portable["package"](self.client, self.client / "again.zip"), digest)
        with self.assertRaises(FileExistsError):
            portable["package"](self.client, self.destination)
        self.assertEqual(sha256(self.destination.read_bytes()).hexdigest(), digest)


if __name__ == "__main__":
    unittest.main()
