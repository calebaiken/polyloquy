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
    def test_flutter_replay_covers_exact_room_ids_after_cursor(self):
        history = {key: [] for key in ("runs", "messages", "usage")}
        events = [(i, "job.updated", {}, "other" if i % 3 == 0 else "r", None) for i in range(1, 51)]
        ids = [i for i in range(6, 51) if i % 3]
        digest = audit["fingerprint"]
        expected = dict(prior=5, head=50, events=len(ids), replay=digest(ids), projection=digest([[], [], [], []]))
        interval = dict(last=50, reads=[expected.copy(), expected.copy()])
        args = history, [], events, "r", 5, interval, 0
        verify = audit["verify_projection"]
        self.assertEqual(verify(*args, flutter=True), len(ids))
        with self.assertRaises(ValueError):
            verify(*args)  # JSON replay also requires the event types.
        for wrong in ([5] + ids[1:], [6] + ids[1:], ids[:-1], ids[::-1], [ids[1]] + ids[1:]):
            interval["reads"][1]["replay"] = digest(wrong)
            with self.assertRaises(ValueError):
                verify(*args, flutter=True)

    def test_flutter_retry_requires_original_sender_after_drain(self):
        room = "/api/rooms"
        send = room + "/:roomId/communications"
        activate = room + "/:roomId/deliveries/:id/activate"
        setup = [(room, 201), (room + "/:id/threads", 201), ("/api/models/:id", 200)]
        setup.extend([(room + "/:id/agents", 201)] * 8)
        events = []

        def command(device, route, code):
            row = dict(deviceId=device, route=route, requestId=str(len(events)))
            events.append((len(events)+1, "security.command_attempt", row))
            events.append((len(events)+1, "security.command_result", dict(row, statusCode=code)))

        for route, code in setup:
            command("a", route, code)
        record = dict(a="a", b="b", cursor=len(events))
        for route, code in [(send, 201)] * 2 + [(activate, 200)] * 8:
            command("a", route, code)
        first = len(events)
        events.append((first+1, "task.updated", {}))
        command("a", send, 201)
        for route, code in [(send, 201)] + [(activate, 200)] * 8 + [(activate, 409)] * 2:
            command("b", route, code)
        args = record, [dict(first=first, last=first+1)]
        verify = audit["commands"]
        verify(events, *args, flutter=True)
        with self.assertRaises(ValueError):
            verify(events, *args)
        with self.assertRaises(ValueError):
            verify(events[:first+1] + events[first+3:], *args, flutter=True)
        for _, _, data in events[first+1:first+3]:
            data["deviceId"] = "b"
        with self.assertRaisesRegex(ValueError, "Unexpected sender"):
            verify(events, *args, flutter=True)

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
