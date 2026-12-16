"""Host-only refusal checks. No virtual machine or extra dependencies needed."""
import base64
from contextlib import closing
from hashlib import sha512
from io import BytesIO
from pathlib import Path
import runpy
import sqlite3
import tarfile
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
packages = runpy.run_path(str(HERE / "make-seed.py"))["npm_packages"]
audit = runpy.run_path(str(HERE / "audit.py"))
verify = audit["verify"]


class RehearsalTest(unittest.TestCase):
    def test_only_the_lockfile_selected_tarball_crosses_into_media(self):
        content = b"approved deterministic bytes"
        digest = sha512(content)
        h = digest.hexdigest()
        integrity = "sha512-" + base64.b64encode(digest.digest()).decode()
        with TemporaryDirectory() as root:
            cache = Path(root)
            selected = cache / "_cacache/content-v2/sha512" / h[:2] / h[2:4] / h[4:]
            selected.parent.mkdir(parents=True)
            selected.write_bytes(content)
            (selected.parent / "unrelated").write_bytes(b"unrelated")
            (cache / ".npmrc").write_bytes(b"private")
            (cache / "_logs").mkdir()
            output = BytesIO()
            packages(cache, [integrity], output)
            output.seek(0)
            with tarfile.open(fileobj=output, mode="r:") as tar:
                name = "cache/" + selected.relative_to(cache).as_posix()
                self.assertEqual(tar.getnames(), [name])
                self.assertEqual(tar.extractfile(name).read(), content)
            selected.write_bytes(b"different")
            with self.assertRaisesRegex(ValueError, "Corrupt npm package"):
                packages(cache, [integrity], BytesIO())
            with self.assertRaisesRegex(ValueError, "SHA-512"):
                packages(cache, [integrity.replace("sha512", "sha1")], BytesIO())

    def test_stopped_reader_preserves_evidence_and_rejects_pending_data(self):
        with TemporaryDirectory() as root:
            path = Path(root) / 'forum.sqlite'
            with closing(sqlite3.connect(path)) as writer:
                writer.execute('PRAGMA journal_mode=WAL')
                writer.execute('CREATE TABLE example(id INTEGER PRIMARY KEY)')
            wal = Path(str(path) + '-wal')
            wal.touch()
            uri = path.as_uri() + '?mode=ro&immutable=1'
            with closing(sqlite3.connect(uri, uri=True)) as reader:
                audit['check_stopped_copy'](path, reader)
                self.assertEqual(wal.read_bytes(), b'')
                self.assertFalse(Path(str(path) + '-shm').exists())
                for suffix in ('-wal', '-journal', '.lock'):
                    with self.subTest(suffix=suffix):
                        sidecar = Path(str(path) + suffix)
                        sidecar.write_bytes(b'pending')
                        with self.assertRaisesRegex(ValueError, 'cleanly stopped'):
                            audit['check_stopped_copy'](path, reader)
                        self.assertEqual(sidecar.read_bytes(), b'pending')
                        sidecar.unlink()

    def test_guest_marker_alone_and_repeated_boot_ids_do_not_pass(self):
        with TemporaryDirectory() as root:
            log = Path(root) / "guest.log"
            for body in ("PQ-END 0", ("PQ-BEGIN " + "a" * 36 + "\n") * 2,
                         "PQ-EXERCISE-FAILED line 2 status 1\nPQ-END 0"):
                with self.subTest(body=body):
                    log.write_text(body, encoding="utf-8")
                    with self.assertRaises(ValueError):
                        verify(log, None, None, None, "1" * 64, "2" * 64)


if __name__ == "__main__":
    unittest.main()
