"""Prepare offline NoCloud media for a disposable, networkless Debian VM."""
import argparse
import base64
from contextlib import ExitStack
import hashlib
from io import BytesIO
import json
from pathlib import Path
import runpy
import sys
import tarfile
import tempfile


HERE = Path(__file__).resolve().parent
VERIFY = HERE.parents[1] / "packaging/linux/verify.py"
NODE_SHA = "ab343a1b747c7cbf3630dfd7dbf818c5423fab2eb4f5ad1afc896f6bd121a917"
WHEEL_SHA = "c45d8b18b49a9845e1548c697441632dbd87b29f20ecee819837577f11724a77"
HOOK = """#!/bin/bash
set -eu
test "$(cat /sys/class/dmi/id/product_serial)" = 'PQ-DISPOSABLE-1215'
test "$(ls /sys/class/net)" = lo
exec >/dev/ttyS0 2>&1
echo PQ-BEGIN "$(cat /proc/sys/kernel/random/boot_id)"
# Explicit virtio PCI devices can precede the system drive. Require one
# read-only ISO with our NoCloud label, regardless of enumeration order.
rc=1
media=()
for node in /sys/block/vd?; do
    test -r "$node/ro" && test "$(cat "$node/ro")" = 1 || continue
    device="/dev/$(basename "$node")"
    test "$(blkid -p -s TYPE -o value "$device")" = iso9660 || continue
    test "$(blkid -p -s LABEL -o value "$device")" = CIDATA || continue
    media+=("$device")
done
if test "${#media[@]}" = 1 && mkdir -p /run/pqmedia &&
   mount -t iso9660 -o ro,nodev,nosuid,noexec "${media[0]}" /run/pqmedia; then
    rc=0
    (cd /run/pqmedia && timeout 1400s bash run.sh) || rc=$?
    umount /run/pqmedia || rc=1
else
    echo PQ-MEDIA-REFUSED
fi
sync
action=poweroff
if test "$rc" = 0 && test -f /run/pq-reboot; then
    action=reboot
    echo PQ-REQUEST-REBOOT
else
    echo PQ-END "$rc"
fi
# Give cloud-init a chance to close its socket and release the console.
systemd-run --no-block --unit=pq-lab-finish --property=After=cloud-final.service /usr/bin/systemctl --no-block "$action"
"""


def checked(path, digest):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Digest mismatch for {path.name}")


def npm_packages(cache, digests, output):
    """Never include an npm index, local settings, credentials, or unrelated cache entries."""
    with tarfile.open(fileobj=output, mode="w") as bundle:
        for integrity in sorted(digests):
            algo, value = integrity.split("-", 1)
            raw = base64.b64decode(value, validate=True)
            if algo != "sha512" or len(raw) != 64:
                raise ValueError("Each locked dependency must use SHA-512")
            key = raw.hex()
            relative = Path("_cacache/content-v2/sha512") / key[:2] / key[2:4] / key[4:]
            data = (cache / relative).read_bytes()
            if hashlib.sha512(data).digest() != raw:
                raise ValueError(f"Corrupt npm package {key}")
            member = tarfile.TarInfo("cache/" + relative.as_posix())
            member.size = len(data)
            bundle.addfile(member, BytesIO(data))


def pinned_packages(root, lock, checksum, suffix=""):
    manifest = json.loads((HERE / lock).read_text(encoding="utf-8"))
    files, digests = {}, []
    for package, pin in manifest.items():
        name = package + suffix
        if Path(name).name != name or name in ("", ".", "..", checksum):
            raise ValueError("Unsafe package name")
        path = root / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size != pin["size"]:
            raise ValueError("Unexpected package " + name)
        checked(path, pin["sha256"])
        digests.append(f'{pin["sha256"]}  {name}\n')
        files[name] = path
    files[checksum] = "".join(digests).encode("ascii")
    return files


def make(args):
    if not sys.flags.isolated:
        raise ValueError("Use python -I -S -B to isolate imports")
    checked(args.wheel, WHEEL_SHA)
    checked(args.node, NODE_SHA)
    sys.path.insert(0, str(args.wheel.resolve()))
    import pycdlib

    verify = runpy.run_path(str(VERIFY))["verify"]
    locks, pins, releases = set(), [], {}
    for name, digest in (args.old, args.new):
        path = Path(name)
        if path.name in releases:
            raise ValueError("Supply distinct previous and candidate releases")
        checked(path, digest)
        record = verify(path)
        with tarfile.open(path, "r:gz") as archive:
            lock = json.load(archive.extractfile("package-lock.json"))
            manifest = json.load(archive.extractfile("release.json"))
        if manifest["node"] != "v24.17.0" or manifest["npm"] != "11.13.0":
            raise ValueError("This lab pins Node 24.17.0 and npm 11.13.0")
        locks.update(item["integrity"] for key, item in lock["packages"].items()
                     if key and item.get("dev") is not True)
        pins.append(f"{digest}  {path.name}\n")
        releases[path.name] = path
        print(json.dumps(record))

    # Two emulated JVM starts and a full database restore can exceed the
    # short single-service rehearsal. A new NoCloud instance installs this
    # per-boot script on the clean build overlay. Product timeouts are unchanged.
    instance = ("iid-pq-stack-reboot" if args.stack_reboot else
                "iid-pq-agency-stack" if args.kc_stack else
                "iid-pq-live-keycloak" if args.kc_live else "iid-polyloquy-isolated-01")
    hook = HOOK.replace("timeout 1400s", "timeout 6000s") if args.kc_live or args.kc_stack else HOOK
    cloud = {"disable_root": True, "write_files": [{
        "path": "/var/lib/cloud/scripts/per-boot/95-polyloquy",
        "permissions": "0700", "content": hook,
    }]}
    with ExitStack() as stack:
        packages = stack.enter_context(tempfile.TemporaryFile())
        npm_packages(args.cache, locks, packages)
        files = {
            "meta-data": f"instance-id: {instance}\nlocal-hostname: polyloquy-lab\n".encode(),
            "user-data": ("#cloud-config\n" + json.dumps(cloud) + "\n").encode(),
            "network-config": b"version: 2\nethernets: {}\n",
            "run.sh": (HERE / "run.sh").read_bytes().replace(b"\r\n", b"\n"),
            "stage-dependencies.sh": (HERE / "stage-dependencies.sh").read_bytes().replace(b"\r\n", b"\n"),
            "verify.py": VERIFY.read_bytes().replace(b"\r\n", b"\n"),
            "pins.txt": "".join(pins).encode(),
            "packages.tar": packages,
            "node.tar.xz": args.node,
            **releases,
        }
        if args.stage_only:
            check = HERE.parent / "verify-restore-interruption.mjs"
            files[check.name] = check.read_bytes().replace(b"\r\n", b"\n")
        elif args.kc_live or args.kc_stack:
            files["guest-exercise.sh"] = (HERE / "guest-keycloak-live.sh").read_bytes().replace(b"\r\n", b"\n")
            modules = ["keycloak-profile.mjs", "support/identity-forms.mjs"]
            if args.queue_reconnect:
                modules.extend(("linux-rehearsal/guest-queue.sh", "linux-rehearsal/queue-client.mjs"))
            if args.measure_resources:
                modules.append("linux-rehearsal/guest-resources.py")
            if args.stack_reboot:
                modules.append("linux-rehearsal/stack-reboot.mjs")
            if args.kc_stack or args.recovery_service:
                files.update(pinned_packages(args.kc_stack or args.recovery_service,
                                             "nginx-packages.json", "nginx.sha256", ".deb"))
                modules.extend(("linux-rehearsal/guest-https.sh", "linux-rehearsal/stack-api.mjs",
                                "linux-rehearsal/stack-config.py"))
            if args.kc_stack:
                modules.extend(("linux-rehearsal/guest-stack.sh", "linux-rehearsal/guest-stack.mjs"))
            else:
                modules.extend(("linux-rehearsal/guest-keycloak.mjs", "support/identity-restore.mjs",
                                "support/loopback-proxy.mjs"))
                if args.recovery_work:
                    modules.append("support/recovery-work.mjs")
                if args.rotate_service_secret:
                    modules.append("linux-rehearsal/rotate-secret.py")
                if args.recovery_service:
                    modules.extend(("linux-rehearsal/recovery-service.mjs", "support/retirement-lab.mjs",
                                    "keycloak-retirement-profile.mjs"))
            for module in modules:
                files[Path(module).name] = (HERE.parent / module).read_bytes().replace(b"\r\n", b"\n")
        elif args.kc_stage:
            files.update(pinned_packages(args.kc_stage, "kc26-packages.json", "keycloak.sha256"))
            files["guest-exercise.sh"] = (HERE / "guest-keycloak-stage.sh").read_bytes().replace(b"\r\n", b"\n")
        elif args.pg_stage:
            files.update(pinned_packages(args.pg_stage, "pg18-packages.json", "postgres.sha256", ".deb"))
            files["guest-exercise.sh"] = (HERE / "guest-postgres.sh").read_bytes().replace(b"\r\n", b"\n")
        elif args.identity_only:
            files["guest-exercise.sh"] = (HERE / "guest-identity.sh").read_bytes().replace(b"\r\n", b"\n")
            files["identity.py"] = (HERE / "identity.py").read_bytes().replace(b"\r\n", b"\n")
        elif args.restart_only:
            # run.sh invokes the selected exercise after checking both packages.
            files["guest-exercise.sh"] = (HERE / "guest-restarts.sh").read_bytes().replace(b"\r\n", b"\n")
            for key in ("verify-cancel-restart.mjs", "verify-inbox-restart.mjs"):
                files[key] = (HERE.parent / key).read_bytes().replace(b"\r\n", b"\n")
        else:
            for key in ("guest-exercise.sh", "guest-client.py", "guest-issuer.mjs"):
                files[key] = (HERE / key).read_bytes().replace(b"\r\n", b"\n")
        iso = pycdlib.PyCdlib()
        iso.new(interchange_level=3, vol_ident="CIDATA", rock_ridge="1.09", joliet=3)
        stack.callback(iso.close)
        for index, (key, source) in enumerate(files.items()):
            stream = source
            if isinstance(source, Path):
                stream = stack.enter_context(source.open("rb"))
            elif isinstance(source, bytes):
                stream = stack.enter_context(BytesIO(source))
            size = stream.seek(0, 2)
            stream.seek(0)
            name = f"FILE{index:04d}.DAT"
            iso.add_fp(stream, size, iso_path=f"/{name};1", rr_name=key,
                       joliet_path="/" + (key if len(key) < 64 else name))
        with args.output.open("xb") as dst:
            iso.write_fp(dst)
    print(f"Built {args.output.name} with {len(locks)} verified package archives")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("old", "new"):
        parser.add_argument("--" + arg, nargs=2, metavar=("ARCHIVE", "SHA256"), required=True)
    for arg in ("wheel", "node", "cache", "output"):
        parser.add_argument("--" + arg, type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--stage-only", action="store_true")
    mode.add_argument("--restart-only", action="store_true")
    mode.add_argument("--pg-stage", type=Path, metavar="DEB_DIRECTORY")
    mode.add_argument("--kc-stage", type=Path, metavar="PACKAGE_DIRECTORY")
    mode.add_argument("--kc-live", action="store_true")
    mode.add_argument("--kc-stack", type=Path, metavar="DEB_DIRECTORY")
    mode.add_argument("--identity-only", action="store_true")
    parser.add_argument("--stack-reboot", action="store_true", help="Reopen the same stack on a second boot")
    parser.add_argument("--recovery-work", action="store_true", help="Restore two MFA grants and an in-flight task")
    parser.add_argument("--recovery-service", type=Path, metavar="DEB_DIRECTORY",
                        help="Exercise the restored package through systemd and pinned nginx")
    parser.add_argument("--rotate-service-secret", action="store_true",
                        help="Rotate the disposable introspection credential during service recovery")
    parser.add_argument("--measure-resources", action="store_true",
                        help="Measure a single boot of the supervised stack or rotating recovery under lab limits")
    parser.add_argument("--queue-reconnect", action="store_true",
                        help="Exit both clients and reopen them across repeated queue drains")
    options = parser.parse_args()
    if options.queue_reconnect and not (options.kc_stack and options.measure_resources):
        parser.error("--queue-reconnect requires --kc-stack and --measure-resources")
    if options.measure_resources and (options.stack_reboot or not (options.kc_stack or options.rotate_service_secret)):
        parser.error("--measure-resources requires a single --kc-stack boot or --rotate-service-secret")
    if options.rotate_service_secret and not options.recovery_service:
        parser.error("--rotate-service-secret requires --recovery-service")
    if options.recovery_service and not options.recovery_work:
        parser.error("--recovery-service requires --recovery-work")
    if options.recovery_work and not options.kc_live:
        parser.error("--recovery-work requires --kc-live")
    if options.stack_reboot and not options.kc_stack:
        parser.error("--stack-reboot requires --kc-stack")
    make(options)
