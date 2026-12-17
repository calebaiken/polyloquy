"""Audit a stopped live Keycloak guest using independent host reads and the serial logs."""
import argparse
import json
from pathlib import Path
import re
import runpy

HERE = Path(__file__).resolve().parent
db = runpy.run_path(str(HERE / "audit.py"))
identity = runpy.run_path(str(HERE / "audit-identity.py"))
boot_id, require, digest = (identity[k] for k in ("boot_id", "require", "digest"))


def text(path):
    return path.read_text(encoding="utf-8", errors="replace").replace("\r", "")


def check_stage(path):
    log = text(path)
    boot = boot_id(log)
    pins = json.loads((HERE / "kc26-packages.json").read_bytes())
    for item in (*[key + ": OK" for key in pins], 'openjdk version "25.0.5"',
                 "PQ-KC-EXTRACTED", "PQ-KC-STAGED"):
        require(log.count(item) == 1 and log.index(item) < log.index("PQ-END 0"), "Incomplete build evidence")
    return boot


def markers(log, revision, digest, receipt_digest, *, work_volume=None, bindings=None, rotation=False):
    service = bindings is not None
    require(not rotation or service, "Rotation requires supervised recovery")
    require(re.fullmatch("[0-9a-f]{40}", revision) and re.fullmatch("[0-9a-f]{64}", digest),
            "Expected release pins")
    require(not service or work_volume, "Service recovery requires a stopped work volume")
    expected = [f"PQ-LIVE-PACKAGE {revision} {digest}"]
    if work_volume is not None:
        require(re.fullmatch("[0-9a-f]{64}", work_volume), "Invalid disk digest")
        expected.append("PQ-LIVE-EMPTY")
    expected.extend(("PQ-LIVE-START pqoriginal", "PQ-LIVE-READY pqoriginal"))
    for n in range(1, 7):
        expected.append(f"PQ-LIVE-CHECK {n}")
        if n == 3:
            expected.append("PQ-LIVE-SOURCE-STOPPED")
        if n == 5:
            expected.extend(("PQ-LIVE-START pqrecovery", "PQ-LIVE-READY pqrecovery"))
            if service:
                expected.extend(("PQ-STACK-NGINX-VERIFIED", "PQ-STACK-LISTEN polyloquy 4317",
                                 "PQ-STACK-LISTEN pqproxy 8443", "PQ-CUTOVER-OFFLINE",
                                 "PQ-CUTOVER-PENDING 2", "PQ-CUTOVER-RETIRED 2"))
        if n == 6 and service:
            expected.extend(("PQ-CUTOVER-ENROLLED", "PQ-STACK-LISTEN polyloquy 4317",
                             "PQ-CUTOVER-AUTHENTICATED"))
            if rotation:
                expected.extend(("PQ-CUTOVER-STALE-REFUSED", "PQ-CUTOVER-SECRET-REPLACED"))
            expected.append("PQ-STACK-LISTEN polyloquy 4317")
            if rotation:
                expected.append("PQ-CUTOVER-ORIGINAL-SESSION")
            expected.append("PQ-CUTOVER-REOPENED")
        expected.append(f"PQ-LIVE-PASS {n}")
    clients = 2 if work_volume else 1
    expected.append("PQ-LIVE-VERIFIED " + receipt_digest)
    if service:
        expected.append("PQ-CUTOVER-STOPPED")
    expected.append(f"PQ-LIVE-SQL pqoriginal 0|1|1|{clients}|0|0")
    if service:
        first, second = bindings
        require(first != second and all(re.fullmatch("[0-9a-f]{64}", d) for d in bindings), "Device digests")
        expected.append("PQ-CUTOVER-BINDINGS pqoriginal " + first)
    expected.append(f"PQ-LIVE-SQL pqrecovery 0|1|1|1|{0 if service else clients}|0")
    if service:
        expected.extend(("PQ-CUTOVER-BINDINGS pqrecovery " + second, "PQ-CUTOVER-CLOSED 1|0|0"))
    expected.append("PQ-LIVE-STOPPED")
    if rotation:
        expected.append("PQ-CUTOVER-SECRET-CHECKED")
    if work_volume:
        expected.append("PQ-LIVE-COLD " + work_volume)
    matches = re.findall(r"^PQ-(?:LIVE|STACK|CUTOVER)-[^\n]*", log, re.MULTILINE)
    if service:
        listener = re.compile(r"^(PQ-STACK-LISTEN \w+ \d+) ([1-9]\d*)$")
        pids = [m[2] for line in matches if (m := listener.fullmatch(line))]
        require(len(set(pids)) == len(pids) == 4, "Missing or reused service process")
        matches = [listener.sub(r"\1", line) for line in matches]
    waits = re.findall(r"^PQ-LIVE-READY pq(?:original|recovery) ([0-9]+)$", log, re.MULTILINE)
    require(len(waits) == 2 and [re.sub(r"^(PQ-LIVE-READY \w+) \d+$", r"\1", s) for s in matches] == expected
            and log.index(expected[-1]) < log.index("PQ-END 0"), "Unexpected provider lifecycle")
    return list(map(int, waits))


def receipt(record, archive, *, work=False):
    profile, original, capture, restored, retirement, replacement = (c["details"] for c in record["checks"])
    require(profile["observedVersion"] == "26.8.2" and profile["accessSeconds"] == 300 and
            profile["refreshReuse"] == 0 and profile["registration"] is False, "Unexpected owner profile")
    expected = dict(usage=2, artifacts=1, approvedFile=True)
    if work:
        require(record.get("recoveryScenario") == "interrupted-inbox" and
                retirement["grantsDenied"] == retirement["retired"] == 2, "Missing peer retirement")
        expected.update(preRevoked=1, crashedDuringStream=True)
    require(original == expected and capture["scratchEmpty"] and
            capture["liveCaptureRefused"] and capture["sha256"] == digest(archive) and
            capture["bytes"] == restored["restoredBytes"] > 0 and restored["epochChanged"] and
            restored["refused"] == 4 and restored["sessionsBeforeRetirement"] == (2 if work else 1), "Recovery receipt")
    require(type(retirement["copiedTokenActiveAtProvider"]) is bool and retirement["copiedGrant"] == 401
            and retirement["restoredRefreshRotated"] and retirement["verifiedRestoredClaims"]
            and retirement["oldRefresh"] == 400
            and retirement["sessionsAfterLogout"] == 0 and retirement["loggedOutAccessActive"] is False
            and retirement["previousClientEnabled"] is False, "Incomplete provider retirement")
    expected = dict(originalTotpReused=True, replacementApi=200, staleEpoch=409,
                    approvalReplay=409, exactHistory=True, exactFile=True, originalUsage=2,
                    additionalUsage=int(work), sourceSessionPreserved=True)
    if work:
        size = replacement["work"]["partialBytes"]
        require(isinstance(size, int) and size > 0, "Empty partial reply")
        expected["work"] = dict(interrupted=1, partialBytes=size, charges=1, estimated=True, remainingReservation=0,
                                exactRetries=2, conflicts=2, extraInvocations=0)
    require(replacement == expected, "Incorrect re-enrollment")
    trace = record["formTrace"]
    count = 3 if work else 2
    require([x["stage"] for x in trace] == ["authorization", "after-password", "after-otp"] * count
            and [x["callbackCode"] for x in trace] == [False, False, True] * count
            and all(not x["callbackError"] for x in trace)
            and "totpSecret" in trace[1]["fieldNames"]
            and all("otp" in x["fieldNames"] and "totpSecret" not in x["fieldNames"] for x in trace[4::3]),
            "Missing distinct MFA challenges")
    return retirement["copiedTokenActiveAtProvider"]


def compare_agencies(first, second):
    old, original, before, resets = db["inspect_database"](first / "forum.sqlite")
    new, grants, after, rotations = db["inspect_database"](second / "forum.sqlite")
    require(old["epoch"] != new["epoch"] and new == dict(old, epoch=new["epoch"])
            and resets == 0 and rotations == 1 and re.fullmatch(
                r"https://127\.0\.0\.1:18181/realms/polyloquy-e1-[a-f0-9-]{36}", old["issuer"]), "Agency binding")
    device, = original
    require(original[device]["state"] == "active" and grants[device]["state"] == "revoked"
            and grants[device]["revokedAt"] and grants[device]["epoch"] == old["epoch"], "Old grant state")
    require(len(grants) == 2, "Missing replacement or unexpected grant")
    replacement, = grants.keys() - original.keys()
    require(grants[replacement]["state"] == "active" and grants[replacement]["epoch"] == new["epoch"]
            and grants[replacement]["clientId"] != original[device]["clientId"], "Replacement binding")
    require(all(before[t] == after[t] for t in identity["helpers"]["TABLES"]) and len(before["usage"]) == 2
            and all(len(before[t]) == 1 for t in ("runs", "artifacts", "approvals", "rooms"))
            and after["runs"][0]["state"] == "completed", "Different application history")
    for folder in (first, second):
        files = [p for p in (folder / "workspaces").rglob("*") if p.is_file()]
        expected = folder / "workspaces" / before["rooms"][0]["id"] / "mock-result.txt"
        require(files == [expected] and expected.read_bytes() == b"Deterministic approved mock result."
                and not (folder / "keycloak.dump").exists(), "Unexpected workspace")


def cold_read(root):
    require(not (root / "pqlabpg/data/postmaster.pid").exists(), "Live cluster")
    lab = root / "pqlive"
    compare_agencies(lab / "agency", lab / "restored")
    archive = lab / "archive/agency-with-identity.cms"
    active = receipt(json.loads((lab / "receipt.json").read_bytes()), archive)
    return dict(ciphertextSha256=digest(archive), copiedAccessActiveBeforeRotation=active,
                verifiedTables=len(identity["helpers"]["TABLES"]), usageRows=2, replacementDevices=1)


def verify(stage, serial, extracted, revision, package):
    log = text(serial)
    require(check_stage(stage) != boot_id(log), "Reused boot")
    durations = markers(log, revision, package, digest(extracted / "pqlive/receipt.json"))
    return dict(revision=revision, packageSha256=package, startupSeconds=durations, **cold_read(extracted))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("stage", "serial", "extracted"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--package-sha256", required=True)
    args = parser.parse_args()
    print(json.dumps(verify(args.stage, args.serial, args.extracted, args.revision, args.package_sha256), indent=2))
