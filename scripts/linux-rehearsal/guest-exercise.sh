#!/bin/bash
# Disposable Linux guest only. Never run this on a provisioned agency host.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
export SYSTEMD_PAGER=cat
umask 077
home=/root/pqtest
state=/var/lib/polyloquy
input=/var/lib/pqinputs
fixture=/var/lib/pqfixture
current=/opt/polyloquy/current
old=$(head -1 pins.txt | cut -d' ' -f3 | cut -d- -f3 | cut -d. -f1)
new=$(tail -1 pins.txt | cut -d' ' -f3 | cut -d- -f3 | cut -d. -f1)
[[ $old =~ ^[a-f0-9]{40}$ && $new =~ ^[a-f0-9]{40}$ && $old != "$new" ]]
trap 'echo "PQ-EXERCISE-FAILED line $LINENO status $?"; systemctl show -p ActiveState -p Result -p ExecMainStatus polyloquy pqfixture' ERR

# A staged release can be inherited from the parent disk. Check the selected
# files against the read-only archives on both boots, before testing the API.
python3 -I -S -B - "$old" "$new" <<'CHECKPAYLOAD'
from hashlib import file_digest
from pathlib import Path
import sys
import tarfile

for revision in sys.argv[1:]:
    root = Path("/opt/polyloquy/releases") / revision
    path = Path(f"polyloquy-linux-{revision}.tar.gz")
    assert root.resolve(strict=True) == root
    with path.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    with tarfile.open(path, "r:gz") as archive:
        for member in archive:
            target = root / member.name
            assert member.isfile() and target.is_relative_to(root)
            assert target.resolve(strict=True) == target and target.is_file()
            with archive.extractfile(member) as expected, target.open("rb") as actual:
                assert file_digest(actual, "sha256").digest() == file_digest(expected, "sha256").digest(), member.name
    print("PQ-PAYLOAD", revision, digest)
CHECKPAYLOAD

client() { python3 -I -S -B guest-client.py "$1"; }
operator() {
    test ! -e "$home/$2.json"
    runuser -u polyloquy -- env FORUM_DATA_DIR="$state" /usr/bin/node "$current/dist/server/operator.js" "$1" "$input/$2.json" >"$home/$2.json"
}
select_release() {
    test -f "/opt/polyloquy/releases/$1/dist/server/main.js"
    test -z "$(find "/opt/polyloquy/releases/$1" -xdev ! -type l \( ! -user root -o -perm /022 \) -print -quit)"
    ln -sT "/opt/polyloquy/releases/$1" "$current.next"
    mv -T "$current.next" "$current"
    echo PQ-SELECTED "$1"
}
ready() {
    for n in $(seq 1 120); do
        if test -s /run/pqfixture/tokens; then break;fi
        sleep 1
    done
    test -s /run/pqfixture/tokens
    client ready
    main=$(systemctl show --value -p MainPID polyloquy)
    [[ $main =~ ^[1-9][0-9]*$ ]]
    test "$(cat "$state/forum.sqlite.lock")" = "$main"
    test "$(stat -c '%U:%G:%a' "$state")" = 'polyloquy:polyloquy:700'
    test "$(stat -c '%U:%G:%a' /etc/polyloquy/runtime.env)" = 'root:root:600'
    test "$(stat -c '%U' "/proc/$main")" = polyloquy
    listeners=$(ss -H -ltnp 'sport = :4317')
    test "$(echo "$listeners" | wc -l)" -eq 1
    [[ $listeners == *'127.0.0.1:4317 '* && $listeners == *"pid=$main,"* ]]
    echo "PQ-OWNER pid=$main lock=matched listener=127.0.0.1:4317"
    systemctl show polyloquy -p MemoryCurrent -p MemoryPeak -p TasksCurrent -p NRestarts
}
stop_service() {
    systemctl stop polyloquy
    test "$(systemctl show --value -p Result polyloquy)" = success
    test ! -f "$state/forum.sqlite.lock"
    test -z "$(ss -H -ltn 'sport = :4317')"
    echo PQ-STOP clean
}
setup() {
    test ! -e "$current"
    test ! -e "$state/forum.sqlite"
    test ! -e /etc/systemd/system/polyloquy.service
    install -d -m 0700 "$home"
    useradd --system -U -d "$fixture" -s /usr/sbin/nologin pqfixture
    install -d -m 0700 -o pqfixture -g pqfixture "$fixture"
    install -d -m 0700 -o polyloquy -g polyloquy "$input"
    echo PQ-DISPOSABLE-1215 >/etc/pqlab-marker
    chmod 0644 /etc/pqlab-marker
    client configure
    openssl req -newkey rsa:2048 -noenc -x509 -days 1 -subj '/CN=Test Issuer' -addext 'subjectAltName=IP:127.0.0.1' -keyout "$fixture/issuer.key" -out "$fixture/issuer.crt" 2>/dev/null
    chown pqfixture:pqfixture "$fixture"/{issuer.key,issuer.crt,fixture.json}
    chown polyloquy:polyloquy "$input"/*.json
    install -D -m 0644 "$fixture/issuer.crt" /usr/local/share/ca-certificates/pqfixture.crt
    install -d -m 0755 /opt/pqfixture
    install -m 0644 guest-issuer.mjs /opt/pqfixture/issuer.mjs
    ln -s "/opt/polyloquy/releases/$new/node_modules" /opt/pqfixture/node_modules
    cat >/etc/systemd/system/pqfixture.service <<'UNIT'
[Unit]
Description=Test issuer for the disposable Polyloquy guest
After=network.target
[Service]
Type=exec
User=pqfixture
WorkingDirectory=/var/lib/pqfixture
RuntimeDirectory=pqfixture
RuntimeDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ExecStart=/usr/bin/node /opt/pqfixture/issuer.mjs
[Install]
WantedBy=multi-user.target
UNIT
    chmod 0644 /etc/systemd/system/pqfixture.service
    select_release "$old"
    operator bootstrap-owner owner
    operator enroll-device one
    operator enroll-device two
    echo PQ-ENROLLED
    install -m 0644 "$current/packaging/linux/polyloquy.service" /etc/systemd/system/polyloquy.service
    cmp /etc/systemd/system/polyloquy.service "/opt/polyloquy/releases/$new/packaging/linux/polyloquy.service"
    systemd-analyze verify --man=no /etc/systemd/system/{pqfixture,polyloquy}.service
    systemctl daemon-reload
    systemctl enable --now pqfixture polyloquy
}
checkpoint() {
    local name=$1
    echo "$name" >"$home/status"
    echo "PQ-CHECKPOINT $name"
}
if ! test -d "$home"; then
    setup
    checkpoint installed
fi
phase=$(cat "$home/status")
echo "PQ-PHASE $phase"
if test "$phase" = installed; then
    ready
    echo PQ-COLD-START
    client begin
    # No HTTP client remains attached after the activation process exits.
    sleep 7
    client inspect
    client confirm
    checkpoint completed
    phase=completed
fi
if test "$phase" = completed; then
    ready
    # A second operator must never acquire this live agency's SQLite lock.
    if runuser -u polyloquy -- env FORUM_DATA_DIR="$state" /usr/bin/node "$current/dist/server/operator.js" bootstrap-owner "$input/owner.json" >"$home/second.out" 2>"$home/second.err"; then
        echo "PQ-SECOND-OWNER-UNEXPECTED"
        exit 1
    fi
    test "$(cat "$state/forum.sqlite.lock")" = "$main"
    # The operator CLI deliberately conceals the reason. Check the same
    # exclusive Store constructor separately so another error cannot pass.
    grep -Fq 'Operator action failed.' "$home/second.err"
    runuser -u polyloquy -- node --input-type=module <<'CHECKLOCK'
import { Store } from '/opt/polyloquy/current/dist/server/storage.js';
try {
    const db = new Store('/var/lib/polyloquy/forum.sqlite', true);
    db.close();
    throw new Error('Unexpected second owner');
} catch (error) {
    if (error.message !== 'Database already owned by a live process or an unverifiable lock.') throw error;
}
CHECKLOCK
    test "$(cat "$state/forum.sqlite.lock")" = "$main"
    echo PQ-SECOND-OWNER-REFUSED
    stop_service
    select_release "$new"
    systemctl start polyloquy
    ready
    client confirm
    checkpoint upgraded
    phase=upgraded
fi
if test "$phase" = upgraded; then
    ready
    before=$main
    systemctl kill --kill-whom=main --signal=KILL polyloquy
    sleep 8
    ready
    test "$main" != "$before"
    test "$(systemctl show --value -p NRestarts polyloquy)" -ge 1
    client confirm
    client inspect
    echo "PQ-SUPERVISED-RESTART before=$before after=$main"
    checkpoint crashpassed
    phase=crashpassed
fi
if test "$phase" = crashpassed; then
    stop_service
    select_release "$old"
    systemctl start polyloquy
    ready
    client confirm
    echo PQ-ROLLBACK-OK
    stop_service
    select_release "$new"
    systemctl start polyloquy
    ready
    client confirm
    systemctl is-enabled polyloquy
    cat /proc/sys/kernel/random/boot_id >"$home/first-boot"
    checkpoint reboot
    # Hand off to the NoCloud hook after all files on the seed are closed.
    touch /run/pq-reboot
    exit 0
fi
if test "$phase" = reboot; then
    test "$(cat "$home/first-boot")" != "$(cat /proc/sys/kernel/random/boot_id)"
    test "$(readlink "$current")" = "/opt/polyloquy/releases/$new"
    systemctl is-enabled polyloquy
    systemctl is-active polyloquy
    ready
    client confirm
    client inspect
    echo PQ-BOOT-RECOVERED
    checkpoint backup
    phase=backup
fi
if test "$phase" = backup; then
    ready
    work=/var/lib/pqbackup
    install -d -m 0700 -o polyloquy -g polyloquy "$work" "$work/scratch"
    openssl req -newkey rsa:2048 -noenc -x509 -days 1 -subj '/CN=Lab Backup' -keyout "$home/offline.key" -out "$work/recipient.crt" 2>/dev/null
    chmod 0644 "$work/recipient.crt"
    # All three shipped CLIs must execute even through the release symlink.
    code=0
    runuser -u polyloquy -- node --use-system-ca "$current/scripts/check-private-https.mjs" >"$home/preflight.json" || code=$?
    test "$code" = 1
    grep -Fxq '{"status":"FAIL","stage":"input"}' "$home/preflight.json"
    code=0
    runuser -u polyloquy -- node "$current/scripts/export-native-setup.mjs" 2>"$home/setup.err" || code=$?
    test "$code" = 1
    grep -Fq 'Setup export failed.' "$home/setup.err"
    echo PQ-INVALID-INPUT-REFUSED
    backup=$current/dist/server/agency-backup.js
    runuser -u polyloquy -- node "$backup" capture "$state" "$work/scratch" "$work/recipient.crt" "$work/online" >"$home/capture.json"
    archive=$work/online/agency.cms
    test -s "$home/capture.json" && test -s "$archive" || exit 1
    digest=$(sha256sum "$archive" | cut -d' ' -f1)
    receipt() { python3 -I -S -B -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$home/capture.json" "$1"; }
    test "$(receipt sha256)" = "$digest"
    echo "PQ-ONLINE-BACKUP sha256=$digest"
    stop_service
    test ! -e "$state.previous"
    test ! -e /var/lib/pq-recovered
    node "$backup" restore "$archive" "$digest" "$work/recipient.crt" "$home/offline.key" "$(receipt agencyId)" "$(receipt epoch)" /var/lib/pq-recovered >"$home/restored.json"
    test -s "$home/restored.json" && test -s /var/lib/pq-recovered/forum.sqlite || exit 1
    python3 -I -S -B - "$home/capture.json" "$home/restored.json" <<'CHECKRESTORE'
import json, sys
capture, restored = (json.load(open(path)) for path in sys.argv[1:])
assert capture["agencyId"] == restored["agencyId"]
assert capture["epoch"] == restored["previousEpoch"] != restored["epoch"]
CHECKRESTORE
    mv -T "$state" "$state.previous"
    mv -T /var/lib/pq-recovered "$state"
    chown -R --no-dereference polyloquy:polyloquy "$state"
    chmod 0700 "$state"
    operator enroll-device fresh
    systemctl start polyloquy
    ready
    client confirm
    client inspect
    checkpoint restored
    phase=restored
fi
test "$phase" = restored
stop_service
client inspect
echo PQ-LIFECYCLE-PASS
