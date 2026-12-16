#!/bin/bash
# Per-run process tests on an independent staged disk, before service setup.
set -Eeuo pipefail
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
test "$(id -u)" = 0
test "$PWD" = /run/pqmedia
test ! -e /etc/systemd/system/polyloquy.service
test ! -e /var/lib/polyloquy/forum.sqlite
media=$PWD
read -r digest file < <(tail -1 pins.txt)
revision=${file#polyloquy-linux-}
revision=${revision%.tar.gz}
[[ $revision =~ ^[0-9a-f]{40}$ ]]
cd "/opt/polyloquy/releases/$revision"
echo "PQ-RESTART-CANDIDATE $revision $digest"
failed=0
for check in verify-cancel-restart.mjs verify-inbox-restart.mjs; do
    echo "PQ-CHECK $check"
    if runuser -u polyloquy -- node --max-old-space-size=128 "$media/$check" --emulated; then
        echo "PQ-CHECKED $check"
    else
        echo "PQ-CHECK-FAILED $check status=$?"
        failed=1
    fi
done
exit "$failed"
