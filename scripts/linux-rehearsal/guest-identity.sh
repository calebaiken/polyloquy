#!/bin/bash
# Restore only the synthetic test archive in the isolated PG staging guest.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
test ! -e /etc/systemd/system/polyloquy.service
test ! -e /var/lib/polyloquy/forum.sqlite
test "$(findmnt -no FSTYPE /run)" = tmpfs
test ! -e /run/pqdr
test ! -e /var/lib/pqdr
umask 077
bin=/usr/lib/postgresql/18/bin
data=/var/lib/pqlabpg/data
test "$(cat "$data/PG_VERSION")" = 18
test ! -e "$data/postmaster.pid"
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
echo "PQ-DR-PACKAGE $revision $hash"
modprobe qemu_fw_cfg
install -d -m 0700 /run/pqdr
for part in receipt archive cert key; do
    cat "/sys/firmware/qemu_fw_cfg/by_name/opt/polyloquy.$part/raw" >"/run/pqdr/$part"
    test -s "/run/pqdr/$part"
done
# Only root can read the machine serial. Attest the guard above to the
# unprivileged test process without granting it access to DMI.
test ! -e /run/pqdr-guest
echo PQ-DISPOSABLE-1215 > /run/pqdr-guest
chmod 0444 /run/pqdr-guest
pg() { runuser -u pqlabpg -- "$bin/$1" "${@:2}"; }
started=0
stopdb() {
    if test "$started" = 1; then
        pg pg_ctl -D "$data" -t 90 -m fast -w stop
        started=0
    fi
}
trap stopdb EXIT
pg pg_ctl -D "$data" -l /var/lib/pqlabpg/startup.log -t 90 -w start \
    -o "-h 127.0.0.1 -k /var/lib/pqlabpg -p 15432 -c shared_buffers=16MB -c jit=off -c autovacuum=off"
started=1
listeners=$(ss -H -ltn 'sport = :15432')
test "$(wc -l <<<"$listeners")" = 1
[[ $listeners = *127.0.0.1:15432* ]]
password=$(openssl rand -hex 32)
# Keep disposable role material out of process arguments, disk files and serial output.
pg psql -Xqw -h /var/lib/pqlabpg -p 15432 -d postgres -v ON_ERROR_STOP=1 <<SQL
SET password_encryption='scram-sha-256';
CREATE ROLE pqrestore LOGIN PASSWORD '$password';
CREATE DATABASE pqfirst OWNER pqrestore;
CREATE DATABASE pqsecond OWNER pqrestore;
SQL
printf '127.0.0.1:15432:*:pqrestore:%s\n' "$password" >/run/pqdr/pgpass
unset password
chown polyloquy:polyloquy /run/pqdr/* /run/pqdr
install -d -m 0700 -o polyloquy -g polyloquy /var/lib/pqdr
runuser -u polyloquy -- python3 -I -S -B identity.py guest "$revision"
stopdb
test ! -e "$data/postmaster.pid"
test -z "$(ss -H -ltn 'sport = :15432')"
echo PQ-DR-STOPPED
