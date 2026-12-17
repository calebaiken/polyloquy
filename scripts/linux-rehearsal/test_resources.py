"""Reject plausible but incorrect resource and unattended-work evidence."""
from contextlib import closing
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sqlite3
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
resources = runpy.run_path(str(HERE / "audit-resources.py"))
stack = runpy.run_path(str(HERE / "audit-stack.py"))


def profile():
    rows = []
    log = ""
    for i in range(10):
        units = {}

        def add(name, group, mb, tasks):
            units[name] = dict(group=group, processes=[group], cpuUs=i * 1000, throttledUs=0,
                               quotaUs=90000 if name == "polyloquy" else 100000, periodUs=100000,
                               oom=0, killed=0, hits=0, refused=0,
                               **{"memory.max": mb << 20, "memory.peak": 2000, "memory.current": 1000,
                                  "pids.max": tasks, "pids.current": 1})

        if 1 <= i <= 8:
            add("pqpostgres", 11, 128, 64)
            add("pq-issuer-pqoriginal-1" if i < 4 else "pq-issuer-pqrecovery-2", 12 if i < 4 else 13, 512, 128)
        if 5 <= i <= 7:
            add("polyloquy", 20 + i, 224, 64)
            add("pqproxy", 40, 48, 16)
            log += f"PQ-STACK-LISTEN polyloquy 4317 {20+i}\n"
            if i == 5:
                log += "PQ-STACK-LISTEN pqproxy 8443 40\n"
        rows.append(dict(ms=i * 250, seq=i, ticks=i * 25, busyTicks=i * 10, units=units, kills=0,
                         swapKiB=0, swapFreeKiB=0, availableKiB=1200, totalKiB=500000,
                         rootFree=10000000, stateFree=2000000, stallsUs=dict(cpu=i, memory=i, io=i)))
    return rows, log


class EvidenceTests(unittest.TestCase):
    def test_host_requires_same_boot_and_exact_bytes(self):
        rows, log = profile()
        with TemporaryDirectory() as tmp:
            file = Path(tmp) / "resources.jsonl"
            file.write_bytes(b"\n".join(json.dumps(v).encode() for v in [dict(boot="a", cpus=1, hz=100), *rows]))
            log += "\nPQ-RESOURCES " + sha256(file.read_bytes()).hexdigest() + "\nPQ-LIVE-COLD "
            verify = resources["verify"]
            report = verify(file, log, "a", recovery=True)
            self.assertEqual(report["services"]["polyloquy"]["instances"], 3)
            self.assertEqual(report["services"]["pqpostgres"]["observedCpuSeconds"], 0.008)
            self.assertEqual(report["busyPercent"], 40)
            with self.assertRaises(ValueError):
                verify(file, log, "b", recovery=True)
            file.write_bytes(file.read_bytes() + b"\n")
            with self.assertRaises(ValueError):
                verify(file, log, "a", recovery=True)

    def test_sample_gaps_pressure_and_unit_limits(self):
        rows, log = profile()
        for field, value in (("kills", 1), ("swapKiB", 1), ("seq", 6), ("ms", 4000),
                             ("stateFree", 0), ("availableKiB", 0), ("stallsUs", {}), ("units", {})):
            with self.subTest(field=field), self.assertRaises(ValueError):
                bad = deepcopy(rows)
                bad[5][field] = value
                resources["summarize"](bad, log, True)
        for field, value in (("group", 26), ("oom", 1), ("killed", 1), ("hits", 1), ("refused", 1),
                             ("quotaUs", 100000), ("pids.max", 128), ("memory.max", 0), ("processes", [55])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                bad = deepcopy(rows)
                bad[5]["units"]["polyloquy"][field] = value
                resources["summarize"](bad, log, True)

    def test_proxy_outage_requires_the_same_agency_and_a_matching_gap(self):
        log = "PQ-STACK-LISTEN polyloquy 4317 3\nPQ-STACK-LISTEN pqproxy 8443 4\nPQ-STACK-LISTEN pqproxy 8443 5"
        rows = [dict(ms=250*i, units={"polyloquy": dict(processes=[3]), "pq-issuer-pqoriginal-1": {}})
                for i in range(9)]
        rows[0]["units"]["pqproxy"] = dict(processes=[4])
        rows[-1]["units"]["pqproxy"] = dict(processes=[5])
        gap = resources["proxy_gap"]
        self.assertEqual(gap(rows, log, 1800), dict(samples=7, sampleSpanMs=1500))
        with self.assertRaises(ValueError):
            gap(rows, log, 3000)
        for name in ("pqproxy", "polyloquy"):
            bad = deepcopy(rows)
            bad[4]["units"][name] = dict(processes=[9])
            with self.assertRaises(ValueError):
                gap(bad, log, 1800)

    def test_no_command_or_new_charge_can_cross_the_offline_boundary(self):
        task = dict(id="task", state="completed", roomId="room", runId="run")
        usage = dict(runId="run", costUsd=1)
        events = {"task.updated": [(29, dict(task, state="running")), (41, task)],
                  "usage.recorded": [(34, usage)], "communication.created": [(39, dict(id="result"))]}
        actions = [(i,) for i in (7, 10, 13, 17, 19, 30, 43)]
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.execute("CREATE TABLE events(id, type, room_id, run_id)")
            conn.execute("INSERT INTO events VALUES(34,'usage.recorded','room','run')")

            def check(interval=(30, 41, 1800), cost=1):
                stack["check_unattended"](events.__getitem__, actions, task, dict(id="result"),
                                           dict(usage, roomId="room", costUsd=cost), interval, conn)

            check()
            for interval in ((29, 41, 1800), (34, 41, 1800), (30, 40, 1800), (30, 41, 0)):
                with self.assertRaises(ValueError):
                    check(interval)
            with self.assertRaises(ValueError):
                check(cost=2)
            conn.execute("UPDATE events SET room_id='other'")
            with self.assertRaises(ValueError):
                check()
            conn.execute("UPDATE events SET room_id='room'")
            conn.execute("INSERT INTO events VALUES(37,'security.command_attempt','room','run')")
            with self.assertRaises(ValueError):
                check()
