"""Offline Debian lab only. Replace one generated field and check two bounded outputs."""
from base64 import b64encode
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys

ROOT = Path("/run/pqlive")
FIELD = "FORUM_OIDC_CLIENT_SECRET="


def credential(env):
    values = [line[len(FIELD):] for line in env.splitlines() if line.startswith(FIELD)]
    if len(values) != 1 or not re.fullmatch("[A-Za-z0-9_-]{24,128}", values[0]):
        raise ValueError("Unexpected credential file")
    return values[0]


def replacement(current, candidate):
    old, new = credential(current), credential(candidate)
    if old == new or current.replace(FIELD + old + "\n", FIELD + new + "\n") != candidate:
        raise ValueError("Expected exactly one credential change")
    return old, new


def scan(stream, secrets, limit):
    tokens = [value.encode("ascii") for value in secrets]
    tokens += [b64encode(b"polyloquy-api:" + token) for token in tokens]
    overlap = max(map(len, tokens)) - 1
    tail, size = b"", 0
    while block := stream.read(65536):
        size += len(block)
        if size > limit or any(token in tail + block for token in tokens):
            raise ValueError("Unsafe output")
        tail = (tail + block)[-overlap:]
    return size


def read_private(file):
    info = file.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
            or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 4096):
        raise ValueError("Unexpected environment permissions")
    return file.read_bytes().decode("ascii")


def run(mode, stream):
    if (os.getuid() != 0 or os.listdir("/sys/class/net") != ["lo"]
            or Path("/sys/class/dmi/id/product_serial").read_text().strip() != "PQ-DISPOSABLE-1215"
            or (ROOT / "guest").read_text().strip() != "PQ-DISPOSABLE-1215"
            or ROOT.resolve() != ROOT or ROOT.stat().st_uid != 0 or ROOT.stat().st_mode & 0o022):
        raise ValueError("Wrong guest")
    os.umask(0o077)
    current, previous = ROOT / "runtime.env", ROOT / "previous.env"
    if mode == "install":
        data = stream.read(4097)
        if len(data) > 4096:
            raise ValueError("Oversized input")
        inputs = runpy.run_path(str(Path(__file__).with_name("stack-config.py")))["inputs"]
        _, env = inputs(json.loads(data))
        replacement(read_private(current), env)
        staged = ROOT / "replacement.env"
        with staged.open("x", encoding="ascii") as f:
            f.write(env)
            f.flush()
            os.fsync(f.fileno())
        # /run is private guest tmpfs. Keep the old value here for the final leak checks.
        os.link(current, previous)
        os.replace(staged, current)
        replacement(read_private(previous), read_private(current))
    else:
        secrets = replacement(read_private(previous), read_private(current))
        if mode == "journal":
            from io import BytesIO
            limit = 8 * 1024 ** 2
            journal = stream.read(limit + 1)
            if journal.count(b"Polyloquy: http://127.0.0.1:4317 (local only)") != 3:
                raise ValueError("Missing service launches")
            scan(BytesIO(journal), secrets, limit)
        elif mode != "volume" or scan(stream, secrets, 64 * 1024 ** 2) != 64 * 1024 ** 2:
            raise ValueError("Incomplete volume")


if __name__ == "__main__":
    try:
        run(sys.argv[1], sys.stdin.buffer)
    except Exception:
        raise SystemExit("Disposable credential rotation or evidence check failed") from None
