"""Independently check bounded batches against SQLite, replay cursors and service lifetimes."""
import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
stack = runpy.run_path(str(HERE / "audit-stack.py"))
kc, db, require, digest = (stack[k] for k in ("kc", "db", "require", "digest"))
resources = runpy.run_path(str(HERE / "audit-resources.py"))


def fingerprint(items):
    return sha256(json.dumps(items, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def verify_projection(history, results, events, room, prior, interval, count, flutter=False):
    head = interval["last"]
    # Both clients must reproduce the ordered subset, including discontinuous room IDs.
    page = [[i, kind] for i, kind, _, scope, _ in events if scope == room and prior < i <= head]
    require(len(page) > 23 and page[-1][0] == head, "Incomplete replay range")
    projection = [
        [[r["id"], r["state"], r["invocations"], round(r["spentUsd"] * 1e6)] for r in history["runs"][:count]],
        [[m["id"], m["content"]] for m in history["messages"][:count * 2]],
        [[u["id"], u["runId"], u["jobId"], u["inputTokens"], u["outputTokens"]] for u in history["usage"][:count]],
        [[c["id"], c["taskId"], c["sourceMessageId"], c["body"]] for c in results[:count]],
    ]
    # AgencyApi.events exposes monotonic room event IDs to Flutter after checking
    # the event type and scope. The JSON reader also exports the type.
    replay = [i for i, _ in page] if flutter else page
    expected = dict(prior=prior, head=head, events=len(page), replay=fingerprint(replay), projection=fingerprint(projection))
    require(interval["reads"] == [expected, expected], "Client history or replay differs from SQLite")
    return len(page)


def commands(events, record, rounds, flutter=False):
    actions = []
    pending = {}
    for i, kind, data, *_ in events:
        require(kind != "security.auth_throttled", "Unexpected admission throttle")
        if kind == "security.command_attempt":
            require(data["requestId"] not in pending, "Overlapping request IDs")
            pending[data["requestId"]] = data
        if kind == "security.command_result":
            attempt = pending.pop(data["requestId"], None)
            require(attempt == {k: v for k, v in data.items() if k != "statusCode"}, "Unpaired command")
            actions.append((i, data))
    per_round = 22 if flutter else 21
    require(not pending and len(actions) == 11 + per_round * len(rounds), "Missing or extra command")
    a, b = record["a"], record["b"]
    expected = [(a, "/api/rooms", 201), (a, "/api/rooms/:id/threads", 201), (a, "/api/models/:id", 200)]
    expected.extend([(a, "/api/rooms/:id/agents", 201)] * 8)
    send = "/api/rooms/:roomId/communications"
    activate = "/api/rooms/:roomId/deliveries/:id/activate"
    require(actions[len(expected)-1][0] == record["cursor"], "Wrong initial cursor")
    for turn, interval in enumerate(rounds):
        sender, peer = (a, b) if turn % 2 == 0 else (b, a)
        expected.extend([(sender, send, 201)] * 2 + [(sender, activate, 200)] * 8)
        first, last = interval["first"], interval["last"]
        require(actions[len(expected)-1][0] <= first < last < actions[len(expected)][0]
                and not any(first < i <= last and kind.startswith("security.") for i, kind, *_ in events),
                "Commands crossed the disconnect boundary")
        if flutter:
            expected.append((sender, send, 201))  # Explicit retry from the restored encrypted inbox
        expected.extend([(peer, send, 201)] + [(peer, activate, 200)] * 8 + [(peer, activate, 409)] * 2)
    require([(d["deviceId"], d["route"], d["statusCode"]) for _, d in actions] == expected,
            "Unexpected sender, activation, retry or refusal")


def batch(history, results, events, agents, tasks, sent, overflow, interval):
    first, last = interval["first"], interval["last"]
    require(sent["id"] == sent["rootId"] == overflow["rootId"] == overflow["parentId"]
            and set(sent["recipientAgentIds"]) == agents == {t["agentId"] for t in tasks}
            and len(tasks) == 8 and all(t["communicationId"] == sent["id"] for t in tasks),
            "Incorrect batch recipients or lineage")
    ninth, = [d for d in history["deliveries"] if d["communicationId"] == overflow["id"]]
    require(ninth["status"] == "delivered" and not ninth.get("taskId") and ninth["agentId"] in agents,
            "Lineage overflow dispatched")
    for t in tasks:
        run_id = t["runId"]
        part = {k: [row for row in history[k] if row["runId"] == run_id]
                for k in ("jobs", "usage", "artifacts")}
        run, = [r for r in history["runs"] if r["id"] == run_id]
        result, = [c for c in results if c["taskId"] == t["id"]]
        part.update(runs=[run], communications=[sent, result], agent_tasks=[t],
                    deliveries=history["deliveries"], messages=history["messages"])
        db["check_work"](part)
        job, usage = part["jobs"][0], part["usage"][0]
        message, = [m for m in history["messages"] if m["id"] == result["sourceMessageId"]]
        require(message["status"] == "complete" and message["runId"] == run_id and message["jobId"] == job["id"]
                and message["agentId"] == t["agentId"] and message["content"] == result["body"]
                and run["participants"][0]["agentId"] == t["agentId"] and result["rootId"] == sent["id"],
                "Wrong completed message")
        caps = run["limits"]
        require(caps["maxInvocations"] == caps["maxConcurrent"] == caps["rounds"] == 1
                and caps["maxDepth"] == caps["maxRetries"] == 0 and caps["budgetUsd"] == 0.1,
                "Inbox limits expanded")
        require(job["state"] == "completed" and job["accountedAttempt"] == 1
                and job["reservedUsd"] == run["reservedUsd"] == 0 and usage["estimated"] is False
                and 0 < usage["costUsd"] == run["spentUsd"] == (usage["inputTokens"] + usage["outputTokens"]) / 1e6
                <= caps["budgetUsd"], "Incorrect usage or budget")
        charges = [(i, dict(data, roomId=room)) for i, kind, data, room, rid in events
                   if kind == "usage.recorded" and rid == run_id]
        replies = [i for i, kind, data, *_ in events if kind == "communication.created" and data == result]
        done = [i for i, kind, data, *_ in events if kind == "task.updated" and data == t]
        require(len(charges) == len(replies) == len(done) == 1 and charges[0][1] == usage
                and first < charges[0][0] < replies[0] < done[0] <= last, "Result outside drain or repeated charge")


def scheduler(events, rounds):
    jobs = {}
    pending = {r["first"] for r in rounds}
    for i, kind, row, *_ in events:
        if kind == "job.updated":
            old = jobs.get(row["id"])
            state = row["state"]
            require(state in {None: ("queued",), "queued": ("queued", "running"),
                               "running": ("running", "completed"), "completed": ("completed",)}[old]
                    and row["attempts"] == int(state != "queued"), "Retry or invalid job transition")
            jobs[row["id"]] = state
            require(list(jobs.values()).count("running") <= 4, "Concurrent job limit exceeded")
        if i in pending:
            states = list(jobs.values())
            require(states.count("running") == states.count("queued") == 4, "Wrong queue at disconnect")
            pending.remove(i)
    require(not pending and len(jobs) == 32 and set(jobs.values()) == {"completed"}, "Queue not drained")


def check(history, events, record, rounds, flutter=False):
    require(len(rounds) == 4 and len(history["rooms"]) == len(history["threads"]) == 1
            and history["rooms"][0]["id"] == record["room"] and history["threads"][0]["id"] == record["thread"]
            and not history["approvals"], "Wrong scope")
    agents = {a["id"] for a in history["agents"] if a["modelId"] == "mock-alpha"}
    require(len(agents) == len(history["agents"]) == 8, "Agent identities changed")
    for k in ("runs", "jobs", "agent_tasks", "usage", "artifacts"):
        require(len(history[k]) == len({r["id"] for r in history[k]}) == 32, "Wrong count for " + k)
    require(len({t["runId"] for t in history["agent_tasks"]}) == 32 and len(history["messages"]) == 64
            and len(history["deliveries"]) == 68 and len(history["communications"]) == 40,
            "Unexpected side effect")
    require(sum(kind == "usage.recorded" for _, kind, *_ in events) == 32 and
            sum(kind == "communication.created" for _, kind, *_ in events) == 40 and
            {d["id"] for _, kind, d, *_ in events if kind == "job.updated"} == {j["id"] for j in history["jobs"]},
            "Unaccounted events")
    commands(events, record, rounds, flutter)
    scheduler(events, rounds)
    requests = [r for r in history["communications"] if r["kind"] == "work_request"]
    results = [r for r in history["communications"] if r["kind"] == "result"]
    require(len(requests) == 8 and len(results) == 32, "Wrong communication kinds")
    prior = record["cursor"]
    delivered = []
    for k, interval in enumerate(rounds):
        batch(history, results, events, agents, history["agent_tasks"][8*k:8*k+8],
              requests[2*k], requests[2*k+1], interval)
        delivered.append(verify_projection(history, results, events, record["room"], prior, interval, 8*k+8, flutter))
        prior = interval["last"]
    return dict(batches=4, agents=8, maxActive=4, completed=32, charges=32, retries=40 if flutter else 36, conflicts=8,
                replayPerClient=delivered, mockCostMicros=sum(round(u["costUsd"] * 1e6) for u in history["usage"]))


def inspect(path, record, rounds, *, flutter=False):
    agency, grants, history, resets = db["inspect_database"](path)
    require(not resets and agency["id"] == record["agency"] and agency["epoch"] == record["epoch"]
            and len(grants) == 2 and set(grants) == {record["a"], record["b"]}
            and all(d["state"] == "active" and d["epoch"] == agency["epoch"] for d in grants.values()),
            "Wrong installations or restored agency")
    with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro&immutable=1", uri=True)) as conn:
        conn.execute("PRAGMA trusted_schema=OFF")
        events = [(i, kind, json.loads(payload), room, run) for i, kind, payload, room, run in conn.execute(
            "SELECT id,type,data,room_id,run_id FROM events ORDER BY id")]
    result = check(history, events, record, rounds, flutter)
    # Each negative control changes one field in the decoded copy. No input files are modified.
    controls = [
        (rounds[2]["reads"][1], "replay", "0" * 64),
        (rounds[3]["reads"][0], "projection", "0" * 64),
        (rounds[1], "first", rounds[1]["last"] - 1),
        (history["runs"][2]["limits"], "maxRetries", 1),
        (history["usage"][3], "costUsd", 0),
        (history["agent_tasks"][4], "agentId", "unrelated"),
        (history["jobs"][5], "attempts", 2),
        (next(d for _, k, d, *_ in events if k == "security.command_attempt"), "deviceId", "unrelated"),
        (next(d for _, k, d, *_ in events if k == "job.updated" and d["state"] == "running"), "attempts", 2),
        (next(d for d in history["deliveries"] if d.get("agentId") and not d.get("taskId")), "status", "read"),
        (next(d for _, k, d, *_ in events if k == "security.command_result" and d["statusCode"] == 409),
         "statusCode", 200),
    ]
    for target, field, value in controls:
        original = target[field]
        require(original != value, "Ineffective control")
        target[field] = value
        try:
            check(history, events, record, rounds, flutter)
        except ValueError:
            pass
        else:
            raise ValueError(f"Accepted modified {field}")
        finally:
            target[field] = original
    return dict(**result, controlsRejected=len(controls))


def read_intervals(log):
    rows = iter(re.findall(r"^PQ-(?:QUEUE-[^\n]+|STACK-LISTEN [^\n]+|STACK-RESULT [^\n]+)$", log, re.M))

    def take(pattern):
        match = re.fullmatch("PQ-" + pattern, next(rows, ""))
        require(match, "Unexpected queue lifecycle")
        return match.groups()

    agency = r"STACK-LISTEN polyloquy 4317 \d+"
    proxy = r"STACK-LISTEN pqproxy 8443 \d+"
    take(agency)
    take(proxy)
    take("STACK-RESULT .+")
    rounds = []
    for turn in range(1, 5):
        sender, peer = "ab" if turn % 2 else "ba"
        take(f"QUEUE-CLIENT submit {sender} {turn}")
        first, last, elapsed, offline = map(int, take(rf"QUEUE-DRAIN {turn} (\d+) (\d+) (\d+) (\d+)"))
        require(0 < first < last and 0 < elapsed < 30000 and offline >= elapsed + 10000, "Invalid drain")
        take(proxy)
        if turn == 2:
            take(agency)
        reads = [json.loads(take(f"QUEUE-READ {turn} {client} (.+)")[0]) for client in "ab"]
        take(f"QUEUE-CLIENT retry {peer} {turn}")
        take(f"QUEUE-PASS {turn}")
        rounds.append(dict(first=first, last=last, elapsedMs=elapsed, offlineMs=offline, reads=reads))
    require(not next(rows, None), "Extra queue records")
    return rounds


def verify(stage, serial, disk, seven_zip, revision, package):
    require(not disk.is_symlink() and disk.stat().st_size == 64 * 1024 ** 2 and
            re.fullmatch("[0-9a-f]{40}", revision) and re.fullmatch("[0-9a-f]{64}", package), "Invalid pins")
    volume = digest(disk)
    log = kc["text"](serial)
    boot = kc["boot_id"](log)
    require(boot != kc["check_stage"](stage), "Repeated boot")
    stack["guest_checks"](log, "PQ-END 0")
    starts, record = stack["lifecycle"](log, [
        f"LIVE-PACKAGE {revision} {package}", "STACK-EMPTY", "STACK-NGINX-VERIFIED",
        "LIVE-START pqoriginal", "LIVE-READY pqoriginal", "STACK-ENROLLED",
        "STACK-LISTEN polyloquy 4317", "STACK-LISTEN pqproxy 8443", "STACK-PROXY-CHECKED",
        "STACK-MFA-TWO", "STACK-RESULT", "STACK-LISTEN pqproxy 8443", "STACK-LISTEN pqproxy 8443",
        "STACK-LISTEN polyloquy 4317", "STACK-LISTEN pqproxy 8443", "STACK-LISTEN pqproxy 8443",
        "STACK-SQL 0|1|2|2", "STACK-COLD " + volume], 7)
    rounds = read_intervals(log)
    with TemporaryDirectory() as folder:
        subprocess.run([str(seven_zip.resolve(strict=True)), "e", "-text", "-o" + folder,
                        str(disk.resolve()), "forum.sqlite*", "resources.jsonl"],
                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       timeout=60, check=True)
        profile = resources["verify"](Path(folder) / "resources.jsonl", log, boot, recovery=False,
                                      drains=[r["offlineMs"] for r in rounds])
        proof = inspect(Path(folder) / "forum.sqlite", record, rounds)
    require(digest(disk) == volume, "Volume changed during audit")
    return dict(revision=revision, packageSha256=package, volumeSha256=volume, startupSeconds=starts,
                resources=profile, drains=[{k: v for k, v in r.items() if k != "reads"} for r in rounds], **proof)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("--windows", "--flutter"):
        print(json.dumps(inspect(Path(sys.argv[2]), flutter=sys.argv[1] == "--flutter", **json.load(sys.stdin))))
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        for name in ("stage", "serial", "disk", "seven_zip"):
            parser.add_argument(name, type=Path)
        parser.add_argument("--revision", required=True)
        parser.add_argument("--package-sha256", dest="package", required=True)
        print(json.dumps(verify(**vars(parser.parse_args())), indent=2))
