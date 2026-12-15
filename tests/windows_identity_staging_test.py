"""Offline checks for compact Windows lab staging, with no installed runtime."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile, ZipInfo

stage = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/stage-windows-identity.py"))


class WindowsIdentityStaging(unittest.TestCase):
    def plan(self, *names):
        with ZipFile(BytesIO(), "w") as archive:
            for name in names:
                archive.writestr(name, b"sample")
            return stage["plan"]("database", "pgsql", archive)

    def test_projection(self):
        names = ["pgsql/bin/postgres.exe", "pgsql/bin/libpq.dll", "pgsql/lib/test.dll",
                 "pgsql/share/postgresql.conf.sample"]
        actual = self.plan(*names, "pgsql/bin/optional.exe", "pgsql/pgAdmin 4/app.exe")
        self.assertEqual(list(actual), names)
        self.assertTrue(stage["selected"]("java", "lib/modules"))
        self.assertFalse(stage["selected"]("java", "lib/src.zip"))
        self.assertFalse(stage["selected"]("java", "jmods/java.base.jmod"))

    def test_unsafe_or_ambiguous_inventory(self):
        link = ZipInfo("pgsql/bin/linked.dll")
        link.external_attr = 0o120777 << 16
        for entry in ("pgsql/../file", "pgsql/share/a:b", "pgsql/share/dir./b",
                      r"pgsql/share/a\b", "pgsql/share/a\x00b", "other/file", "/pgsql/share/file",
                      "pgsql/share/./file", "pgsql/share/FILE", link):
            with self.subTest(entry=entry), self.assertRaises(ValueError):
                self.plan("pgsql/share/file", entry)

    def test_detached_digest_and_exact_files(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            sample = root / "sample"
            sample.write_bytes(b"original")
            receipt = root / stage["RECEIPT"]
            raw = json.dumps({"packages": {p[0]: p[-1] for p in stage["PACKAGES"]},
                              "files": {"sample": sha256(b"original").hexdigest()}}).encode()
            receipt.write_bytes(raw)
            digest = sha256(raw).hexdigest()
            verify = stage["verify"]
            verify(root, digest)
            with self.assertRaises(ValueError):
                verify(root, "0" * 64)
            sample.write_bytes(b"modified")
            with self.assertRaises(ValueError):
                verify(root, digest)
            sample.write_bytes(b"original")
            (root / "extra").write_bytes(b"additional")
            with self.assertRaises(ValueError):
                verify(root, digest)
            receipt.write_bytes(raw + b" ")
            with self.assertRaisesRegex(ValueError, "receipt has changed"):
                verify(root, digest)


if __name__ == "__main__":
    unittest.main()
