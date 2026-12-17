"""Check cgroup v2 readings against the serial lifecycle and the stopped volume."""
from hashlib import sha256
import json
import re

MIB = 1024 ** 2


def require(ok, message):
    if not ok:
        raise ValueError(message)


def summarize_unit(samples, policy, starts):
    memory, tasks, quota = policy
    epochs = {}
    require(len(samples) >= 2, "Missing service samples")
    for s in samples:
        require(all(type(v) == int and v >= 0 for k, v in s.items() if k != "processes") and
                s["processes"] and all(type(p) == int and p > 0 for p in s["processes"]), "Invalid unit counters")
        require(0 < s["memory.peak"] <= s["memory.max"] == memory * MIB and
                s["memory.current"] <= s["memory.max"] and
                s["pids.current"] <= s["pids.max"] == tasks and
                s["periodUs"] > 0 and 100 * s["quotaUs"] == quota * s["periodUs"], "Wrong service limits")
        require(s["oom"] == s["killed"] == s["hits"] == s["refused"] == 0, "Service hit a hard limit")
        group = s["group"]
        if group in epochs:
            last = epochs[group][-1]
            require(group == next(reversed(epochs)) and all(s[k] >= last[k] for k in
                    ("cpuUs", "throttledUs", "memory.peak")), "Reset or reused service counters")
        epochs.setdefault(group, []).append(s)
    require(len(epochs) == (len(starts) or 1), "Unexpected service restart count")
    for i, series in enumerate(epochs.values()):
        require(series[-1]["cpuUs"] > 0 and (not starts or any(starts[i] in s["processes"] for s in series)),
                "Unobserved service process")
    return dict(instances=len(epochs), memoryMaxMiB=memory, tasksMax=tasks, cpuQuotaPercent=quota,
                peakMiB=round(max(s["memory.peak"] for s in samples) / MIB, 2),
                maxObservedTasks=max(s["pids.current"] for s in samples),
                observedCpuSeconds=round(sum(series[-1]["cpuUs"] for series in epochs.values()) / 1e6, 3),
                observedThrottledUs=sum(series[-1]["throttledUs"] for series in epochs.values()))


def summarize(rows, log, recovery, *, queue=False):
    second = "pq-issuer-pqrecovery-2" if recovery else "pq-issuer-pqoriginal-2"
    first = "pq-issuer-pqoriginal-1"
    policies = {"pqpostgres": (128, 64, 100), first: (512, 128, 100), second: (512, 128, 100),
                "polyloquy": (224, 64, 90), "pqproxy": (48, 16, 100)}
    if queue:
        require(not recovery, "Queue test cannot reuse the recovery profile")
        del policies[second]  # the queue keeps the original issuer running
    require(2 <= len(rows) <= 7200 and not rows[0]["units"] and not rows[-1]["units"],
            "Missing startup or shutdown samples")
    by_name = {name: [] for name in policies}
    gaps = []
    prior = rows[0]
    for i, row in enumerate(rows):
        require(all(type(v) == int and v >= 0 for k, v in row.items() if k not in ("stallsUs", "units")) and
                row["seq"] == i and 0 < row["availableKiB"] <= row["totalKiB"] == prior["totalKiB"] and
                row["rootFree"] > 0 and row["swapKiB"] == row["swapFreeKiB"] == row["kills"] == 0,
                "Invalid sample, swap or OOM")
        require(set(row["stallsUs"]) == {"cpu", "io", "memory"} and
                all(type(v) == int and v >= prior["stallsUs"][k] >= 0 for k, v in row["stallsUs"].items()),
                "Invalid pressure counters")
        if i:
            gaps.append(row["ms"] - prior["ms"])
            require(0 < gaps[-1] <= 1000 and row["ticks"] > prior["ticks"] and
                    row["busyTicks"] >= prior["busyTicks"], "Missing interval or counter reset")
        units = row["units"]
        require(units.keys() <= policies.keys() and not (first in units and second in units) and
                (not units or "pqpostgres" in units) and
                ("polyloquy" not in units or row["stateFree"] > 0), "Wrong component overlap or state mount")
        for name, data in units.items():
            by_name[name].append(data)
        prior = row
    units = {}
    for name, samples in by_name.items():
        starts = [int(x) for x in re.findall(r"^PQ-STACK-LISTEN " + name + r" \d+ (\d+)$", log, re.M)]
        counts = {"polyloquy": 2, "pqproxy": 5} if queue else {"polyloquy": 3, "pqproxy": 1 if recovery else 2}
        count = counts.get(name, 0)
        require(len(set(starts)) == len(starts) == count, "Wrong service starts")
        units[name] = summarize_unit(samples, policies[name], starts)
    begin, end = rows[0], rows[-1]
    busy = (end["busyTicks"] - begin["busyTicks"]) / (end["ticks"] - begin["ticks"])
    require(0 < busy <= 1, "Invalid CPU usage")
    return dict(samples=len(rows), seconds=(end["ms"] - begin["ms"]) / 1000, maxGapMs=max(gaps),
                kernelMemoryMiB=round(begin["totalKiB"] / 1024, 2),
                minimumAvailableMiB=round(min(r["availableKiB"] for r in rows) / 1024, 2),
                minimumRootFreeMiB=round(min(r["rootFree"] for r in rows) / MIB, 2),
                minimumStateFreeMiB=round(min(r["stateFree"] for r in rows if r["stateFree"]) / MIB, 2),
                busyPercent=round(busy * 100, 2), oomKills=0, swapMiB=0,
                pressureSomeUs={k: v - begin["stallsUs"][k] for k, v in end["stallsUs"].items()}, services=units)


def proxy_gap(rows, log, interval_ms, index=0):
    # The same agency process must span the entire sampled gap between
    # the two independently identified proxy lifetimes.
    proxy = [int(p) for p in re.findall(r"^PQ-STACK-LISTEN pqproxy 8443 (\d+)$", log, re.M)]
    agencies = re.findall(r"^PQ-STACK-LISTEN polyloquy 4317 (\d+)$", log, re.M)
    agency = int(agencies[0 if index < 2 else 1])  # planned restart after batch two

    def indices(pid):
        return [i for i, row in enumerate(rows)
                if pid in row["units"].get("pqproxy", {}).get("processes", ())]

    left, right = max(indices(proxy[index])), min(indices(proxy[index + 1]))
    gap = rows[left+1:right]
    require(len(gap) >= 2 and rows[right]["ms"] - rows[left]["ms"] >= interval_ms and
            all("pqproxy" not in row["units"] and "pq-issuer-pqoriginal-1" in row["units"] and
                agency in row["units"].get("polyloquy", {}).get("processes", ()) for row in gap),
            "Missing independent evidence of service continuity during proxy outage")
    return dict(samples=len(gap), sampleSpanMs=gap[-1]["ms"] - gap[0]["ms"])


def verify(path, log, boot, *, recovery, interval_ms=None, drains=None):
    require(not path.is_symlink() and 0 < path.stat().st_size <= 32 * MIB, "Wrong sample file")
    raw = path.read_bytes()
    digest = sha256(raw).hexdigest()
    cold = "PQ-LIVE-COLD " if recovery else "PQ-STACK-COLD "
    require(log.count("PQ-RESOURCES") == 1 and log.index("PQ-STACK-LISTEN") <
            log.index("\nPQ-RESOURCES " + digest + "\n") < log.index(cold), "Unbound telemetry")
    header, *rows = map(json.loads, raw.splitlines())
    require(header == dict(boot=boot, cpus=1, hz=100), "Wrong boot or CPU")
    report = dict(boot=boot, sha256=digest, **summarize(rows, log, recovery, queue=drains is not None))
    if drains is not None:
        require(len(drains) == 4, "Wrong queue interval count")
        report["proxyGaps"] = [proxy_gap(rows, log, duration, i) for i, duration in enumerate(drains)]
    elif not recovery:
        report["proxyGap"] = proxy_gap(rows, log, interval_ms)
    return report
