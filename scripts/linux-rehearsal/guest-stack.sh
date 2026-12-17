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
install -d -m 0700 "$run/input"
install -d -m 0755 "$prefix"
install -d -m 0700 -o pqproxy -g pqproxy "$prefix/logs" "$prefix/temp"
(cd "$media" && sha256sum --strict --check nginx.sha256)
test "$(dpkg-deb -f "$media/nginx.deb" Version)" = 1.26.3-3+deb13u10
if test "$resume" = 0; then
    install -d -m 0755 /opt/pqnginx
    dpkg-deb -x "$media/nginx.deb" /opt/pqnginx
fi
proxy=/opt/pqnginx/usr/sbin/nginx
test "$("$proxy" -v 2>&1)" = 'nginx version: nginx/1.26.3'
openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj /CN=Agency \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$prefix/agency.key" -out "$prefix/agency.crt" 2>"$run/proxy-cert.log"
chown pqproxy:pqproxy "$prefix/agency.key"
chmod 0444 "$prefix/agency.crt"
install -m 0644 "$release/packaging/linux/loopback-https.conf" "$prefix/"
cat >"$prefix/nginx.conf" <<'NGINX'
worker_processes 1;
pid logs/nginx.pid;
error_log logs/error.log crit;
events { worker_connections 128; }
http {
    access_log off;
    client_body_temp_path temp/body;
    proxy_temp_path temp/proxy;
    fastcgi_temp_path temp/fastcgi;
    uwsgi_temp_path temp/uwsgi;
    scgi_temp_path temp/scgi;
    include loopback-https.conf;
}
NGINX
chmod 0644 "$prefix/nginx.conf"
runuser -u pqproxy -- "$proxy" -t -e stderr -p "$prefix/" -c nginx.conf
test -z "$(find "$release" -xdev ! -type l \( ! -user root -o -perm /022 \) -print -quit)"
if test "$resume" = 0; then
    ln -sT "$release" /opt/polyloquy/current
    install -m 0644 "$release/packaging/linux/polyloquy.service" /etc/systemd/system/polyloquy.service
fi
systemctl daemon-reload
echo PQ-STACK-NGINX-VERIFIED
wait_client() {
    local begin=$SECONDS
    while ! test -f "$client/$1"; do
        kill -0 "$driver" 2>/dev/null || { wait "$driver" || true; echo "PQ-STACK-FAILED $1"; exit 1; }
        test $((SECONDS-begin)) -lt 600
        sleep "${2:-1}"
    done
}
ready() {
    local begin=$SECONDS main
    until test -n "$(ss -H -ltn "sport = :$1")"; do
        systemctl is-active --quiet "$2"
        test $((SECONDS-begin)) -lt 90
        sleep 1
    done
    check_port "$1"
    main=$(systemctl show -p MainPID --value "$2")
    [[ $main =~ ^[1-9][0-9]*$ ]]
    test "$(stat -c %U "/proc/$main")" = "$3"
    [[ $(ss -H -ltnp "sport = :$1") = *"pid=$main,"* ]]
    test "$(systemctl show -p NRestarts --value "$2")" = "${4:-0}"
    if test "$2" = polyloquy; then
        test "$(cat "$state/forum.sqlite.lock")" = "$main"
        test "$(stat -c '%U:%G:%a' "$state")" = polyloquy:polyloquy:700
    fi
    echo "PQ-STACK-LISTEN $2 $1 $main"
}
stop_services() {
    systemctl stop pqproxy.service polyloquy.service
    test "$(systemctl show -p Result --value polyloquy)" = success
    test ! -e "$state/forum.sqlite.lock"
    test -z "$(ss -H -ltn 'sport = :4317 or sport = :8443')"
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
systemd-run --quiet --unit=pqproxy --service-type=exec --uid=pqproxy --gid=pqproxy \
    -p NoNewPrivileges=true -p UMask=0077 -p ProtectSystem=strict -p "ReadWritePaths=$prefix/logs $prefix/temp" \
    "$proxy" -e stderr -p "$prefix/" -c nginx.conf -g 'daemon off;'
ready 8443 pqproxy pqproxy
if test "$resume" = 1; then
    runuser -u pqclient -- env -i HOME="$client" PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
        NODE_EXTRA_CA_CERTS="$run/issuer.crt" node --max-old-space-size=80 --v8-pool-size=1 "$handoff" client
else
touch "$run/online"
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
sync
umount "$state"
trap - EXIT
cold=$(sha256sum "$volume" | cut -d' ' -f1)
echo "PQ-STACK-COLD $cold"
if test "$resume" = 0 && test -f "$handoff"; then
    runuser -u pqclient -- cat "$client/reopen.json" | node "$handoff" seal "$keydisk" "$revision" "$cold"
    touch /run/pq-reboot
fi
