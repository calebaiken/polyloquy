#!/bin/bash
# Only on a fresh overlay of the offline, pre-service staging disk.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
test ! -e /etc/systemd/system/polyloquy.service
test ! -e /var/lib/polyloquy/forum.sqlite
test ! -e /usr/lib/postgresql
test ! -e /usr/share/postgresql
test ! -e /etc/ld.so.conf.d/polyloquy-lab.conf
test ! -e /opt/pqpg
trap 'echo "PQ-PG-FAILED line $LINENO status $?"' ERR
umask 022
sha256sum --check --strict postgres.sha256
# Extract only, without package hooks or automatic cluster creation.
mkdir /opt/pqpg
while read -r hash file; do
    DPKG_DEB_THREADS_MAX=1 dpkg-deb -x "$file" /opt/pqpg
done <postgres.sha256
cp -a /opt/pqpg/usr/lib/postgresql /usr/lib/
cp -a /opt/pqpg/usr/share/postgresql /usr/share/
echo /opt/pqpg/usr/lib/x86_64-linux-gnu >/etc/ld.so.conf.d/polyloquy-lab.conf
ldconfig
bin=/usr/lib/postgresql/18/bin
for tool in postgres initdb pg_ctl psql pg_dump pg_restore; do
    test -x "$bin/$tool" && test ! -L "$bin/$tool" || exit 1
    version=$("$bin/$tool" --version)
    echo "$version"
    [[ $version == *" 18.7 "* ]]
done
test -s /usr/share/postgresql/18/postgres.bki
test ! -e /etc/postgresql/18
modprobe qemu_fw_cfg
test -d /sys/firmware/qemu_fw_cfg/by_name
useradd --system -U -d /var/lib/pqlabpg -m -s /usr/sbin/nologin pqlabpg
chmod 0700 /var/lib/pqlabpg
cd /usr/lib/postgresql/18
runuser -u pqlabpg -- "$bin/initdb" --no-instructions --encoding=UTF8 --locale=C \
    --auth-local=peer --auth-host=scram-sha-256 -D /var/lib/pqlabpg/data \
    --set=jit=off --set=shared_buffers=16MB --set=max_connections=16 --set=autovacuum=off
test "$(cat /var/lib/pqlabpg/data/PG_VERSION)" = 18
test ! -e /var/lib/pqlabpg/data/postmaster.pid
echo PQ-PG-STAGED
