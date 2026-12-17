#!/bin/bash
# Sourced only by the networkless systemd exercise after both grants exist.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test -n "$observer" && test "$resume" = 0
test "$client" = /run/pqlive/client
test "$(findmnt -no FSTYPE /run)" = tmpfs
test "$(stat -c '%U:%G:%a' "$client")" = pqclient:pqclient:700
test "$(findmnt -no SOURCE "$state")" = "$volume"
trap 'echo "PQ-QUEUE-FAILED line $LINENO status $?"' ERR

worker() {
    echo "PQ-QUEUE-CLIENT $*"
    runuser -u pqclient -- env -i HOME="$client" PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
        NODE_EXTRA_CA_CERTS="$run/issuer.crt" node --max-old-space-size=72 --v8-pool-size=1 \
        scripts/linux-rehearsal/queue-client.mjs "$@"
}

absent() {
    test -z "$(ss -H -ltn 'sport = :8443')"
    test -z "$(ss -H -tn state established 'sport = :4317 or sport = :8443')"
    test "$(cat "$state/forum.sqlite.lock")" = "$(systemctl show -p MainPID --value polyloquy)"
    python3 -I -S -B - <<'PY'
import pwd
from pathlib import Path
uid = pwd.getpwnam("pqclient").pw_uid
for status in Path("/proc").glob("[0-9]*/status"):
    try:
        line = next(s for s in status.read_text().splitlines() if s.startswith("Uid:"))
        assert uid not in map(int, line.split()[1:])
    except (FileNotFoundError, ProcessLookupError):
        pass
PY
}

for turn in 1 2 3 4; do
    owner=a
    peer=b
    if (( turn % 2 == 0 )); then owner=b; peer=a; fi
    worker submit "$owner" "$turn"
    systemctl stop pqproxy
    absent
    runuser -u polyloquy -- python3 -I -S -B - "$turn" <<'PY'
import sqlite3
import sys
import time

turn = int(sys.argv[1])
db = sqlite3.connect("file:/var/lib/polyloquy/forum.sqlite?mode=ro", uri=True)
db.execute("PRAGMA trusted_schema=OFF")
sql = """SELECT (SELECT max(id) FROM events), count(*),
         sum(json_extract(data,'$.state')='running'), sum(json_extract(data,'$.state')='queued'),
         sum(json_extract(data,'$.state')='completed'), (SELECT count(*) FROM usage),
         (SELECT count(*) FROM communications WHERE json_extract(data,'$.kind')='result')
         FROM agent_tasks"""
total = turn * 8
start = time.monotonic_ns()
first, count, running, queued, done, charges, replies = db.execute(sql).fetchone()
assert (count, running, queued, done, charges, replies) == (total, 4, 4, total-8, total-8, total-8)
while True:
    time.sleep(0.1)
    end, count, running, queued, done, charges, replies = db.execute(sql).fetchone()
    elapsed = (time.monotonic_ns() - start) // 1000000
    assert elapsed < 30000 and count == total and running <= 4 and running + queued + done == count
    if done == total:
        assert charges == replies == total and end > first
        break
# Keep clients down for a further ten seconds and exclude silent repeats.
time.sleep(10)
assert db.execute(sql).fetchone() == (end, total, 0, 0, total, total, total)
db.close()
print("PQ-QUEUE-DRAIN", turn, first, end, elapsed, (time.monotonic_ns()-start)//1000000)
PY
    absent
    start_proxy
    if test "$turn" = 2; then
        systemctl restart polyloquy
        ready 4317 polyloquy polyloquy
    fi
    worker reopen a "$turn" >"$run/read-a-$turn" &
    left=$!
    worker reopen b "$turn" >"$run/read-b-$turn" &
    right=$!
    wait "$left"
    wait "$right"
    for label in a b; do
        test "$(head -n1 "$run/read-$label-$turn")" = "PQ-QUEUE-CLIENT reopen $label $turn"
        echo "PQ-QUEUE-READ $turn $label $(tail -n1 "$run/read-$label-$turn")"
    done
    worker retry "$peer" "$turn"
    echo "PQ-QUEUE-PASS $turn"
done
