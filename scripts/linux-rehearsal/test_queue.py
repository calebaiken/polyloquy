"""Queue measurements must rule out both replay and extra work."""
from pathlib import Path
import runpy
import unittest

audit = runpy.run_path(str(Path(__file__).with_name("audit-queue.py")))


def serial():
    agency = "PQ-STACK-LISTEN polyloquy 4317 "
    proxy = "PQ-STACK-LISTEN pqproxy 8443 "
    log = [agency + "22", proxy + "20", "PQ-STACK-RESULT {}"]
    for i in range(1, 5):
        sender, peer = "ab" if i % 2 else "ba"
        log.extend([f"PQ-QUEUE-CLIENT submit {sender} {i}",
                    f"PQ-QUEUE-DRAIN {i} {100*i} {100*i+40} 5000 15001", proxy + str(30+i)])
        if i == 2:
            log.append(agency + "23")
        log.extend([f"PQ-QUEUE-READ {i} {side} {{}}" for side in "ab"])
        log.extend([f"PQ-QUEUE-CLIENT retry {peer} {i}", f"PQ-QUEUE-PASS {i}"])
    return "\n".join(log)


def activity():
    events, intervals = [], []

    def job(i, state):
        events.append((len(events) + 1, "job.updated",
                       dict(id=i, state=state, attempts=int(state != "queued"))))

    for start in range(0, 32, 8):
        for i in range(start, start + 8):
            job(i, "queued")
        for i in range(start, start + 4):
            job(i, "running")
        intervals.append(dict(first=len(events)))
        for i in range(start, start + 4):
            job(i, "completed")
            job(i+4, "running")
        for i in range(start + 4, start + 8):
            job(i, "completed")
    return events, intervals


class QueueTests(unittest.TestCase):
    def test_distinct_clients_and_full_outage_required(self):
        read = audit["read_intervals"]
        log = serial()
        self.assertEqual(len(read(log)), 4)
        for original, replacement in [
            ("15001", "14999"), ("5000 15001", "30000 40000"), ("retry b 1", "retry a 1"),
            ("READ 4 b", "READ 4 a"), ("submit b 4", "submit a 4"),
            ("PQ-STACK-LISTEN polyloquy 4317 23", ""), ("PQ-QUEUE-PASS 4", ""),
            ("PQ-QUEUE-PASS 2", "PQ-QUEUE-PASS 2\nPQ-QUEUE-PASS 2"),
        ]:
            with self.subTest(original=original), self.assertRaises(ValueError):
                read(log.replace(original, replacement, 1))

    def test_no_fifth_job_between_samples(self):
        validate = audit["scheduler"]
        events, intervals = activity()
        validate(events, intervals)
        # Start job 5 immediately before job 1 finishes. Endpoint counts still match.
        events[12][2].update(id=4, state="running")
        events[13][2].update(id=0, state="completed")
        with self.assertRaisesRegex(ValueError, "Concurrent job limit"):
            validate(events, intervals)

    def test_refuse_extra_attempt_or_incomplete_drain(self):
        validate = audit["scheduler"]
        events, intervals = activity()
        with self.assertRaisesRegex(ValueError, "not drained"):
            validate(events[:-1], intervals)
        intervals[1]["first"] -= 1
        with self.assertRaisesRegex(ValueError, "Wrong queue"):
            validate(events, intervals)
        events[8][2]["attempts"] = 2
        with self.assertRaisesRegex(ValueError, "Retry"):
            validate(events, intervals)
