#!/bin/bash
set -Eeuo pipefail
trap 'echo "PQ-FAILED line $LINENO status $?"' ERR
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$(cat /proc/1/comm)" = systemd
media=$PWD
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin
umask 022
echo "PQ-OS $(cat /etc/debian_version) $(uname -mr) $(systemctl --version | head -1)"
findmnt -n -o FSTYPE /
free -m
df -h /
openssl version
python3 --version
sha256sum --check --strict pins.txt
if ! id polyloquy >/dev/null 2>&1; then
    useradd --system -U -d /var/lib/polyloquy -s /usr/sbin/nologin polyloquy
    useradd --system -U -m -d /var/lib/pqstage -s /usr/sbin/nologin pqstage
    install -d -m 0700 -o polyloquy -g polyloquy /var/lib/polyloquy
    install -d -m 0700 /etc/polyloquy
    install -d -m 0755 /opt/polyloquy/releases
fi
if ! test -e /usr/bin/node; then
    echo 'ab343a1b747c7cbf3630dfd7dbf818c5423fab2eb4f5ad1afc896f6bd121a917  node.tar.xz' | sha256sum --check --strict -
    mkdir /opt/node24
    tar -xJf node.tar.xz --strip-components=1 --no-same-owner -C /opt/node24
    ln -s /opt/node24/bin/node /usr/bin/node
    ln -s /opt/node24/bin/npm /usr/bin/npm
fi
node_version=$(node --version)
npm_version=$(npm --version)
echo "PQ-NODE $node_version $npm_version"
test "$node_version" = v24.17.0
test "$npm_version" = 11.13.0
if ! test -d /var/lib/pqstage/cache; then
    runuser -u pqstage -- tar --no-same-owner -C /var/lib/pqstage -xf packages.tar
fi
while read -r hash file; do
    rev=${file#polyloquy-linux-}
    rev=${rev%.tar.gz}
    dest=/opt/polyloquy/releases/$rev
    if test -d "$dest";then continue;fi
    echo "PQ-STAGE $rev"
    stage=$(runuser -u pqstage -- mktemp -d /var/lib/pqstage/tmp.XXXXXX)
    runuser -u pqstage -- cp "$file" "$stage/"
    printf '%s  %s\n' "$hash" "$file" | runuser -u pqstage -- tee "$stage/$file.sha256" >/dev/null
    runuser -u pqstage -- python3 -I -S -B "$media/verify.py" "$stage/$file"
    runuser -u pqstage -- mkdir "$stage/release"
    runuser -u pqstage -- tar --no-same-owner --no-same-permissions -xf "$stage/$file" -C "$stage/release"
    runuser -u pqstage -- bash -ec 'cd "$1/release"; npm ci --offline --cache /var/lib/pqstage/cache --omit=dev --ignore-scripts --no-audit --no-fund --no-progress' -- "$stage"
    mkdir "$dest"
    cp -R "$stage/release/." "$dest/"
    chown -R --no-dereference root:root "$dest"
    chmod -R go-w "$dest"
    echo "PQ-STAGED $rev"
done <pins.txt
echo PQ-PACKAGES-READY
if test -f verify-restore-interruption.mjs; then
    # The final entry in pins.txt is the candidate. Use the private test
    # directory created by the existing recovery exercise, never service data.
    (
        cd "$dest"
        runuser -u polyloquy -- node --max-old-space-size=128 "$media/verify-restore-interruption.mjs"
    )
    echo PQ-INTERRUPTION-CHECKED
elif test -f guest-exercise.sh; then
    bash guest-exercise.sh
else
    echo 'Missing test script' >&2
    exit 1
fi
