#!/bin/bash
# Sourced by the two networkless tests after the lab state is mounted.
test "$run" = /run/pqlive && test "$state" = /var/lib/polyloquy
test "$media" = /run/pqmedia && test "$prefix" = "$run/nginx"
test "$(cat /sys/class/dmi/id/product_serial)" = PQ-DISPOSABLE-1215
test "$(ls /sys/class/net)" = lo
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
start_proxy() {
    systemd-run --quiet --unit=pqproxy --service-type=exec --uid=pqproxy --gid=pqproxy \
        -p NoNewPrivileges=true -p UMask=0077 -p ProtectSystem=strict -p "ReadWritePaths=$prefix/logs $prefix/temp" \
        "${proxy_limits[@]}" "$proxy" -e stderr -p "$prefix/" -c nginx.conf -g 'daemon off;'
    ready 8443 pqproxy pqproxy
}
