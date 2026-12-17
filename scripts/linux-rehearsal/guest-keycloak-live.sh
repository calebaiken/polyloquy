#!/bin/bash
# One fresh overlay of the offline Keycloak build. No keys or restored data come from the host.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
test "$(findmnt -no FSTYPE /run)" = tmpfs
resume=0
if test -f stack-reboot.mjs && test -f /var/lib/pq-reboot.sealed; then
    test -f guest-stack.sh
    test ! -L /var/lib/pq-reboot.sealed
    test "$(stat -c '%U:%G:%a' /var/lib/pq-reboot.sealed)" = root:root:600
    resume=1
else
    test ! -e /etc/systemd/system/polyloquy.service
    test ! -e /var/lib/pqlive
    test ! -e /opt/pqlive
fi
test ! -e /var/lib/polyloquy/forum.sqlite
test ! -e /var/lib/pqdr
test ! -L /var/lib/pqlive
test ! -L /opt/pqlive
test ! -e /run/pqlive
kc=/opt/pqkc/keycloak-26.8.2
test -s "$kc/lib/quarkus/quarkus-application.dat"
bin=/usr/lib/postgresql/18/bin
data=/var/lib/pqlabpg/data
test "$(cat "$data/PG_VERSION")" = 18
test ! -e "$data/postmaster.pid"
test -z "$(ss -H -ltn 'sport = :18181 or sport = :15432')"
trap 'echo "PQ-LIVE-SHELL-FAILED line $LINENO status $?"' ERR
read -r hash file < <(tail -1 pins.txt)
revision=$(cut -d- -f3 <<<"$file" | cut -d. -f1)
[[ $revision =~ ^[0-9a-f]{40}$ ]]
release=/opt/polyloquy/releases/$revision
# Verify every staged file against the archive on the read-only medium.
python3 -I -S -B - "$release" "$file" <<'CHECK'
from hashlib import file_digest
from pathlib import Path
import sys
import tarfile
root = Path(sys.argv[1])
with tarfile.open(sys.argv[2], "r:gz") as archive:
    for entry in archive:
        target = root / entry.name
        assert entry.isfile() and target.is_relative_to(root) and target.resolve(strict=True) == target
        with target.open("rb") as source, archive.extractfile(entry) as reference:
            assert file_digest(source, "sha256").digest() == file_digest(reference, "sha256").digest()
CHECK
echo "PQ-LIVE-PACKAGE $revision $hash"
umask 022
install -d /opt/pqlive/scripts/{support,linux-rehearsal}
for link in dist node_modules; do
    if test "$resume" = 0; then
        ln -sT "$release/$link" "/opt/pqlive/$link"
    fi
    test "$(readlink "/opt/pqlive/$link")" = "$release/$link"
done
install -m 0644 keycloak-profile.mjs /opt/pqlive/scripts/
install -m 0644 identity-forms.mjs /opt/pqlive/scripts/support/
if test -f guest-stack.sh; then
    install -m 0644 guest-stack.mjs stack-api.mjs /opt/pqlive/scripts/linux-rehearsal/
    if test -f guest-queue.sh; then
        install -m 0644 queue-client.mjs /opt/pqlive/scripts/linux-rehearsal/
    fi
else
    install -m 0644 guest-keycloak.mjs /opt/pqlive/scripts/linux-rehearsal/
    install -m 0644 identity-restore.mjs loopback-proxy.mjs /opt/pqlive/scripts/support/
    if test -f recovery-work.mjs; then
        install -m 0644 recovery-work.mjs /opt/pqlive/scripts/support/
        if test -f recovery-service.mjs; then
            install -m 0644 keycloak-retirement-profile.mjs /opt/pqlive/scripts/
            install -m 0644 retirement-lab.mjs /opt/pqlive/scripts/support/
            install -m 0644 recovery-service.mjs stack-api.mjs /opt/pqlive/scripts/linux-rehearsal/
        fi
    fi
fi
cd /opt/pqlive
umask 077
run=/run/pqlive
install -d -m 0755 "$run"
echo PQ-DISPOSABLE-1215 >"$run/guest"
chmod 0444 "$run/guest"
# Leave the issuer and temporary keys off the test evidence disk. The host
# can then read just the cold agency, workspace and ciphertext after shutdown.
if test -f /run/pqmedia/recovery-work.mjs; then
    test "$resume" = 0
    test ! -f /run/pqmedia/guest-stack.sh
    disks=()
    for candidate in /sys/block/vd?; do
        test -r "$candidate/serial" && test "$(cat "$candidate/serial")" = PQ-EMPTY-RECOVERY || continue
        disks+=("$candidate")
    done
    test "${#disks[@]}" = 1
    recovery_disk="/dev/$(basename "${disks[0]}")"
    test -b "$recovery_disk"
    test "$(cat "${disks[0]}/ro")" = 0
    test "$(lsblk -nro TYPE "$recovery_disk")" = disk
    test "$(blockdev --getsize64 "$recovery_disk")" = 67108864
    test -z "$(ls "${disks[0]}/holders")"
    test -z "$(lsblk -nro MOUNTPOINT "$recovery_disk")"
    cmp -s -n 67108864 "$recovery_disk" /dev/zero
    mkdir /var/lib/pqlive
    mkfs.ext4 -q -E nodiscard -L PQRESTORE "$recovery_disk"
    mount -t ext4 -o nosuid,noexec,nodev "$recovery_disk" /var/lib/pqlive
    test "$(findmnt -no SOURCE /var/lib/pqlive)" = "$recovery_disk"
    echo PQ-LIVE-EMPTY
fi
install -d -m 0700 -o polyloquy -g polyloquy /var/lib/pqlive "$run/operator"
openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj /CN=127.0.0.1 \
    -addext 'subjectAltName=IP:127.0.0.1' -keyout "$run/issuer.key" -out "$run/issuer.crt" 2>"$run/cert.log"
chown pqkc:pqkc "$run/issuer.key"
chmod 0444 "$run/issuer.crt"
pg() { runuser -u pqlabpg -- "$bin/$1" "${@:2}"; }
db_started=0
unit=''
stop_issuer() {
    if test -n "$unit"; then
        systemctl stop "$unit"
        test -z "$(ss -H -ltn 'sport = :18181')"
        unit=''
    fi
}
stop_cluster() {
    if test "$db_started" = 1; then
        pg pg_ctl -D "$data" -t 90 -m fast -w stop
        db_started=0
        if test -n "$observer"; then systemctl stop pqpostgres; fi
    fi
}
trap 'stop_issuer; stop_cluster' EXIT
observer=''
issuer_limits=()
proxy_limits=()
finish_observation() {
    if test -n "$observer"; then
        touch "$run/end-observation"
        wait "$observer"
        test -s "$run/resources.jsonl"
        test ! -L "$1/resources.jsonl" && test ! -e "$1/resources.jsonl"
        (set -C; cat "$run/resources.jsonl" >"$1/resources.jsonl")
        echo "PQ-RESOURCES $(sha256sum "$run/resources.jsonl" | cut -d' ' -f1)"
    fi
}
postgres_options="-h 127.0.0.1 -k /var/lib/pqlabpg -p 15432 -c shared_buffers=16MB -c jit=off -c autovacuum=off"
if test -f /run/pqmedia/guest-resources.py; then
    # Isolate the database in its own slice of system.slice. pg_ctl still
    # performs its normal synchronous startup and fast shutdown.
    test "$resume" = 0
    python3 -I -S -B /run/pqmedia/guest-resources.py &
    observer=$!
    begin=$SECONDS
    until test -e "$run/observing"; do
        kill -0 "$observer"
        test $((SECONDS-begin)) -lt 15
        sleep 0.1
    done
    install -d /run/systemd/system/polyloquy.service.d
    printf '%s\n' '[Service]' MemoryMax=224M TasksMax=64 CPUQuota=90% >/run/systemd/system/polyloquy.service.d/lab.conf
    issuer_limits=(-p MemoryMax=512M -p TasksMax=128 -p CPUQuota=100%)
    proxy_limits=(-p MemoryMax=48M -p TasksMax=16 -p CPUQuota=100%)
    systemd-run --quiet --unit=pqpostgres --uid=pqlabpg --gid=pqlabpg \
        --service-type=oneshot -p RemainAfterExit=yes -p MemoryMax=128M -p TasksMax=64 -p CPUQuota=100% \
        "$bin/pg_ctl" -D "$data" -l /var/lib/pqlabpg/startup.log -t 90 -w start -o "$postgres_options"
else
    pg pg_ctl -D "$data" -l /var/lib/pqlabpg/startup.log -t 90 -w start -o "$postgres_options"
fi
db_started=1
check_port() {
    local listeners
    listeners=$(ss -H -ltn "sport = :$1")
    test "$(wc -l <<<"$listeners")" = 1
    [[ $listeners = *"127.0.0.1:$1 "* ]]
}
check_port 15432
if test "$resume" = 1; then
    # Existing database and clients only. Never invoke the admin bootstrap on resume.
    touch "$run/pqoriginal"
else
password=$(openssl rand -hex 32)
admin=$(openssl rand -hex 32)
pg psql -X -w -q -v ON_ERROR_STOP=1 -h /var/lib/pqlabpg -p 15432 postgres <<SQL
CREATE ROLE pqidentity LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$password';
CREATE DATABASE pqoriginal TEMPLATE template0 OWNER pqidentity;
CREATE DATABASE pqrecovery TEMPLATE template0 OWNER pqidentity;
REVOKE CONNECT ON DATABASE pqoriginal, pqrecovery FROM PUBLIC;
SQL
for database in pqoriginal pqrecovery; do
    printf '127.0.0.1:15432:%s:pqidentity:%s\n' "$database" "$password" >>"$run/operator/pgpass"
done
printf '{"username":"disposable","password":"%s"}\n' "$admin" >"$run/operator/bootstrap.json"
chown polyloquy:polyloquy "$run/operator/"{bootstrap.json,pgpass}
cat >"$run/provider.env" <<ENV
JAVA_OPTS="-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true -Djava.net.preferIPv4Stack=true"
KC_DB=postgres
KC_DB_USERNAME=pqidentity
KC_DB_PASSWORD=$password
KC_DB_POOL_INITIAL_SIZE=1
KC_DB_POOL_MIN_SIZE=1
KC_DB_POOL_MAX_SIZE=3
ENV
printf 'KC_BOOTSTRAP_ADMIN_USERNAME=disposable\nKC_BOOTSTRAP_ADMIN_PASSWORD=%s\n' "$admin" >"$run/bootstrap.env"
unset password admin
fi
issuer_instance=0
start_issuer() {
    local db=$1 bootstrap=() begin=$SECONDS logfile
    test -z "$unit"
    case "$db" in
      pqoriginal) if ! test -f "$run/pqoriginal"; then bootstrap=(-p "EnvironmentFile=$run/bootstrap.env"); fi ;;
      pqrecovery) test -e "$run/stopped" ;;
      *) exit 1 ;;
    esac
    # A stopped transient unit can stay loaded. Never reuse its name or readiness log.
    issuer_instance=$((issuer_instance + 1))
    unit="pq-issuer-$db-$issuer_instance.service"
    logfile="$run/$unit.log"
    test ! -e "$logfile"
    echo "PQ-LIVE-START $db"
    systemd-run --quiet --unit="$unit" --service-type=exec --uid=pqkc --gid=pqkc \
      "${issuer_limits[@]}" -p "EnvironmentFile=$run/provider.env" "${bootstrap[@]}" \
      -p "StandardOutput=append:$logfile" -p StandardError=inherit \
      -p NoNewPrivileges=true -p UMask=0077 -p TimeoutStopSec=120 \
      -p "WorkingDirectory=$kc" \
      --setenv="KC_DB_URL=jdbc:postgresql://127.0.0.1:15432/$db?ApplicationName=pqlive&sslmode=disable" \
      "$kc/bin/kc.sh" start --optimized --http-enabled=false --http-host=127.0.0.1 --https-port=18181 \
      --hostname=https://127.0.0.1:18181 --https-certificate-file="$run/issuer.crt" \
      --https-certificate-key-file="$run/issuer.key" --cache=local
    until grep -Fq 'Listening on: https://127.0.0.1:18181' "$logfile"; do
        if ! systemctl is-active --quiet "$unit" || (( SECONDS - begin > 1700 )); then
            # Never copy provider messages, arguments or environment into the serial log.
            grep -Eo '(org|java|io)\.[[:alnum:]_.]+(Error|Exception)' "$logfile" | sort -u | head -8 || true
            echo "PQ-LIVE-ISSUER-FAILED $db"
            exit 1
        fi
        sleep 3
    done
    check_port 18181
    echo "PQ-LIVE-READY $db $((SECONDS-begin))"
    touch "$run/$db"
    chmod 0444 "$run/$db"
}

if test -f /run/pqmedia/guest-stack.sh; then
    source /run/pqmedia/guest-stack.sh
    exit 0
fi
start_issuer pqoriginal
runuser -u polyloquy -- env -i HOME=/var/lib/pqlive PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
    NODE_EXTRA_CA_CERTS="$run/issuer.crt" node --max-old-space-size=128 --v8-pool-size=1 \
    scripts/linux-rehearsal/guest-keycloak.mjs &
driver=$!
await_signal() {
    local begin=$SECONDS
    while ! test -f "$run/operator/$1"; do
        kill -0 "$driver" 2>/dev/null || { wait "$driver" || true; echo "PQ-LIVE-DRIVER-FAILED $1"; exit 1; }
        test $((SECONDS-begin)) -lt 1500
        sleep 2
    done
}
await_signal stop
stop_issuer
echo PQ-LIVE-SOURCE-STOPPED
touch "$run/stopped"
await_signal restore
start_issuer pqrecovery
if test -f /run/pqmedia/recovery-service.mjs; then
    state=/var/lib/polyloquy
    prefix=$run/nginx
    media=/run/pqmedia
    test -z "$(ss -H -ltn 'sport = :4317 or sport = :8443')"
    test ! -e /opt/polyloquy/current
    test ! -e /etc/polyloquy/runtime.env
    test -z "$(ls -A "$state")"
    target=/var/lib/pqlive/restored
    test "$(realpath -e "$target")" = "$target"
    test "$(stat -c '%U:%G:%a' "$target")" = polyloquy:polyloquy:700
    test -s "$target/forum.sqlite" && test ! -L "$target/forum.sqlite"
    mount --bind "$target" "$state"
    test "$target/forum.sqlite" -ef "$state/forum.sqlite"
    useradd --system -U -M -d "$prefix" -s /usr/sbin/nologin pqproxy
    source "$media/guest-https.sh"
    trap 'systemctl stop pqproxy.service polyloquy.service 2>/dev/null || true; stop_issuer; stop_cluster' EXIT
    await_signal provision
    runuser -u polyloquy -- cat "$run/operator/config" | python3 -I -S -B "$media/stack-config.py"
    ln -s "$run/runtime.env" /etc/polyloquy/runtime.env
    systemctl start polyloquy
    ready 4317 polyloquy polyloquy
    start_proxy
    touch "$run/online"
    await_signal offline
    systemctl stop polyloquy
    test "$(systemctl show -p Result --value polyloquy)" = success
    test ! -e "$state/forum.sqlite.lock"
    test -z "$(ss -H -ltn 'sport = :4317')"
    echo PQ-CUTOVER-OFFLINE
    touch "$run/offline"
    await_signal enrolled
    systemctl start polyloquy
    ready 4317 polyloquy polyloquy
    touch "$run/reopened"
    await_signal restart
    if test -f "$media/rotate-secret.py"; then
        runuser -u polyloquy -- cat "$run/operator/next-config" | python3 -I -S -B "$media/rotate-secret.py" install
        echo PQ-CUTOVER-SECRET-REPLACED
    fi
    systemctl restart polyloquy
    ready 4317 polyloquy polyloquy
    touch "$run/restarted"
    wait "$driver"
    stop_services
    test ! -s "$prefix/logs/error.log"
    umount "$state"
    echo PQ-CUTOVER-STOPPED
    trap 'stop_issuer; stop_cluster' EXIT
else
    wait "$driver"
fi
stop_issuer
# Separate peer-authenticated readback after all clients disconnect.
for database in pqoriginal pqrecovery; do
    result=$(pg psql -X -qAtw -v ON_ERROR_STOP=1 -h /var/lib/pqlabpg -p 15432 "$database" <<'SQL'
SELECT
  (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()),
  (SELECT count(*) FROM public.realm WHERE name LIKE 'polyloquy-e1-%'),
  (SELECT count(*) FROM public.credential WHERE type='otp'),
  count(*) FILTER (WHERE c.enabled),
  count(*) FILTER (WHERE NOT c.enabled),
  (SELECT count(*) FROM public.offline_client_session s JOIN public.client k ON k.id=s.client_id
     WHERE NOT k.enabled AND k.client_id LIKE 'polyloquy-device-%')
FROM public.client c WHERE c.client_id LIKE 'polyloquy-device-%';
SQL
)
    echo "PQ-LIVE-SQL $database $result"
    if test -f /run/pqmedia/recovery-service.mjs; then
        # Hash only public identifiers of installations with exactly one persisted session.
        # The host derives the same list independently from the two SQLite databases.
        bindings=$(pg psql -X -qAtw -v ON_ERROR_STOP=1 -h /var/lib/pqlabpg -p 15432 "$database" <<'SQL' | sha256sum
SELECT c.id, c.client_id
FROM public.client c JOIN public.realm r ON c.realm_id=r.id
WHERE c.client_id LIKE 'polyloquy-device-%' AND c.enabled AND c.public_client
  AND r.name LIKE 'polyloquy-e1-%'
  AND (SELECT count(*) FROM public.offline_client_session s WHERE s.client_id=c.id)=1
ORDER BY c.id COLLATE "C";
SQL
)
        echo "PQ-CUTOVER-BINDINGS $database ${bindings%% *}"
        if test "$database" = pqrecovery; then
            closed=$(pg psql -X -qAtw -v ON_ERROR_STOP=1 -h /var/lib/pqlabpg -p 15432 "$database" <<'SQL'
SELECT count(*), count(*) FILTER (WHERE enabled),
  (SELECT count(*) FROM public.offline_client_session s
    WHERE NOT EXISTS (SELECT 1 FROM public.client k WHERE k.id=s.client_id))
FROM public.client WHERE client_id LIKE 'polyloquy-retirement-%';
SQL
)
            test "$closed" = '1|0|0'
            echo "PQ-CUTOVER-CLOSED $closed"
        fi
    fi
    if test -f /run/pqmedia/recovery-work.mjs; then
        if test "$database" = pqoriginal; then
            test "$result" = '0|1|1|2|0|0'
        elif test -f /run/pqmedia/recovery-service.mjs; then
            test "$result" = '0|1|1|1|0|0'
        else
            test "$result" = '0|1|1|1|2|0'
        fi
    elif test "$database" = pqoriginal; then
        test "$result" = '0|1|1|1|0|0'
    else
        test "$result" = '0|1|1|1|1|0'
    fi
done
stop_cluster
test ! -e "$data/postmaster.pid"
test -z "$(ss -H -ltn 'sport = :18181 or sport = :15432')"
echo PQ-LIVE-STOPPED
if test -n "${recovery_disk:-}"; then
    finish_observation /var/lib/pqlive
    sync
    umount /var/lib/pqlive
    if test -f /run/pqmedia/rotate-secret.py; then
        journalctl -b -u polyloquy.service -u pqproxy.service --no-pager -o cat |
            python3 -I -S -B "$media/rotate-secret.py" journal
        python3 -I -S -B "$media/rotate-secret.py" volume <"$recovery_disk"
        echo PQ-CUTOVER-SECRET-CHECKED
    fi
    echo "PQ-LIVE-COLD $(sha256sum "$recovery_disk" | cut -d' ' -f1)"
fi
