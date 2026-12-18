"""Cross-platform controls for read-only Windows package verification."""
from pathlib import Path
import json
import runpy
from tempfile import TemporaryDirectory
import unittest

audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / "packaging/windows/verify-package.py"))
verify = audit["verify_package"]
target_path = audit["target_path"]


class WindowsPackageTests(unittest.TestCase):
    def test_msi_destination_uses_long_target_names(self):
        directories = {"assets": ("data", "FLUTTE~1|flutter_assets:Source"),
                       "data": ("AppDirectory", "data")}
        self.assertEqual(target_path(directories, "assets", "ASSETM~1.BIN|AssetManifest.bin"),
                         "data/flutter_assets/AssetManifest.bin")

    def test_cycles_foreign_roots_and_ambiguous_paths_are_refused(self):
        for directories in ({"dir": ("dir", "data")}, {"dir": ("other", "data")},
                            {"dir": ("AppDirectory", "..")}, {"dir": ("AppDirectory", "a/b")}):
            with self.assertRaises(ValueError):
                target_path(directories, "dir", "file")
        for name in ("", ".", "..", "../payload", "file:stream", "FILE~1|a\\b"):
            with self.assertRaises(ValueError):
                target_path({}, "AppDirectory", name)

    def test_detached_pin_and_application_zip_checked_before_windows_api(self):
        release = json.loads((audit["ROOT"] / "release.json").read_text(encoding="utf-8-sig"))
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            msi = root / f"Polyloquy-Alpha-{release['productVersion']}-x64.msi"
            msi.write_bytes(b"not a Windows installer")
            pin = audit["digest"](msi.read_bytes())
            (root / "installer-manifest.json").write_text(json.dumps({
                "msiSha256": pin, "applicationZipSha256": release["zipSha256"]
            }), encoding="utf8")

            with self.assertRaisesRegex(ValueError, "MSI hash mismatch"):
                verify(root, msi, "0" * 64)
            with self.assertRaisesRegex(ValueError, "ZIP or source mismatch"):
                verify(root, msi, pin)


if __name__ == "__main__":
    unittest.main()
