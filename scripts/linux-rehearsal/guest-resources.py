"""Numeric samples only, for the disposable single-vCPU systemd laboratory."""
from errno import ENODEV, ENOENT, ESRCH
import json
import os
from pathlib import Path
import time

CONTROL = Path("/run/pqlive")
MEDIA = Path("/run/pqmedia")
UNITS = ("pqpostgres", "pq-issuer-pqoriginal-1", "polyloquy", "pqproxy",
         "pq-issuer-pqrecovery-2" if (MEDIA / "recovery-service.mjs").exists() else "pq-issuer-pqoriginal-2")


def counters(path):
    return {k: int(v) for k, v, *_ in (line.split() for line in path.read_text().splitlines())}


def unit(name):
    path = Path("/sys/fs/cgroup/system.slice") / (name + ".service")
    try:
        group = path.stat().st_ino
        processes = [int(s) for s in (path / "cgroup.procs").read_text().split()]
        if not processes:
            return None
        cpu = counters(path / "cpu.stat")
        events = counters(path / "memory.events")
        quota, period = (path / "cpu.max").read_text().split()
        stats = dict(group=group, processes=processes,
                     cpuUs=cpu["usage_usec"], throttledUs=cpu.get("throttled_usec", 0),
                     quotaUs=0 if quota == "max" else int(quota), periodUs=int(period),
                     oom=events["oom"], killed=events["oom_kill"], hits=events["max"],
                     refused=counters(path / "pids.events")["max"])
        for key in ("memory.peak", "memory.current", "memory.max", "pids.current", "pids.max"):
            value = (path / key).read_text().strip()
            if value == "max":  # unit is still being configured
                return None
            stats[key] = int(value)
        if group == path.stat().st_ino:
            return stats
    except OSError as error:
        if error.errno not in (ENOENT, ENODEV, ESRCH):
            raise


def free(path):
    fs = os.statvfs(path)
    return fs.f_frsize * fs.f_bavail


def sample(state):
    mem = counters(Path("/proc/meminfo"))
    ticks = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    pressure = {}
    for kind in ("cpu", "memory", "io"):
        path = Path("/proc/pressure") / kind
        if path.exists():
            pressure[kind] = int(path.read_text().splitlines()[0].split("total=")[1])
    return dict(ms=time.monotonic_ns() // 1000000, totalKiB=mem["MemTotal:"], availableKiB=mem["MemAvailable:"],
                swapKiB=mem["SwapTotal:"], swapFreeKiB=mem["SwapFree:"],
                rootFree=free("/"), stateFree=free(state) if state.is_mount() else 0,
                ticks=sum(ticks), busyTicks=sum(ticks) - ticks[3] - ticks[4],
                kills=counters(Path("/proc/vmstat"))["oom_kill"], stallsUs=pressure,
                units={name: data for name in UNITS if (data := unit(name))})


def observe():
    assert os.getuid() == 0 and os.cpu_count() == 1 and Path("/sys/fs/cgroup/cgroup.controllers").exists()
    assert (CONTROL / "guest").read_text().strip() == "PQ-DISPOSABLE-1215"
    assert [p.name for p in Path("/sys/class/net").iterdir()] == ["lo"]
    state = Path("/var/lib/pqlive" if (MEDIA / "recovery-service.mjs").exists() else "/var/lib/polyloquy")
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    with (CONTROL / "resources.jsonl").open("x", encoding="ascii") as out:
        print(json.dumps(dict(boot=boot, cpus=os.cpu_count(), hz=os.sysconf("SC_CLK_TCK"))), file=out)
        for sequence in range(7200):
            print(json.dumps(dict(seq=sequence, **sample(state)), separators=(",", ":")), file=out, flush=True)
            if not sequence:
                (CONTROL / "observing").touch(exist_ok=False)
            if (CONTROL / "end-observation").exists():
                return
            time.sleep(0.25)
    raise TimeoutError("Sampling deadline exceeded")


if __name__ == "__main__":
    observe()
