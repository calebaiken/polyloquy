"""Verify the networkless integration run against a fresh read of its agency disk."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
kc = runpy.run_path(str(HERE / "audit-keycloak.py"))
db, require, digest = (kc[key] for key in ("db", "require", "digest"))


def markers(log, revision, package, volume, *, reboot=False, measured=False):
    require(not (reboot and measured) and measured == ("PQ-RESOURCES" in log)
            and measured == ("PQ-UNATTENDED" in log) and measured == ("PQ-EXIT-SIGNAL-" in log),
            "Wrong stack resource profile")
    if reboot:
        starts = list(re.finditer(r"^PQ-BEGIN ", log, re.MULTILINE))
        require(len(starts) == 2, "Expected a full reboot")
        first, second = log[:starts[1].start()], log[starts[1].start():]
        boot = (kc["boot_id"](first, restart=True), kc["boot_id"](second))
        require(boot[0] != boot[1], "Reused boot identifier")
        history = one_hash(first, "HISTORY")
        cold = one_hash(first, "COLD")
        require(cold != volume, "Expected a new refusal in the final database")
        guest_checks(first, "PQ-REQUEST-REBOOT")
        guest_checks(second, "PQ-END 0")
    else:
        boot = kc["boot_id"](log)
        guest_checks(log, "PQ-END 0")
    require(re.fullmatch("[0-9a-f]{40}", revision) and re.fullmatch("[0-9a-f]{64}", package)
            and re.fullmatch("[0-9a-f]{64}", volume), "Invalid input pin")
    package_row = "LIVE-PACKAGE " + revision + " " + package
    expected = [
        package_row, "STACK-EMPTY", "STACK-NGINX-VERIFIED",
        "LIVE-START pqoriginal", "LIVE-READY pqoriginal", "STACK-ENROLLED",
        "STACK-LISTEN polyloquy 4317", "STACK-LISTEN pqproxy 8443", "STACK-PROXY-CHECKED",
        "STACK-MFA-TWO", "STACK-PASSIVE", "STACK-WORK-COMPLETE", "STACK-LISTEN polyloquy 4317",
        "STACK-RETRIED", "STACK-IN-FLIGHT", "STACK-KILLED", "STACK-LISTEN polyloquy 4317",
        "STACK-INTERRUPTED", "STACK-STREAM", "STACK-REVOKED", "STACK-ISSUER-OFFLINE", "STACK-FAIL-CLOSED",
        "LIVE-START pqoriginal", "LIVE-READY pqoriginal", "STACK-RESULT", "STACK-SQL 0|1|2|2",
        "STACK-COLD " + (cold if reboot else volume),
    ]
    if not reboot:
        if measured:
            expected.insert(expected.index("STACK-WORK-COMPLETE"), "STACK-LISTEN pqproxy 8443")
        starts, receipt = lifecycle(log, expected, 5 if measured else 4)
    else:
        expected.insert(expected.index("STACK-RESULT"), "STACK-HISTORY " + history)
        starts, receipt = lifecycle(first, expected, 4)
        more, _ = lifecycle(second, [
            package_row, "STACK-REMOUNT " + cold, "STACK-NGINX-VERIFIED",
            "LIVE-START pqoriginal", "LIVE-READY pqoriginal", "STACK-LISTEN polyloquy 4317",
            "STACK-LISTEN pqproxy 8443", "STACK-ROTATED-AND-DENIED", "STACK-REOPENED " + history,
            "STACK-SQL 0|1|2|2", "STACK-COLD " + volume,
        ], 2)
        starts.extend(more)
    return boot, starts, receipt


def one_hash(log, name):
    values = re.findall(r"^PQ-STACK-" + name + r" ([0-9a-f]{64})$", log, re.MULTILINE)
    require(len(values) == 1, "Missing or duplicate " + name)
    return values[0]


def guest_checks(log, end):
    require(log.count("nginx.deb: OK") == 1 and log.index("PQ-BEGIN ") < log.index("PQ-LIVE-PACKAGE ")
            < log.index("nginx.deb: OK") < log.index("PQ-STACK-NGINX-VERIFIED")
            < log.index("PQ-STACK-COLD ") < log.index(end), "Missing guest checks")


def lifecycle(log, expected, services):
    rows = re.findall(r"^PQ-(?:STACK|LIVE)-[^\n]*", log, re.MULTILINE)
    pids, starts = [], []
    receipt = None
    for row, name in zip(rows, expected, strict=True):
        if name.startswith(("STACK-LISTEN", "LIVE-READY")):
            row, value = row.rsplit(" ", 1)
            require(re.fullmatch(r"[1-9]\d*", value), "Invalid service measurement")
            (pids if name.startswith("STACK") else starts).append(int(value))
        elif name == "STACK-RESULT":
            row, raw = row.split(" ", 1)
            receipt = json.loads(raw)
        require(row == "PQ-" + name, "Unexpected service lifecycle")
    require(len(set(pids)) == services, "Expected distinct service processes within a boot")
    return starts, receipt


def check_work(history, record):
    # Reuse the original single-task verifier while accounting for every row
    # of the second attempt separately. Do not silently filter extra runs.
    first = dict(history)
    for table in ("runs", "jobs", "usage", "agent_tasks"):
        require(len(history[table]) == 2, "Unexpected number of " + table)
        first[table] = history[table][:1]
    sent, result, pending = history["communications"]
    first["communications"] = [sent, result]
    task, response = db["check_work"](first)
    interrupted = record["interrupted"]
    run, job, usage, second = (history[k][1] for k in ("runs", "jobs", "usage", "agent_tasks"))
    require(run["id"] == interrupted["run"] != task["runId"]
            and second["id"] == interrupted["task"] != task["id"]
            and pending["id"] == interrupted["sent"] == second["communicationId"] != sent["id"]
            and pending["kind"] == "work_request" and not second.get("responseCommunicationId")
            and job["id"] == interrupted["job"] == usage["jobId"]
            and all(row["runId"] == run["id"] for row in (second, job, usage))
            and all(row["roomId"] == record["room"] and row["threadId"] == record["thread"]
                    for row in (pending, second, run)), "Wrong interrupted task lineage")
    require(len(history["deliveries"]) == 3 and not history["approvals"], "Unexpected delivery or approval")
    delivery, = (d for d in history["deliveries"] if d["id"] == second["deliveryId"])
    require(delivery["taskId"] == second["id"] and delivery["communicationId"] == pending["id"]
            and delivery["agentId"] == second["agentId"] == task["agentId"]
            and delivery["readBy"] == "activation", "Wrong interrupted delivery")
    partial, = (m for m in history["messages"] if m.get("runId") == run["id"] and m["origin"] == "agent")
    require(partial["id"] == interrupted["message"] == job["messageId"] and partial["content"]
            and partial["jobId"] == job["id"] and second["resultMessageIds"] == [partial["id"]]
            and partial["status"] == run["state"] == second["state"] == job["state"] == "interrupted",
            "Missing partial reply or false completion")
    require(run["invocations"] == job["attempts"] == job["accountedAttempt"] == 1
            and usage["modelId"] == "mock-alpha" and usage["estimated"] is True
            and run["reservedUsd"] == job["reservedUsd"] == 0
            and run["spentUsd"] == usage["costUsd"] > 0, "Incorrect interrupted accounting")
    return task, response, partial, usage


def check_interruption(events, actions, partial, usage):
    # The saved bytes must match the final positive stream update, and the
    # estimate must match the reservation that was outstanding at that point.
    updates = [(i, m) for i, m in events("message.updated") if m["id"] == partial["id"]]
    streams = [(i, m) for i, m in updates if m["status"] == "streaming" and m["content"]]
    require(streams and streams[-1][1]["content"] == partial["content"] and updates[-1][1] == partial
            and all(m["status"] == "streaming" for _, m in updates[:-1]), "Broken stream recovery")
    reservations = [(i, r) for i, r in events("run.updated") if r["id"] == usage["runId"] and r["reservedUsd"] > 0]
    charges = [(i, u) for i, u in events("usage.recorded") if u["runId"] == usage["runId"]]
    require(len(charges) == 1 and charges[0][1]["id"] == usage["id"] and reservations
            and reservations[-1][1]["reservedUsd"] == charges[0][1]["costUsd"] == usage["costUsd"]
            and actions[8][0] < reservations[-1][0] < streams[-1][0]
            and actions[9][0] < streams[-1][0] < charges[0][0]
            < updates[-1][0] < actions[10][0], "Interrupted accounting or retry out of order")


def unattended_interval(log):
    (row,) = re.findall(r"^PQ-UNATTENDED.*$", log, re.M)
    values = re.fullmatch(r"PQ-UNATTENDED (\d+) (\d+) (\d+)", row)
    require(values and log.index("PQ-STACK-PASSIVE") < log.index(row)
            < log.rindex("PQ-STACK-LISTEN pqproxy ") < log.index("PQ-STACK-WORK-COMPLETE")
            and log.count("PQ-EXIT-SIGNAL-") == 1 and log.index("PQ-STACK-IN-FLIGHT") <
            log.index("\nPQ-EXIT-SIGNAL-9\n") < log.index("PQ-STACK-KILLED"), "Wrong outage or exit evidence")
    return tuple(map(int, values.groups()))


def check_unattended(events, actions, task, result, usage, interval, conn):
    first, last, elapsed = interval
    state = [(i, t) for i, t in events("task.updated") if t["id"] == task["id"]]
    initial = [(i, t) for i, t in state if i <= first]
    (charge, stored), = [(i, u) for i, u in events("usage.recorded") if u["runId"] == task["runId"]]
    (reply, response), = [(i, r) for i, r in events("communication.created") if r["id"] == result["id"]]
    # Usage events carry the room in the envelope. The persisted row includes it in data.
    envelope = conn.execute("SELECT room_id,run_id FROM events WHERE id=?", (charge,)).fetchone()
    between = conn.execute("SELECT count(*) FROM events WHERE id>? AND id<=? AND type LIKE 'security.%'",
                           (first, last)).fetchone()
    require(envelope == (task["roomId"], task["runId"]) and "roomId" not in stored
            and dict(stored, roomId=task["roomId"]) == usage and response == result, "Wrong offline result or usage")
    require(0 < elapsed < 30000 and initial and initial[-1][1]["state"] == "running"
            and initial[-1][1]["runId"] == task["runId"] and state[-1] == (last, task)
            and actions[5][0] <= first < charge < reply < last < actions[6][0]
            and between == (0,), "Task did not finish during HTTPS outage")


def verify_database(path, record, *, fixture="guest", interval=None):
    identity, grants, history, resets = db["inspect_database"](path)
    task, response, partial, usage = check_work(history, record)
    active, revoked = record["active"], record["revoked"]
    require(identity["id"] == record["agency"] and identity["epoch"] == record["epoch"] and resets == 0
            and len(grants) == 2 and set(grants) == {active, revoked}, "Wrong agency or device pair")
    require(grants[active]["state"] == "active" and grants[revoked]["state"] == "revoked"
            and grants[revoked]["idpCleanup"] == "pending"
            and len({grant["clientId"] for grant in grants.values()}) == 2
            and len({grant["idpClientId"] for grant in grants.values()}) == 2
            and all(g["epoch"] == identity["epoch"] for g in grants.values()), "Incorrect device state")
    require(task["id"] == record["task"] and task["runId"] == record["run"]
            and task["communicationId"] == record["sent"] and response["id"] == record["result"]
            and task["roomId"] == record["room"] and task["threadId"] == record["thread"],
            "Wrong API history")
    with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=ro&immutable=1", uri=True)) as conn:
        conn.execute("PRAGMA trusted_schema=OFF")
        ids = [item[0] for item in conn.execute("SELECT id FROM events WHERE room_id=? ORDER BY id", (record["room"],))]
        require(len(ids) > 1 and (ids[0], ids[-1], len(ids) - 1) ==
                (record["cursor"], record["last"], record["delivered"]), "Wrong replay interval")

        def events(kind):
            return [(event_id, json.loads(data)) for event_id, data in conn.execute(
                "SELECT id, data FROM events WHERE type=? ORDER BY id", (kind,))]

        (revocation_id, change), = events("security.device_revoked")
        require(change["deviceId"] == revoked and change["actorDeviceId"] == active, "Wrong revocation actor")
        actions = events("security.command_result")
        commands = [(e["deviceId"], e["route"], e["statusCode"]) for _, e in actions]
        send = (revoked, "/api/rooms/:roomId/communications", 201)
        activate = (active, "/api/rooms/:roomId/deliveries/:id/activate", 200)
        model = (active, "/api/models/:id", 200)
        setup = [send, model, activate, send, activate] if interval else [send, activate, send, activate, model]
        require(commands == [
            (revoked, "/api/rooms", 201), (revoked, "/api/rooms/:id/threads", 201),
            (revoked, "/api/rooms/:id/agents", 201), *setup, send, activate, send, activate,
            (active, "/api/devices/:id/revoke", 200)
        ] and actions[-2][0] < revocation_id < actions[-1][0], "Unexpected command sequence or revocation")
        if interval:
            check_unattended(events, actions, task, response, history["usage"][0], interval, conn)
        check_interruption(events, actions, partial, usage)
        # The Windows proxy makes an extra anonymous startup probe. Both real
        # issuers require a rotated grant and recovery after an outage.
        probes, after = {"guest": (1, 4), "reboot": (1, 5), "keycloak": (2, 4), "synthetic": (2, 2)}[fixture]
        refused = events("security.auth_denied")
        require(len(refused) == probes + after and refused[probes - 1][0] < actions[0][0]
                and refused[probes][0] > actions[-1][0]
                and len({e["requestId"] for _, e in refused}) == probes + after
                and all((e["method"], e["route"]) == ("GET", "/api/session") for _, e in refused),
                "Missing or misplaced authentication refusals")
    return len(ids) - 1


def check_retries(source, record, node):
    """Exercise the compiled domain code after the independent database checks."""
    require(node.is_absolute() and node.is_file(), "Supply the absolute Node executable")
    original = digest(source)

    def retry(mutation=None):
        with TemporaryDirectory() as folder:
            clone = Path(folder) / "forum.sqlite"
            shutil.copyfile(source, clone)
            if mutation:
                with closing(sqlite3.connect(clone)) as db_copy:
                    db_copy.execute("PRAGMA trusted_schema=OFF")
                    statement, key = mutation
                    require(db_copy.execute(statement, (record["interrupted"][key],)).rowcount == 1,
                            "Retry control missed its target")
                    db_copy.commit()
            before = digest(clone)
            checked = subprocess.run([str(node), "--max-old-space-size=96", "--v8-pool-size=1",
                                      str(HERE / "check-stack-retries.mjs"), folder],
                                     input=json.dumps(record), text=True, capture_output=True, timeout=20)
            require(digest(clone) == before and digest(source) == original, "Retry check changed its input")
            if mutation:
                require(checked.returncode == 3, "Expected a retry fingerprint conflict")
                return
            require(checked.returncode == 0, "Stopped inbox retries failed")
            return json.loads(checked.stdout)

    outcome = retry()
    require(outcome == {"sameResults": 6, "conflicts": 6, "providerAttempts": 0, "changedRows": 0},
            "Unexpected retry result")
    # Change only the persisted fingerprint. Counts and public IDs still agree.
    controls = (
        ("UPDATE requests SET data=json_set(data,'$.fingerprint','wrong') "
         "WHERE json_extract(data,'$.communicationId')=?", "sent"),
        ("UPDATE agent_tasks SET data=json_set(data,'$.activationFingerprint','wrong') WHERE id=?", "task"),
        ("UPDATE requests SET data=json_set(data,'$.fingerprint','wrong') "
         "WHERE json_extract(data,'$.runId')=?", "run"),
    )
    for change in controls:
        retry(change)
    return {**outcome, "fingerprintControls": len(controls)}


def verify(args):
    require(args.disk.stat().st_size == 64 * 1024 ** 2 and not args.disk.is_symlink(), "Wrong disk")
    volume = digest(args.disk)
    log = kc["text"](args.serial)
    boot, starts, record = markers(log, args.revision, args.package_sha256, volume,
                                   reboot=args.reboot, measured=args.measure_resources)
    boots = boot if args.reboot else (boot,)
    require(kc["check_stage"](args.stage) not in boots, "Repeated boot")
    with TemporaryDirectory() as folder:
        # Only this stopped volume is read. Include WAL, lock and journal files.
        subprocess.run([str(args.seven_zip.resolve(strict=True)), "e", "-text", "-o" + folder,
                        str(args.disk.resolve()), "forum.sqlite*",
                        *(["resources.jsonl"] if args.measure_resources else [])], stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, check=True)
        path = Path(folder) / "forum.sqlite"
        interval, proof = None, {}
        if args.measure_resources:
            interval = unattended_interval(log)
            audit = runpy.run_path(str(HERE / "audit-resources.py"))
            proof["resources"] = audit["verify"](path.parent / "resources.jsonl", log, boot,
                                                   recovery=False, interval_ms=interval[2])
            proof["unattended"] = dict(firstEvent=interval[0], lastEvent=interval[1],
                                       elapsedMs=interval[2], completed=1, charges=1, autoRestarts=1, signal=9)
        replayed = verify_database(path, record, fixture="reboot" if args.reboot else "guest", interval=interval)
        retries = check_retries(path, record, args.retry_node) if args.retry_node else None
    require(digest(args.disk) == volume, "Volume changed during readback")
    return dict(revision=args.revision, packageSha256=args.package_sha256, volumeSha256=volume,
                startupSeconds=starts, installations=2, invocations=2, completed=1, interrupted=1, replayedEvents=replayed,
                localRevocations=1, providerCleanup="pending", coldRetries=retries,
                guestBoots=len(boots), authenticatedReopen=args.reboot, **proof)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("stage", "serial", "disk", "seven_zip"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--reboot", action="store_true", help="Require authenticated continuity over two boots")
    parser.add_argument("--measure-resources", action="store_true")
    parser.add_argument("--package-sha256", required=True)
    parser.add_argument("--retry-node", type=Path, help="Also retry on a fresh copy with the compiled server")
    print(json.dumps(verify(parser.parse_args()), indent=2))
