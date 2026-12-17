#!/bin/bash
# Sourced only by guest-keycloak-live.sh, with its dedicated cluster and issuer helpers.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0 && test "$run" = /run/pqlive && test "$PWD" = /opt/pqlive
test "$db_started" = 1
if test "$resume" = 1; then
    test "$(readlink /opt/polyloquy/current)" = "$release"
    test "$(readlink /etc/polyloquy/runtime.env)" = "$run/runtime.env"
    cmp /etc/systemd/system/polyloquy.service "$release/packaging/linux/polyloquy.service"
else
    test ! -e /opt/polyloquy/current
    test ! -e /etc/polyloquy/runtime.env
fi
test -z "$(ss -H -ltn 'sport = :4317 or sport = :8443')"
trap 'echo "PQ-STACK-FAILED line $LINENO status $?"' ERR
state=/var/lib/polyloquy
media=/run/pqmedia
client=$run/client
prefix=$run/nginx
# Preflight the optional ephemeral key drive before initializing anything.
handoff=$media/stack-reboot.mjs
if test -f "$handoff"; then
    keys=()
    for candidate in /sys/block/vd?; do
        test -r "$candidate/serial" && test "$(cat "$candidate/serial")" = PQ-REBOOT-KEY || continue
        keys+=("$candidate")
    done
    test "${#keys[@]}" = 1
    keydisk="/dev/$(basename "${keys[0]}")"
    test -b "$keydisk"
    test "$(cat "${keys[0]}/ro")" = 0
    test "$(lsblk -nro TYPE "$keydisk")" = disk
    test "$(blockdev --getsize64 "$keydisk")" = 1048576
    test -z "$(ls "${keys[0]}/holders")"
    test -z "$(lsblk -nro MOUNTPOINT "$keydisk")"
    if test "$resume" = 0; then cmp -s -n 1048576 "$keydisk" /dev/zero; fi
fi
volumes=()
for device in /sys/block/vd?; do
    test -r "$device/serial" && test "$(cat "$device/serial")" = PQ-EMPTY-STACK || continue
    volumes+=("$device")
done
test "${#volumes[@]}" = 1
sysdev=${volumes[0]}
volume="/dev/$(basename "$sysdev")"
test -b "$volume"
test "$(cat "$sysdev/ro")" = 0
test "$(lsblk -nro TYPE "$volume")" = disk
test "$(blockdev --getsize64 "$volume")" = 67108864
test -z "$(ls "$sysdev/holders")"
test -z "$(lsblk -nro MOUNTPOINT "$volume")"
test -z "$(ls -A "$state")"
if test "$resume" = 1; then
    test "$(blkid -p -s TYPE -o value "$volume")" = ext4
    test "$(blkid -p -s LABEL -o value "$volume")" = PQAGENCY
    cold=$(sha256sum "$volume" | cut -d' ' -f1)
    node "$handoff" open "$keydisk" "$revision" "$cold"
    echo "PQ-STACK-REMOUNT $cold"
else
    # Only the dedicated, new, completely blank test volume may be initialized.
    cmp -s -n 67108864 "$volume" /dev/zero
    mkfs.ext4 -q -E nodiscard -L PQAGENCY "$volume"
    useradd --system -U -M -d "$client" -s /usr/sbin/nologin pqclient
    useradd --system -U -M -d "$prefix" -s /usr/sbin/nologin pqproxy
    echo PQ-STACK-EMPTY
fi
mount -t ext4 -o nosuid,noexec,nodev "$volume" "$state"
test "$(findmnt -no SOURCE "$state")" = "$volume"
chown root:root "$run/operator"
install -d -m 0700 -o pqclient -g pqclient "$client"
if test "$resume" = 1; then
    test "$(stat -c '%U:%G:%a' "$state")" = polyloquy:polyloquy:700
    test -s "$state/forum.sqlite"
    test ! -e "$state/forum.sqlite.lock"
    install -m 0600 -o pqclient -g pqclient "$run/reopen.json" "$client/"
else
    chown polyloquy:polyloquy "$state"
    chmod 0700 "$state"
    install -m 0600 -o pqclient -g pqclient "$run/operator/bootstrap.json" "$client/"
fi
source "$media/guest-https.sh"
wait_client() {
    local begin=$SECONDS
    while ! test -f "$client/$1"; do
        kill -0 "$driver" 2>/dev/null || { wait "$driver" || true; echo "PQ-STACK-FAILED $1"; exit 1; }
        test $((SECONDS-begin)) -lt 600
        sleep "${2:-1}"
    done
}

trap 'systemctl stop pqproxy.service polyloquy.service 2>/dev/null || true; stop_issuer; stop_cluster' EXIT
start_issuer pqoriginal
if test "$resume" = 0; then
runuser -u pqclient -- env -i HOME="$client" PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
    NODE_EXTRA_CA_CERTS="$run/issuer.crt" node --max-old-space-size=80 --v8-pool-size=1 \
    scripts/linux-rehearsal/guest-stack.mjs &
driver=$!
wait_client provision
runuser -u pqclient -- cat "$client/config" | python3 -I -S -B "$media/stack-config.py"
ln -s "$run/runtime.env" /etc/polyloquy/runtime.env
chown polyloquy:polyloquy "$run/input" "$run/input/"*.json
operator() {
    runuser -u polyloquy -- env -i PATH=/usr/bin:/bin FORUM_DATA_DIR="$state" \
      node "$release/dist/server/operator.js" "$1" "$run/input/$2.json" >"$run/$2.out" 2>"$run/$2.err"
}
operator bootstrap-owner owner
operator enroll-device one
operator enroll-device two
echo PQ-STACK-ENROLLED
fi
systemctl start polyloquy
ready 4317 polyloquy polyloquy
start_proxy
if test "$resume" = 1; then
    runuser -u pqclient -- env -i HOME="$client" PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
        NODE_EXTRA_CA_CERTS="$run/issuer.crt" node --max-old-space-size=80 --v8-pool-size=1 "$handoff" client
else
touch "$run/online"
if test -f "$media/guest-queue.sh"; then
    wait "$driver"
    source "$media/guest-queue.sh"
else
if test -n "$observer"; then
    wait_client unattended 0.05
    # Both clients are waiting on the same local barrier. Remove their only
    # HTTPS listener before checking for a running task, with no API reads.
    systemctl stop pqproxy
    disconnected() {
        test -z "$(ss -H -ltn 'sport = :8443')"
        test -z "$(ss -H -tn state established 'sport = :4317 or sport = :8443')"
        test "$(cat "$state/forum.sqlite.lock")" = "$(systemctl show -p MainPID --value polyloquy)"
    }
    disconnected
    runuser -u polyloquy -- python3 -I -S -B - <<'PY'
import sqlite3
import time

db = sqlite3.connect("file:/var/lib/polyloquy/forum.sqlite?mode=ro", uri=True)
db.execute("PRAGMA trusted_schema=OFF")
sql = """SELECT json_extract(data,'$.state'), (SELECT MAX(id) FROM events),
         (SELECT count(*) FROM usage), (SELECT count(*) FROM communications WHERE json_extract(data,'$.kind')='result')
         FROM agent_tasks"""
started = time.monotonic_ns()
(state, start, charges, results), = db.execute(sql)
assert (state, charges, results) == ("running", 0, 0)
while True:
    time.sleep(0.05)
    (state, end, charges, results), = db.execute(sql)
    elapsed = (time.monotonic_ns() - started) // 1000000
    assert elapsed < 30000
    if state != "running":
        assert (state, charges, results) == ("completed", 1, 1) and end > start
        break
db.close()
print("PQ-UNATTENDED", start, end, elapsed)
PY
    disconnected
    start_proxy
    touch "$run/reconnected"
fi
wait_client restart
systemctl restart polyloquy
ready 4317 polyloquy polyloquy
touch "$run/restarted"
wait_client interrupt 0.05
# Observe a committed partial reply as the state's Unix owner. The HTTPS
# client cannot read the database or name a unit, process, or file to signal.
runuser -u polyloquy -- python3 -I -S -B - <<'PY'
import sqlite3
import time

db = sqlite3.connect("file:/var/lib/polyloquy/forum.sqlite?mode=ro", uri=True)
db.execute("PRAGMA trusted_schema=OFF")
deadline = time.monotonic() + 5
while db.execute("""SELECT count(*) FROM messages
    WHERE json_extract(data,'$.status')='streaming' AND length(json_extract(data,'$.content'))>0""").fetchone() != (1,):
    if time.monotonic() >= deadline:
        raise SystemExit("Missed streaming write")
    time.sleep(0.005)
db.close()
PY
systemctl kill --kill-whom=main --signal=KILL polyloquy.service
if test -n "$observer"; then
    begin=$SECONDS
    until test "$(systemctl show -p Result --value polyloquy)" = signal; do
        test $((SECONDS-begin)) -lt 4
        sleep 0.05
    done
    test "$(systemctl show -p ExecMainStatus --value polyloquy)" = 9
    echo PQ-EXIT-SIGNAL-9
fi
echo PQ-STACK-KILLED
begin=$SECONDS
until test "$(systemctl show -p NRestarts --value polyloquy)" = 1 && systemctl is-active --quiet polyloquy; do
    test $((SECONDS-begin)) -lt 90
    sleep 1
done
ready 4317 polyloquy polyloquy 1
touch "$run/recovered"
wait_client outage
stop_issuer
echo PQ-STACK-ISSUER-OFFLINE
touch "$run/offline"
wait_client reconnect
start_issuer pqoriginal
touch "$run/returned"
wait "$driver"
fi
fi
stop_services
stop_issuer
result=$(pg psql -X -qAtw -v ON_ERROR_STOP=1 -h /var/lib/pqlabpg -p 15432 pqoriginal <<'SQL'
SELECT (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()),
       (SELECT count(*) FROM public.credential WHERE type='otp'),
       count(*) FILTER (WHERE enabled AND public_client), count(DISTINCT id)
FROM public.client WHERE client_id LIKE 'polyloquy-device-%';
SQL
)
test "$result" = '0|1|2|2'
echo "PQ-STACK-SQL $result"
stop_cluster
test ! -e "$data/postmaster.pid"
test -z "$(ss -H -ltn 'sport = :18181 or sport = :15432 or sport = :4317 or sport = :8443')"
test ! -s "$prefix/logs/error.log"
finish_observation "$state"
sync
umount "$state"
trap - EXIT
cold=$(sha256sum "$volume" | cut -d' ' -f1)
echo "PQ-STACK-COLD $cold"
if test "$resume" = 0 && test -f "$handoff"; then
    runuser -u pqclient -- cat "$client/reopen.json" | node "$handoff" seal "$keydisk" "$revision" "$cold"
    touch /run/pq-reboot
fi
