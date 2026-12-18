"""Independent restart chronology checks. No live Keycloak or Windows required."""
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import sqlite3
from pathlib import Path
import runpy
import unittest


module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/verify-native-pair.py"))
check = module["verify_restart"]
Rejected = module["VerificationError"]


def iso(milliseconds):
    return datetime.fromtimestamp(milliseconds / 1000, tz=timezone.utc).isoformat(timespec="milliseconds")


class RestartAuditTests(unittest.TestCase):
    def setUp(self):
        self.launches = [{"started": t, "exited": t + 100, "pid": t + 5}
                         for t in (100, 300, 800, 1000, 1200, 1400)]
        self.restart = {"originalPid": 2, "replacementPid": 3, "unavailable": 502,
                        "unauthenticated": 401, "offlineAt": 600, "readyAt": 750,
                        "closedAt": 1510, "exitCode": 0}
        self.times = [iso(t) for t in (110, 120, 130, 140, 150, 160, 310, 320, 820, 830, 1040, 1450)]

    def evaluate(self, **changes):
        return check({"agencyRestart": {**self.restart, **changes}}, 500, self.launches, self.times)

    def test_pending_profile_requires_owner_writes_after_denied_peer_restarts(self):
        details = {"agencyRestart": {**self.restart, "closedAt": 1750}}
        launches = self.launches + [{"started": 1600, "exited": 1700, "pid": 1605}]
        commands = self.times[:8] + [iso(1040), iso(1620), iso(1650)]
        self.assertEqual(check(details, 500, launches, commands, pending=True)["postRestartCommands"], 3)
        for altered in (self.times, commands + [iso(1660)], commands[:9] + [iso(1450), iso(1650)],
                        commands[:8] + [iso(820)] + commands[9:]):
            with self.assertRaises(Rejected):
                check(details, 500, launches, altered, pending=True)
        with self.assertRaises(Rejected):
            check(details, 500, launches, commands)

    def test_request_digest_denial_and_owner_continuity_match_the_database(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE events(id INTEGER PRIMARY KEY, type, created_at, data)")
        db.executemany("INSERT INTO events(type,created_at,data) VALUES('security.auth_denied',?,?)",
                       [(iso(t), '{"route":"/api/session","method":"GET"}')
                        for t in (50, 150, 350, 700, 850, 1050, 1220, 1260, 1450, 1650)])
        launches = self.launches + [{"started": 1600, "exited": 1700, "pid": 1605}]
        digest = hashlib.sha256(b'["run","mail"]').hexdigest()
        details = {"pendingRevocation": {"keyDigest": digest}}
        run = {"roomId": "room", "threadId": "first", "requestKey": "run"}
        sent = {"id": "communication:room:mail"}
        original = {"id": "first", "title": "One request", "roomId": "room"}
        followup = {"id": "second", "title": "Owner continuity", "roomId": "room", "createdAt": iso(1620)}

        def verify(peer=sent, owner=followup):
            module["verify_pending"](db, details, launches, run, peer, [original, owner])

        verify()
        with self.assertRaises(Rejected):
            verify(peer={"id": "communication:room:changed"})
        for change in ({"roomId": "foreign"}, {"createdAt": iso(1450)}):
            with self.assertRaises(Rejected):
                verify(owner={**followup, **change})
        db.execute("UPDATE events SET created_at=? WHERE id=8", (iso(1440),))
        with self.assertRaises(Rejected):
            verify()

    def test_disconnected_interval(self):
        self.assertEqual(self.evaluate(), {"restartVerified": True, "probeIntervalMs": 150,
                                           "postRestartCommands": 4, "replacementExit": 0})

    def test_reject_inconsistent_process_and_boundary(self):
        for changes in ({"replacementPid": 2}, {"originalPid": 105}, {"replacementPid": 1005},
                        {"offlineAt": 499}, {"readyAt": 550}, {"readyAt": 801}, {"readyAt": 710.5},
                        {"unavailable": 401}, {"unauthenticated": 200},
                        {"exitCode": 1}, {"exitCode": False}, {"closedAt": 1499}):
            with self.subTest(changes=changes), self.assertRaises(Rejected):
                self.evaluate(**changes)

    def test_invalid_process_and_ambiguous_clock_are_rejected(self):
        for key, value in (("pid", False), ("pid", -1), ("started", "100"), ("exited", 200.5)):
            with self.subTest(key=key, value=value), self.assertRaises(Rejected):
                check({"agencyRestart": self.restart}, 500,
                      [{**self.launches[0], key: value}, *self.launches[1:]], self.times)
        self.times[0] = self.times[0].split("+")[0]
        with self.assertRaisesRegex(Rejected, "no time zone"):
            self.evaluate()

    def test_every_command_needs_an_active_client(self):
        for i in range(len(self.times)):
            altered = deepcopy(self.times)
            altered[i] = iso(650)
            with self.subTest(index=i), self.assertRaises(Rejected):
                check({"agencyRestart": self.restart}, 500, self.launches, altered)
        for wrong in (self.times[:-1], self.times + [iso(1450)]):
            with self.assertRaises(Rejected):
                check({"agencyRestart": self.restart}, 500, self.launches, wrong)


if __name__ == "__main__":
    unittest.main()
