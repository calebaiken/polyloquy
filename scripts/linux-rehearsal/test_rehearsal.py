"""Host-only refusal checks. No virtual machine or extra dependencies needed."""
import base64
from contextlib import closing
from hashlib import sha512
from io import BytesIO
import json
from pathlib import Path
import runpy
import sqlite3
import tarfile
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
seed = runpy.run_path(str(HERE / "make-seed.py"))
packages = seed["npm_packages"]
identity = runpy.run_path(str(HERE / "audit-identity.py"))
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

    def test_database_package_cannot_be_substituted(self):
        with TemporaryDirectory() as root:
            pins = json.loads((HERE / "pg18-packages.json").read_text(encoding="utf-8"))
            name = next(iter(pins))
            target = Path(root) / (name + ".deb")
            with self.assertRaisesRegex(ValueError, "Unexpected database package"):
                seed["database_packages"](target.parent)
            target.write_bytes(bytes(pins[name]["size"]))
            with self.assertRaisesRegex(ValueError, "Digest mismatch"):
                seed["database_packages"](target.parent)

    def test_provider_comparison_counts_duplicates_and_ignores_physical_order(self):
        heading = b"COPY public.client (id, display) FROM stdin;\n"
        a, b, end = b"1\tfirst\n", b"2\tsecond\n", b"\\.\n"
        decode = identity["parse_copy_rows"]
        original = decode(heading + a + b + end)
        self.assertEqual(original, decode(heading + b + a + end))
        self.assertNotEqual(original, decode(heading + a + a + b + end))
        self.assertNotEqual(original, decode(heading + a + b.replace(b"second", b"changed") + end))
        for invalid in (b"", heading + a, heading + end + heading + end, b"COPY other.x FROM stdin;\n"):
            with self.assertRaises(ValueError):
                decode(invalid)

    def test_provider_session_count_requires_matching_independent_evidence(self):
        sessions = b"COPY public.offline_client_session (id) FROM stdin;"
        tables = {sessions: [b"a", b"b"], b"COPY public.realm (id) FROM stdin;": [b"c"]}
        summary = dict(tables=2, rows=3, sessions=2)
        identity["verify_counts"](tables, summary)
        for key in summary:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "Provider counts"):
                identity["verify_counts"](tables, {**summary, key: summary[key] + 1})
        tables[b"COPY public.offline_client_session (name) FROM stdin;"] = []
        with self.assertRaisesRegex(ValueError, "Provider counts"):
            identity["verify_counts"](tables, dict(tables=3, rows=3, sessions=2))

    def test_identity_boot_requires_clean_shutdown(self):
        boot = "e93247d1-bdf0-472f-82d6-a479a2448bb4"
        start = "PQ-BEGIN " + boot + "\n"
        end = "PQ-END 0\nreboot: Power down\n"
        self.assertEqual(identity["boot_id"](start + end), boot)
        for invalid in (start, end, start + start + end, start + "PQ-END 1\n" + end,
                        start + "PQ-PG-FAILED\n" + end, end + start, start + "PQ-END 0\n"):
            with self.assertRaises(ValueError):
                identity["boot_id"](invalid)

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
