"""Verify the isolated, interrupted-inbox capture independently of the JS driver."""
from contextlib import closing
from hashlib import sha256
import argparse
import json
from pathlib import Path
import re
import runpy
import sqlite3
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent


def require(value, reason):
    if not value:
        raise ValueError(reason)


UNCHANGED = ("rooms", "threads", "agents", "models", "requests", "snapshots", "approvals",
             "artifacts", "communications", "deliveries")
CHANGED = ("runs", "jobs", "agent_tasks", "usage", "messages", "security_devices")


def inspect_history(source, restored, record, archived=None):
    def rows(db, table):
        return [json.loads(r[0]) for r in db.execute(f"SELECT data FROM {table} ORDER BY rowid")]

    def events(db):
        return [(i, kind, json.loads(data), room, run) for i, kind, data, room, run in db.execute(
            "SELECT id,type,data,room_id,run_id FROM events ORDER BY id")]

    before, after = {}, {}
    for table in UNCHANGED + CHANGED:
        before[table], after[table] = rows(source, table), rows(restored, table)
        if archived is not None:
            require(before[table] == rows(archived, table), "Source missing from archive: " + table)
        if table in UNCHANGED:
            require(before[table] == after[table], "Unexpected restore change: " + table)
    old, new = events(source), events(restored)
    if archived is not None:
        require(old == events(archived), "Archived events changed")
    require(new[:len(old)] == old, "Lost or rewritten events")
    require(len(before["rooms"]) == len(before["threads"]) == len(before["agents"]) ==
            len(before["artifacts"]) == len(before["approvals"]) == 1 and
            before["approvals"][0]["state"] == "executed" and len(before["requests"]) == 3,
            "Unexpected approval or request history")

    def only(items):
        item, = items
        return item

    for table in ("runs", "jobs", "messages"):
        require(before[table][:-1] == after[table][:-1], "Original work changed")
    require(len(before["runs"]) == len(before["jobs"]) == 2 and
            before["runs"][0]["state"] == before["jobs"][0]["state"] == "completed" and
            before["runs"][0]["id"] == before["approvals"][0]["runId"] == before["artifacts"][0]["runId"],
            "Completed work mismatch")
    run, job, message = (before[t][-1] for t in ("runs", "jobs", "messages"))
    stopped, attempt, partial = (after[t][-1] for t in ("runs", "jobs", "messages"))
    task, result = (only(d["agent_tasks"]) for d in (before, after))
    delivery, sent = (only(before[t]) for t in ("deliveries", "communications"))
    require(delivery["taskId"] == task["id"] == result["id"] and
            task["communicationId"] == result["communicationId"] == delivery["communicationId"] == sent["id"] and
            delivery["id"] == task["deliveryId"] == result["deliveryId"] and
            delivery["agentId"] == task["agentId"] == result["agentId"] and
            task["activationFingerprint"] == result["activationFingerprint"] and
            len(result["resultMessageIds"]) == 1 and not result.get("responseCommunicationId"), "Task lineage")
    require(task["state"] == job["state"] == run["state"] == "running" and
            run["id"] == stopped["id"] == job["runId"] == attempt["runId"] == task["runId"] ==
            result["runId"] == message["runId"] and job["id"] == attempt["id"] and
            run["reservedUsd"] == job["reservedUsd"] > 0, "Not an in-flight capture")
    require(message["content"] and message["status"] == "streaming" and
            message["id"] == job["messageId"] == attempt["messageId"] == result["resultMessageIds"][0] and
            partial == dict(message, status="interrupted") and
            stopped["state"] == attempt["state"] == result["state"] == "interrupted", "Incorrect partial recovery")
    require(len(before["usage"]) == 2 and before["usage"] == after["usage"][:-1] and
            all(u["runId"] == before["runs"][0]["id"] for u in before["usage"]), "Original usage changed")
    charge = after["usage"][-1]
    require(charge["estimated"] is True and charge["jobId"] == job["id"] and charge["runId"] == run["id"] and
            charge["costUsd"] == run["reservedUsd"] == stopped["spentUsd"] and
            stopped["reservedUsd"] == attempt["reservedUsd"] == 0 and
            run["invocations"] == stopped["invocations"] == job["attempts"] ==
            attempt["attempts"] == attempt["accountedAttempt"] == 1, "Lost or duplicated recovery charge")

    active, revoked = before["security_devices"]
    current = {d["id"]: d for d in after["security_devices"]}
    service = "cutover" in record
    expected_revoked = dict(revoked, idpCleanup="complete") if service else revoked
    replacement = current[only(current.keys() - {active["id"], revoked["id"]})]
    require(active["state"] == replacement["state"] == "active" and
            revoked["state"] == current[active["id"]]["state"] == "revoked" and
            current[revoked["id"]] == expected_revoked and len(after["security_devices"]) == 3 and
            current[active["id"]]["epoch"] == active["epoch"] == revoked["epoch"] != replacement["epoch"] and
            all(current[g["id"]][k] == g[k] for g in (active, revoked) for k in ("clientId", "idpClientId")) and
            all(len({d[k] for d in current.values()}) == 3 for k in ("clientId", "idpClientId")),
            "Incorrect installation retirement")
    change = only(e for e in old if e[1] == "security.device_revoked")
    require(change[2]["deviceId"] == revoked["id"] and change[2]["actorDeviceId"] == active["id"] and
            sum(e[1] == "security.auth_denied" for e in old) == 1, "Wrong original device")
    tail = new[len(old):]
    reset = only(e for e in new if e[1] == "security.epoch_reset")
    enrollment = only(e for e in tail if e[1] == "security.device_enrolled")
    denials = [e for e in tail if e[1] == "security.auth_denied"]
    rotation = "credentialRotation" in record
    if rotation:
        require(service and record["credentialRotation"] == dict(staleProvider=401, staleReads=2, staleWrites=1,
                                                                  sameAccess=200), "Invalid rotation receipt")
        require([(e[2]["method"], e[2]["route"]) for e in denials[2:5]] ==
                [("GET", "/api/session"), ("GET", "/api/state"), ("POST", "/api/rooms")] and
                len({e[2]["requestId"] for e in denials[2:5]}) == 3, "Missing stale service denial")
    require(reset[2]["epoch"] == replacement["epoch"] and len(denials) == (7 if rotation else 4 if service else 2) and
            len({e[2]["requestId"] for e in denials[:2]}) == 2 and
            all(reset[0] < e[0] < enrollment[0] for e in denials[:2]) and
            all(e[2]["route"] == "/api/session" and e[2]["method"] == "GET" for e in denials[:2] + denials[-2:]),
            "Missing old device refusal")
    if service:
        require(record["cutover"] == dict(retired=2, rotated=True, historyPreserved=True, deniedAfterRestart=2)
                and len({e[2]["requestId"] for e in denials[-2:]}) == 2
                and denials[2][0] > max(e[0] for e in tail if e[1] == "security.command_result"),
                "Invalid post-restart refusal")
        verify_retirement(source, restored, current, active, revoked, tail, denials[1][0], enrollment[0])
    recorded = only(e for e in tail if e[1] == "usage.recorded")
    require(recorded[4] == run["id"] and dict(recorded[2], roomId=recorded[3]) == charge and
            only(e for e in tail if e[1] == "message.updated")[2] == partial and
            [e[2] for e in old if e[1] == "message.updated" and e[2]["id"] == message["id"]][-1] == message,
            "Recovery events differ from stored output")
    commands = [e[2] for e in tail if e[1] == "security.command_result"]
    require([e["statusCode"] for e in commands] == [201, 409, 201, 200, 409, 409] and
            all(e["deviceId"] == replacement["id"] for e in commands) and
            not any(e[1] == "security.approval_decided" for e in tail), "Invalid retry or approval replay")
    proof = record["checks"][-1]["details"]["work"]
    require(proof == dict(interrupted=1, partialBytes=len(partial["content"].encode()), charges=1, estimated=True,
                          remainingReservation=0, exactRetries=2, conflicts=2, extraInvocations=0), "Work receipt")
    return dict(unchangedTables=len(UNCHANGED), oldGrantsDenied=len(denials[:2]), newInstallations=1,
                **(record["cutover"] if service else {}),
                **({"credentialRotation": record["credentialRotation"]} if rotation else {}),
                completed=1, interrupted=1, **{k: proof[k] for k in ("partialBytes", "charges", "extraInvocations")})


def verify_retirement(source, restored, devices, active, revoked, tail, start, end):
    def queue(connection):
        return {key: json.loads(data) for key, data in connection.execute(
            "SELECT device_id,data FROM security_cleanup")}

    previous, jobs = queue(source), queue(restored)
    require(set(previous) == {revoked["id"]} and previous[revoked["id"]]["state"] == "pending" and
            set(jobs) == {active["id"], revoked["id"]}, "Incorrect cleanup targets")
    identity = json.loads(restored.execute(
        "SELECT data FROM settings WHERE id='agency-security-v1'").fetchone()[0])["identity"]
    carried = previous[revoked["id"]]
    require(carried["phase"] == "verify_binding" and all(
        carried[k] == jobs[revoked["id"]][k] for k in (
            "createdAt", "deviceEpoch", "deviceId", "issuer", "agencyId", "ownerSubject", "idpClientId", "clientId")),
        "Lost original pending cleanup")
    transitions = [e for e in tail if e[1] in ("security.idp_cleanup_progress", "security.idp_cleanup_completed")]
    require(len(transitions) == 8, "Unexpected cleanup event count")
    for old in (active, revoked):
        key = old["id"]
        job = jobs[key]
        require(devices[key]["idpCleanup"] == job["phase"] == job["state"] == "complete" and
                job["deviceId"] == key and job["deviceEpoch"] == old["epoch"] and
                job["issuer"] == identity["issuer"] and job["agencyId"] == identity["id"] and
                job["ownerSubject"] == identity["subject"] and job.get("bindingVerifiedAt") and
                job.get("completedAt") and not job.get("lastError") and
                all(job[k] == old[k] for k in ("idpClientId", "clientId")),
                "Cleanup binding or result changed")
        changes = [e for e in transitions if e[2]["deviceId"] == key]
        require([e[2]["phase"] for e in changes] == ["disable", "retire", "verify_absence", "complete"]
                and all(start < e[0] < end for e in changes) and
                [e[1] for e in changes] == ["security.idp_cleanup_progress"] * 3 + ["security.idp_cleanup_completed"]
                and [e[2]["state"] for e in changes] == ["pending"] * 3 + ["complete"]
                and [e[2]["attempts"] for e in changes] == sorted({e[2]["attempts"] for e in changes}) and
                changes[-1][2]["attempts"] == job["totalAttempts"], "Cleanup evidence missing")


def verify_controls(source, restored, record):
    # Change one field on each private memory copy. Require rejection for
    # the targeted reason, not an unrelated error opening the test copy.
    cases = (
        ("messages", "content", "lost text", "Incorrect partial recovery"),
        ("usage", "costUsd", 0, "Lost or duplicated recovery charge"),
        ("jobs", "attempts", 2, "Lost or duplicated recovery charge"),
        ("runs", "invocations", 2, "Lost or duplicated recovery charge"),
        ("agent_tasks", "responseCommunicationId", "duplicate", "Task lineage"),
        ("security_devices", "state", "revoked", "Incorrect installation retirement"),
        ("approvals", "state", "pending", "Unexpected restore change: approvals"),
        ("requests", "fingerprint", "different", "Unexpected restore change: requests"),
    )
    if "cutover" in record:
        cases += (("security_cleanup", "state", "pending", "Cleanup binding or result changed"),
                  ("security_cleanup", "idpClientId", "wrong", "Cleanup binding or result changed"))
    for table, field, value, reason in cases:
        with closing(sqlite3.connect(":memory:")) as copy:
            restored.backup(copy)
            copy.execute("PRAGMA trusted_schema=OFF")
            latest = copy.execute(f"SELECT rowid,data FROM {table} ORDER BY rowid DESC LIMIT 1").fetchone()
            row = json.loads(latest[1])
            require(row.get(field) != value, "Ineffective control")
            row[field] = value
            copy.execute(f"UPDATE {table} SET data=? WHERE rowid=?", (json.dumps(row), latest[0]))
            try:
                inspect_history(source, copy, record)
            except ValueError as error:
                require(str(error) == reason, "Wrong reason for rejecting " + table)
            else:
                raise ValueError("Accepted changed " + table)
    if "cutover" in record:
        with closing(sqlite3.connect(":memory:")) as copy:
            restored.backup(copy)
            copy.execute("PRAGMA trusted_schema=OFF")
            changed = copy.execute("DELETE FROM events WHERE id=(SELECT MAX(id) FROM events "
                                   "WHERE type='security.idp_cleanup_completed')")
            require(changed.rowcount == 1, "Missed cleanup event")
            try:
                inspect_history(source, copy, record)
            except ValueError as error:
                require(str(error) == "Unexpected cleanup event count", "Wrong cleanup event failure")
            else:
                raise ValueError("Accepted missing cleanup completion")
        if "credentialRotation" in record:
            with closing(sqlite3.connect(":memory:")) as copy:
                restored.backup(copy)
                copy.execute("PRAGMA trusted_schema=OFF")
                changed = copy.execute("""UPDATE events SET data=json_set(data, '$.route', '/api/state')
                    WHERE type='security.auth_denied' AND json_extract(data, '$.route')='/api/rooms'""")
                require(changed.rowcount == 1, "Missed stale write control")
                try:
                    inspect_history(source, copy, record)
                except ValueError as error:
                    require(str(error) == "Missing stale service denial", "Wrong refusal control failure")
                else:
                    raise ValueError("Accepted missing stale write denial")
            return len(cases) + 2
        return len(cases) + 1
    return len(cases)


def inspect_files(first, second, record):
    with closing(sqlite3.connect(first.absolute().as_uri() + "?immutable=1&mode=ro", uri=True)) as left, \
            closing(sqlite3.connect(second.absolute().as_uri() + "?immutable=1&mode=ro", uri=True)) as right:
        for connection in (left, right):
            connection.execute("PRAGMA trusted_schema=OFF")
        proof = inspect_history(left, right, record)
        proof["controlsRejected"] = verify_controls(left, right, record)
        return proof


def installation_digest(devices):
    pairs = sorted((d["idpClientId"], d["clientId"]) for d in devices)
    guid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
    require(pairs and all(len(set(column)) == len(pairs) for column in zip(*pairs)) and
            all(re.fullmatch(guid, internal) and re.fullmatch("polyloquy-device-" + guid, public)
                for internal, public in pairs),
            "Malformed installation binding")
    return sha256("".join(f"{a}|{b}\n" for a, b in pairs).encode("ascii")).hexdigest()


def verify(args):
    kc = runpy.run_path(str(HERE / "audit-keycloak.py"))
    digest = kc["digest"]
    log = kc["text"](args.serial)
    boot = kc["boot_id"](log)
    require(kc["check_stage"](args.stage) != boot, "Reused staging boot")
    require(args.measure_resources == ("PQ-RESOURCES" in log) and
            (not args.measure_resources or args.rotate_service_secret), "Wrong resource profile")
    require(not args.disk.is_symlink() and args.disk.stat().st_size == 64 * 1024 ** 2, "Wrong test disk")
    volume = digest(args.disk)
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        subprocess.run([str(args.seven_zip.resolve(strict=True)), "x", "-text", "-o" + tmp,
                        str(args.disk.resolve()), "receipt.json", "agency/*", "restored/*", "archive/*",
                        *(["resources.jsonl"] if args.measure_resources else [])],
                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       timeout=60, check=True)
        receipt = folder / "receipt.json"
        record = json.loads(receipt.read_bytes())
        require(("cutover" in record) == args.recovery_service, "Unexpected service receipt")
        require(("credentialRotation" in record) == args.rotate_service_secret, "Unexpected rotation receipt")
        archive = folder / "archive/agency-with-identity.cms"
        kc["receipt"](record, archive, work=True)
        left, right = (folder / d / "forum.sqlite" for d in ("agency", "restored"))
        inspect = kc["db"]["inspect_database"]
        old, grants, history, before = inspect(left)
        new, devices, _, after = inspect(right)
        require(before == 0 and after == 1 and old["epoch"] != new["epoch"] and new == dict(old, epoch=new["epoch"])
                and re.fullmatch(r"https://127\.0\.0\.1:18181/realms/polyloquy-e1-[a-f0-9-]{36}", old["issuer"]),
                "Invalid recovery identity")
        require(len(grants) == 2 and len(devices) == 3 and all(d["epoch"] == old["epoch"] for d in grants.values())
                and all(d["epoch"] == new["epoch"] for d in devices.values() if d["state"] == "active"),
                "Wrong agency epoch")
        bindings = None
        if args.recovery_service:
            bindings = (installation_digest(grants.values()),
                        installation_digest(d for d in devices.values() if d["state"] == "active"))
        starts = kc["markers"](log, args.revision, args.package_sha256, digest(receipt), work_volume=volume,
                               bindings=bindings, rotation=args.rotate_service_secret)
        for path in (left, right):
            workspace = path.parent / "workspaces"
            expected = workspace / history["rooms"][0]["id"] / "mock-result.txt"
            require([f for f in workspace.rglob("*") if f.is_file()] == [expected]
                    and expected.read_bytes() == b"Deterministic approved mock result."
                    and not (path.parent / "keycloak.dump").exists(), "Unexpected restored files")
        proof = inspect_files(left, right, record)
        if args.measure_resources:
            audit = runpy.run_path(str(HERE / "audit-resources.py"))
            proof["resources"] = audit["verify"](folder / "resources.jsonl", log, boot, recovery=True)
        if bindings:
            proof["matchedProviderSessions"] = [2, 1]
        require(digest(args.disk) == volume, "Test volume changed")
        return dict(revision=args.revision, packageSha256=args.package_sha256, volumeSha256=volume,
                    startupSeconds=starts, newEpoch=True, ciphertextSha256=digest(archive), **proof)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("stage", "serial", "disk", "seven_zip"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--recovery-service", action="store_true")
    parser.add_argument("--rotate-service-secret", action="store_true")
    parser.add_argument("--measure-resources", action="store_true")
    parser.add_argument("--revision", required=True)
    parser.add_argument("--package-sha256", required=True)
    print(json.dumps(verify(parser.parse_args()), indent=2))
