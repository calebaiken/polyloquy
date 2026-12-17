"""Turn the synthetic client's bounded JSON into the service's least-privilege inputs."""
import json
import os
from pathlib import Path
import re
import sys
from uuid import UUID


def inputs(record):
    """Never interpolate arbitrary form values into a systemd environment file."""
    def uid(value):
        if str(UUID(value)) != value:
            raise ValueError("Invalid lab identifier")
        return value

    realm = "polyloquy-e1-"
    client = "polyloquy-device-"
    if not record["realm"].startswith(realm):
        raise ValueError("Unexpected realm")
    issuer = "https://127.0.0.1:18181/realms/" + realm + uid(record["realm"][len(realm):])
    secret = record["secret"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{24,128}", secret):
        raise ValueError("Unexpected introspection secret format")
    devices = record["devices"]
    if (len(devices) != 2 or len({d["id"] for d in devices}) != 2
            or len({d["clientId"] for d in devices}) != 2):
        raise ValueError("Expected two different installations")
    files = {"owner": dict(issuer=issuer, subject=uid(record["owner"]))}
    for name, device in zip(("one", "two"), devices, strict=True):
        if not device["clientId"].startswith(client):
            raise ValueError("Unexpected client prefix")
        files[name] = dict(label="Lab " + name, idpClientId=uid(device["id"]),
                           clientId=client + uid(device["clientId"][len(client):]))
    env = (f"FORUM_OIDC_ISSUER={issuer}\nFORUM_OIDC_AUDIENCE=polyloquy-api\n"
           f"FORUM_OIDC_CLIENT_ID=polyloquy-api\nFORUM_OIDC_CLIENT_SECRET={secret}\n"
           "NODE_EXTRA_CA_CERTS=/run/pqlive/issuer.crt\n")
    return files, env


if __name__ == "__main__":
    root = Path("/run/pqlive")
    if (os.getuid() != 0 or Path("/sys/class/dmi/id/product_serial").read_text().strip() != "PQ-DISPOSABLE-1215"
            or os.listdir("/sys/class/net") != ["lo"] or (root / "guest").read_text().strip() != "PQ-DISPOSABLE-1215"):
        raise SystemExit("Expected the disposable guest")
    os.umask(0o077)
    try:
        data = sys.stdin.buffer.read(4097)
        if len(data) > 4096:
            raise ValueError("Oversized configuration")
        files, env = inputs(json.loads(data))
    except Exception:
        raise SystemExit("Rejected client provisioning inputs") from None
    with (root / "runtime.env").open("x") as f:
        f.write(env)
    for name, contents in files.items():
        with (root / "input" / (name + ".json")).open("x") as f:
            json.dump(contents, f)
