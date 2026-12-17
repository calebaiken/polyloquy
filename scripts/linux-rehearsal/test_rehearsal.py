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

    def test_identity_packages_cannot_be_substituted(self):
        for lock, index, ext in (("pg18-packages.json", "postgres.sha256", ".deb"),
                                 ("nginx-packages.json", "nginx.sha256", ".deb"),
                                 ("kc26-packages.json", "keycloak.sha256", "")):
            with self.subTest(lock=lock), TemporaryDirectory() as root:
                pins = json.loads((HERE / lock).read_text(encoding="utf-8"))
                name = next(iter(pins))
                target = Path(root) / (name + ext)
                with self.assertRaisesRegex(ValueError, "Unexpected package"):
                    seed["pinned_packages"](target.parent, lock, index, ext)
                target.write_bytes(bytes(pins[name]["size"]))
                with self.assertRaisesRegex(ValueError, "Digest mismatch"):
                    seed["pinned_packages"](target.parent, lock, index, ext)

    def test_stack_provisioning_keeps_secrets_out_of_operator_inputs(self):
        provision = runpy.run_path(str(HERE / "stack-config.py"))["inputs"]
        ids = [f"00000000-0000-4000-a000-{i:012d}" for i in range(6)]
        devices = [dict(id=ids[i], clientId="polyloquy-device-" + ids[i+2]) for i in (2, 3)]
        config = dict(owner=ids[0], realm="polyloquy-e1-" + ids[1], secret="s" * 32, devices=devices)
        files, env = provision(config)
        self.assertNotIn(config["secret"], json.dumps(files))
        self.assertIn("FORUM_OIDC_CLIENT_SECRET=" + config["secret"] + "\n", env)
        self.assertEqual(files["one"]["idpClientId"], ids[2])
        self.assertEqual(files["two"]["clientId"], devices[1]["clientId"])
        for key in ("secret", "owner", "realm"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                provision({**config, key: config[key] + "\nNODE_OPTIONS=unexpected"})
        for key in ("id", "clientId"):
            with self.subTest(key=key), self.assertRaises(ValueError):
                provision({**config, "devices": [devices[0], {**devices[1], key: devices[0][key]}]})

    def test_credential_replacement_preserves_the_issuer_and_rejects_leaks(self):
        from base64 import b64encode
        module = runpy.run_path(str(HERE / "rotate-secret.py"))
        change, scan = module["replacement"], module["scan"]
        old, new = "x" * 32, "y" * 32
        current = "FORUM_OIDC_ISSUER=https://example.invalid\nFORUM_OIDC_CLIENT_SECRET=" + old + "\n"
        candidate = current.replace(old, new)
        self.assertEqual(change(current, candidate), (old, new))
        for bad in (current, candidate + "EXTRA=1\n", candidate.replace(new, "x"),
                    candidate.replace("example", "foreign"), candidate + "FORUM_OIDC_CLIENT_SECRET=" + new + "\n"):
            with self.assertRaises(ValueError):
                change(current, bad)
        clean = b"z" * 65533
        self.assertEqual(scan(BytesIO(clean), (old, new), len(clean)), len(clean))
        for token in (old.encode(), new.encode(), b64encode(b"polyloquy-api:" + old.encode()),
                      b64encode(b"polyloquy-api:" + new.encode())):
            with self.assertRaises(ValueError):
                scan(BytesIO(clean + token), (old, new), 70000)
        with self.assertRaises(ValueError):
            scan(BytesIO(clean), (old, new), 65532)

    def test_stack_joins_issuer_outage_proxy_restart_and_volume_evidence(self):
        verify = runpy.run_path(str(HERE / "audit-stack.py"))["markers"]
        rev, package, volume = "a" * 40, "b" * 64, "c" * 64
        log = f"""PQ-BEGIN 00000000-0000-4000-a000-000000000010
PQ-LIVE-PACKAGE {rev} {package}
PQ-STACK-EMPTY
nginx.deb: OK
PQ-STACK-NGINX-VERIFIED
PQ-LIVE-START pqoriginal
PQ-LIVE-READY pqoriginal 40
PQ-STACK-ENROLLED
PQ-STACK-LISTEN polyloquy 4317 110
PQ-STACK-LISTEN pqproxy 8443 115
PQ-STACK-PROXY-CHECKED
PQ-STACK-MFA-TWO
PQ-STACK-PASSIVE
PQ-STACK-WORK-COMPLETE
PQ-STACK-LISTEN polyloquy 4317 120
PQ-STACK-RETRIED
PQ-STACK-IN-FLIGHT
PQ-STACK-KILLED
PQ-STACK-LISTEN polyloquy 4317 125
PQ-STACK-INTERRUPTED
PQ-STACK-STREAM
PQ-STACK-REVOKED
PQ-STACK-ISSUER-OFFLINE
PQ-STACK-FAIL-CLOSED
PQ-LIVE-START pqoriginal
PQ-LIVE-READY pqoriginal 15
PQ-STACK-RESULT {{}}
PQ-STACK-SQL 0|1|2|2
PQ-STACK-COLD {volume}
PQ-END 0
reboot: Power down
"""
        self.assertEqual(verify(log, rev, package, volume)[1], [40, 15])
        history, final = "8" * 64, "9" * 64
        first = log.split("PQ-END")[0].replace("PQ-STACK-RESULT", f"PQ-STACK-HISTORY {history}\nPQ-STACK-RESULT")
        both = first + f"""PQ-REQUEST-REBOOT
reboot: Restarting system
PQ-BEGIN 00000000-0000-4000-a000-000000000011
PQ-LIVE-PACKAGE {rev} {package}
PQ-STACK-REMOUNT {volume}
nginx.deb: OK
PQ-STACK-NGINX-VERIFIED
PQ-LIVE-START pqoriginal
PQ-LIVE-READY pqoriginal 30
PQ-STACK-LISTEN polyloquy 4317 110
PQ-STACK-LISTEN pqproxy 8443 115
PQ-STACK-ROTATED-AND-DENIED
PQ-STACK-REOPENED {history}
PQ-STACK-SQL 0|1|2|2
PQ-STACK-COLD {final}
PQ-END 0
reboot: Power down
"""
        self.assertEqual(verify(both, rev, package, final, reboot=True)[1], [40, 15, 30])
        with self.assertRaises(ValueError):
            verify(both, rev, package, final)
        with self.assertRaises(ValueError):
            verify(log, rev, package, volume, reboot=True)
        for old, new in (("000000000011", "000000000010"), ("reboot: Restarting system", ""),
                         ("PQ-REQUEST-REBOOT", "PQ-END 0"), ("PQ-STACK-REMOUNT", "PQ-STACK-EMPTY"),
                         ("REMOUNT " + volume, "REMOUNT " + final), ("REOPENED " + history, "REOPENED " + volume),
                         ("PQ-STACK-ROTATED-AND-DENIED", ""), ("PQ-STACK-REOPENED", "PQ-STACK-ENROLLED"),
                         ("PQ-STACK-HISTORY", "PQ-STACK-FAILED\nPQ-STACK-HISTORY"),
                         ("PQ-STACK-REMOUNT", "I/O error, dev vda\nPQ-STACK-REMOUNT")):
            with self.subTest(reboot=old), self.assertRaises(ValueError):
                verify(both.replace(old, new), rev, package, final, reboot=True)
        for old, new in (("120", "110"), ("8443", "4317"), ("nginx.deb: OK", ""),
                         ("0|1|2|2", "1|1|2|2"), ("PQ-STACK-STREAM", ""),
                         ("PQ-STACK-REVOKED", "PQ-STACK-STREAM"), ("PQ-STACK-FAIL-CLOSED", ""),
                         ("PQ-STACK-MFA-TWO", ""), ("PQ-STACK-RETRIED", ""),
                         ("125", "120"), ("PQ-STACK-KILLED", ""), ("PQ-STACK-IN-FLIGHT", ""),
                         ("PQ-STACK-INTERRUPTED", "PQ-STACK-WORK-COMPLETE"),
                         ("PQ-LIVE-READY pqoriginal 15", ""), ("PQ-STACK-ISSUER-OFFLINE", ""),
                         (volume, "d" * 64), (package, "e" * 64), (rev, "f" * 40),
                         ("PQ-END 0", "EXT4-fs error\nPQ-END 0")):
            with self.subTest(changed=old), self.assertRaises(ValueError):
                verify(log.replace(old, new), rev, package, volume)

    def test_only_pinned_keycloak_files_enter_guest(self):
        pins = json.loads((HERE / "kc26-packages.json").read_text(encoding="utf-8"))
        archive, = (item for item in runpy.run_path(str(HERE.parent / "stage-windows-identity.py"))["PACKAGES"]
                    if item[0] == "identity")
        self.assertEqual((pins["keycloak.zip"]["size"], pins["keycloak.zip"]["url"],
                          pins["keycloak.zip"]["sha256"]), archive[2:])
        self.assertEqual(sum(key.endswith(".deb") for key in pins), 8)
        with TemporaryDirectory() as root:
            directory = Path(root)
            (directory / "private.key").touch()
            (directory / "sample.zip").write_bytes(b"abc")
            lock = directory / "input.json"
            lock.write_text(json.dumps({"sample.zip": {"size": 3,
                "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}}), encoding="utf-8")
            files = seed["pinned_packages"](directory, lock, "checksums")
            self.assertEqual(set(files), {"sample.zip", "checksums"})
            self.assertTrue(files["checksums"].endswith(b"  sample.zip\n"))
            lock.write_text('{"../private.key": {}}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unsafe package name"):
                seed["pinned_packages"](directory, lock, "checksums")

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
        # An empty emulated floppy is unrelated to the guest's root disk.
        self.assertEqual(identity["boot_id"](start + "I/O error, dev fd0, sector 0\n" + end), boot)
        for error in ("I/O error, dev vda, sector 2962952", "Detected aborted journal",
                      "EXT4-fs error (device vda1)", "/usr/bin/systemctl: Input/output error"):
            with self.subTest(error=error), self.assertRaises(ValueError):
                identity["boot_id"](start + error + "\n" + end)
        for invalid in (start, end, start + start + end, start + "PQ-END 1\n" + end,
                        start + "PQ-PG-FAILED\n" + end, end + start, start + "PQ-END 0\n"):
            with self.assertRaises(ValueError):
                identity["boot_id"](invalid)

    def test_session_binding_digest_matches_postgres_rows_and_rejects_aliases(self):
        from hashlib import sha256
        digest = runpy.run_path(str(HERE / "audit-work.py"))["installation_digest"]
        a = "abcde123-4567-4000-8000-0123456789ab"
        b = "bbbde123-4567-4000-8000-0123456789ab"
        first = dict(idpClientId=a, clientId="polyloquy-device-" + b)
        second = dict(idpClientId=b, clientId="polyloquy-device-" + a)
        expected = f"{a}|polyloquy-device-{b}\n{b}|polyloquy-device-{a}\n".encode("ascii")
        self.assertEqual(digest([second, first]), sha256(expected).hexdigest())
        for devices in ([], [first, first], [first, dict(second, clientId=first["clientId"])],
                        [first, dict(second, idpClientId=a)], [dict(first, idpClientId="-" * 36)]):
            with self.subTest(devices=devices), self.assertRaises(ValueError):
                digest(devices)

    def test_provider_lifecycle_must_bind_both_starts_and_receipt_to_this_boot(self):
        verify = runpy.run_path(str(HERE / "audit-keycloak.py"))["markers"]
        revision, package, proof = "1" * 40, "2" * 64, "3" * 64
        steps = [f"PQ-LIVE-PACKAGE {revision} {package}", "PQ-LIVE-START pqoriginal",
                 "PQ-LIVE-READY pqoriginal 349", "PQ-LIVE-CHECK 1", "PQ-LIVE-PASS 1",
                 "PQ-LIVE-CHECK 2", "PQ-LIVE-PASS 2", "PQ-LIVE-CHECK 3", "PQ-LIVE-SOURCE-STOPPED",
                 "PQ-LIVE-PASS 3", "PQ-LIVE-CHECK 4", "PQ-LIVE-PASS 4", "PQ-LIVE-CHECK 5",
                 "PQ-LIVE-START pqrecovery", "PQ-LIVE-READY pqrecovery 215", "PQ-LIVE-PASS 5",
                 "PQ-LIVE-CHECK 6", "PQ-LIVE-PASS 6", "PQ-LIVE-VERIFIED " + proof,
                 "PQ-LIVE-SQL pqoriginal 0|1|1|1|0|0", "PQ-LIVE-SQL pqrecovery 0|1|1|1|1|0",
                 "PQ-LIVE-STOPPED", "PQ-END 0"]
        log = "\n".join(steps)
        self.assertEqual(verify(log, revision, package, proof), [349, 215])
        disk = "e" * 64
        work = (log.replace("PQ-LIVE-START pqoriginal", "PQ-LIVE-EMPTY\nPQ-LIVE-START pqoriginal")
                .replace("pqoriginal 0|1|1|1|0|0", "pqoriginal 0|1|1|2|0|0")
                .replace("pqrecovery 0|1|1|1|1|0", "pqrecovery 0|1|1|1|2|0")
                .replace("PQ-END 0", "PQ-LIVE-COLD " + disk + "\nPQ-END 0"))
        self.assertEqual(verify(work, revision, package, proof, work_volume=disk), [349, 215])
        service = (work.replace("PQ-LIVE-PASS 5", "\n".join((
            "PQ-STACK-NGINX-VERIFIED", "PQ-STACK-LISTEN polyloquy 4317 310", "PQ-STACK-LISTEN pqproxy 8443 325",
            "PQ-CUTOVER-OFFLINE", "PQ-CUTOVER-PENDING 2", "PQ-CUTOVER-RETIRED 2", "PQ-LIVE-PASS 5")))
            .replace("PQ-LIVE-PASS 6", "\n".join(("PQ-CUTOVER-ENROLLED", "PQ-STACK-LISTEN polyloquy 4317 352",
                "PQ-CUTOVER-AUTHENTICATED", "PQ-STACK-LISTEN polyloquy 4317 398",
                "PQ-CUTOVER-REOPENED", "PQ-LIVE-PASS 6")))
            .replace("PQ-LIVE-SQL pqoriginal", "PQ-CUTOVER-STOPPED\nPQ-LIVE-SQL pqoriginal")
            .replace("pqrecovery 0|1|1|1|2|0", "pqrecovery 0|1|1|1|0|0"))
        bindings = ("b" * 64, "c" * 64)
        service = (service.replace("PQ-LIVE-SQL pqrecovery", "PQ-CUTOVER-BINDINGS pqoriginal " + bindings[0]
                                   + "\nPQ-LIVE-SQL pqrecovery")
                   .replace("PQ-LIVE-STOPPED", "PQ-CUTOVER-BINDINGS pqrecovery " + bindings[1]
                            + "\nPQ-CUTOVER-CLOSED 1|0|0\nPQ-LIVE-STOPPED"))
        self.assertEqual(verify(service, revision, package, proof, work_volume=disk, bindings=bindings), [349, 215])
        rotation = (service.replace("PQ-STACK-LISTEN polyloquy 4317 398",
                        "PQ-CUTOVER-STALE-REFUSED\nPQ-CUTOVER-SECRET-REPLACED\nPQ-STACK-LISTEN polyloquy 4317 398")
                    .replace("PQ-CUTOVER-REOPENED", "PQ-CUTOVER-ORIGINAL-SESSION\nPQ-CUTOVER-REOPENED")
                    .replace("PQ-LIVE-COLD", "PQ-CUTOVER-SECRET-CHECKED\nPQ-LIVE-COLD"))
        self.assertEqual(verify(rotation, revision, package, proof, work_volume=disk,
                                bindings=bindings, rotation=True), [349, 215])
        for step in ("STALE-REFUSED", "SECRET-REPLACED", "ORIGINAL-SESSION", "SECRET-CHECKED"):
            with self.subTest(step=step), self.assertRaises(ValueError):
                verify(rotation.replace("PQ-CUTOVER-" + step, ""), revision, package, proof, work_volume=disk,
                       bindings=bindings, rotation=True)
        with self.assertRaises(ValueError):
            verify(service, revision, package, proof, work_volume=disk, bindings=bindings, rotation=True)
        with self.assertRaises(ValueError):
            verify(rotation, revision, package, proof, work_volume=disk, bindings=bindings)
        for value, substitute in ((bindings[1], bindings[0]), (bindings[0], "d" * 64),
                                  ("CLOSED 1|0|0", "CLOSED 1|1|0"), ("CLOSED 1|0|0", "CLOSED 1|0|1"),
                                  ("0|1|1|1|0|0", "0|1|1|1|2|0"), ("398", "352"), ("8443", "8444"),
                                  ("PQ-CUTOVER-OFFLINE", ""), ("PQ-CUTOVER-PENDING 2", "PQ-CUTOVER-PENDING 1"),
                                  ("PQ-CUTOVER-RETIRED 2", ""), ("PQ-CUTOVER-REOPENED", ""),
                                  ("PQ-CUTOVER-AUTHENTICATED", ""), ("PQ-CUTOVER-STOPPED", "")):
            with self.subTest(value=value), self.assertRaises(ValueError):
                verify(service.replace(value, substitute), revision, package, proof, work_volume=disk, bindings=bindings)
        with self.assertRaises(ValueError):
            verify(service, revision, package, proof, work_volume=disk)
        with self.assertRaises(ValueError):
            verify(work, revision, package, proof, work_volume=disk, bindings=bindings)
        for changed in (log, work.replace(disk, "a" * 64), work.replace("PQ-LIVE-EMPTY", ""),
                        work.replace("0|1|1|1|2|0", "0|1|1|1|2|1"), work.replace("0|1|1|2|0|0", "0|1|1|1|0|0")):
            with self.assertRaises(ValueError):
                verify(changed, revision, package, proof, work_volume=disk)
        for tampered in (log.replace(proof, "0" * 64), log.replace("1|1|1|1|0", "1|1|1|1|1"),
                         log.replace(steps[8], ""), log.replace(steps[9], steps[9] + "\n" + steps[9]),
                         log.replace(steps[15], "PQ-LIVE-FAILED"), log.replace(steps[14], steps[2])):
            with self.assertRaises(ValueError):
                verify(tampered, revision, package, proof)

    def test_provider_receipt_needs_real_rotation_and_fresh_factor(self):
        verify = runpy.run_path(str(HERE / "audit-keycloak.py"))["receipt"]
        with TemporaryDirectory() as root:
            archive = Path(root) / "test.cms"
            archive.write_bytes(b"fixture")
            retirement = dict(copiedTokenActiveAtProvider=False, copiedGrant=401, restoredRefreshRotated=True,
                              verifiedRestoredClaims=True, oldRefresh=400, sessionsAfterLogout=0,
                              loggedOutAccessActive=False, previousClientEnabled=False)
            checks = [dict(observedVersion="26.8.2", accessSeconds=300, refreshReuse=0, registration=False),
                      dict(usage=2, artifacts=1, approvedFile=True),
                      dict(scratchEmpty=True, liveCaptureRefused=True, sha256=identity["digest"](archive), bytes=123),
                      dict(restoredBytes=123, epochChanged=True, refused=4, sessionsBeforeRetirement=1), retirement,
                      dict(originalTotpReused=True, replacementApi=200, staleEpoch=409, approvalReplay=409,
                           exactHistory=True, exactFile=True, originalUsage=2, additionalUsage=0,
                           sourceSessionPreserved=True)]
            trace = [dict(stage=stage, callbackCode=stage == "after-otp", callbackError=False,
                          fieldNames=[factor] if stage == "after-password" else [])
                     for factor in ("totpSecret", "otp") for stage in ("authorization", "after-password", "after-otp")]
            record = dict(checks=[dict(details=c) for c in checks], formTrace=trace)
            self.assertIs(verify(record, archive), False)
            for key in ("restoredRefreshRotated", "verifiedRestoredClaims", "loggedOutAccessActive",
                        "previousClientEnabled"):
                retirement[key] = not retirement[key]
                with self.assertRaisesRegex(ValueError, "retirement"):
                    verify(record, archive)
                retirement[key] = not retirement[key]
            trace[4]["fieldNames"] = ["totpSecret"]
            with self.assertRaisesRegex(ValueError, "MFA"):
                verify(record, archive)

            trace[4]["fieldNames"] = ["otp"]
            trace.extend(dict(item) for item in trace[-3:])
            record["recoveryScenario"] = "interrupted-inbox"
            checks[1].update(preRevoked=1, crashedDuringStream=True)
            checks[3].update(sessionsBeforeRetirement=2)
            retirement.update(grantsDenied=2, retired=2)
            checks[5].update(additionalUsage=1, work=dict(interrupted=1, partialBytes=42, charges=1, estimated=True,
                             remainingReservation=0, exactRetries=2, conflicts=2, extraInvocations=0))
            self.assertIs(verify(record, archive, work=True), False)
            for detail, key, change in [(retirement, "retired", 1), (retirement, "grantsDenied", 1),
                                        (checks[1], "crashedDuringStream", False), (checks[3], "sessionsBeforeRetirement", 1),
                                        (checks[5]["work"], "extraInvocations", 1), (checks[5]["work"], "partialBytes", 0),
                                        (trace[7], "fieldNames", ["totpSecret"])]:
                original = detail[key]
                detail[key] = change
                with self.subTest(detail=key), self.assertRaises(ValueError):
                    verify(record, archive, work=True)
                detail[key] = original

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
