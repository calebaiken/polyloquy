#!/bin/bash
# No credentials or provider startup on this offline, single-use staging disk.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
test ! -e /etc/systemd/system/polyloquy.service
test ! -e /var/lib/polyloquy/forum.sqlite
test ! -e /var/lib/pqdr
test ! -e /opt/pqkc
test ! -e /usr/bin/java
test "$(cat /var/lib/pqlabpg/data/PG_VERSION)" = 18
test ! -e /var/lib/pqlabpg/data/postmaster.pid
trap 'echo "PQ-KC-STAGE-FAILED line $LINENO status $?"' ERR
umask 022
sha256sum --check --strict keycloak.sha256
mapfile -t packages < <(awk '$2 ~ /\.deb$/ {print $2}' keycloak.sha256)
test "${#packages[@]}" = 8
export DEBIAN_FRONTEND=noninteractive DPKG_DEB_THREADS_MAX=1
dpkg -i "${packages[@]}"
test -z "$(dpkg --audit)"
java -version
test "$(dpkg-query -W -f='${Version}' openjdk-25-jre-headless)" = '25.0.5+8-1~deb13u1'
useradd --system -U -d /opt/pqkc -m -s /usr/sbin/nologin pqkc
chmod 0700 /opt/pqkc
runuser -u pqkc -- python3 -I -S -B -m zipfile -e keycloak.zip /opt/pqkc
kc=/opt/pqkc/keycloak-26.8.2
chmod 0700 "$kc/bin/kc.sh"
test ! -e "$kc/data/h2"
echo PQ-KC-EXTRACTED
# One vCPU. Use the same bounded heap and compiler tier as the Windows lab.
jvm='-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true'
runuser -u pqkc -- env -i HOME=/opt/pqkc PATH=/usr/bin:/bin LC_ALL=C.UTF-8 JAVA_OPTS="$jvm" \
    "$kc/bin/kc.sh" build --db=postgres
test -s "$kc/lib/quarkus/quarkus-application.dat"
test ! -e "$kc/data/h2"
test ! -e /var/lib/pqlabpg/data/postmaster.pid
test -z "$(ss -H -ltn 'sport = :18181 or sport = :15432')"
echo PQ-KC-STAGED
