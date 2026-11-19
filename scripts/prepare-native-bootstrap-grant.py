"""Stage the Windows same-bearer bootstrap rehearsal in a new output directory."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path


def require(ok, label):
    if not ok:
        raise ValueError(label)


def one(text, old, new, count=1):
    require(text.count(old) == count, "Unexpected source context: " + old)
    return text.replace(old, new)


def content(path):
    return path.read_text(encoding="utf-8")


def digest(blob):
    return sha256(blob).hexdigest()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--historical", type=Path, required=True,
                        help="previously reconstructed v13 reference sources")
    parser.add_argument("--output", type=Path, required=True, help="new staging directory")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    ref = args.historical.resolve(strict=True)
    out = args.output.resolve()
    spec = json.loads((root/"scripts/native-bootstrap-reference/reference.json").read_bytes())
    files = {}
    def staged(name, text):
        files[name] = text.encode("utf-8")
    for name, pin in [("Capacity.exe", spec["observerExeSha256"]), ("Capacity.cs", spec["Capacity.cs"]),
                      ("run-v13.ps1", spec["controller.ps1"]), ("scripts/verify-native-keycloak.mjs", spec["verifierSha256"])]:
        exact = (ref/name).read_bytes()
        require(digest(exact) == pin, "Historical source or observer differs: " + name)
        if name.startswith("Capacity."):
            files[name] = exact
    for name in ["scripts/native-bootstrap-retirement.mjs", "scripts/native-bootstrap-grant.mjs", "tests/native-bootstrap-grant.test.mjs",
                 "scripts/postgres-lab.mjs", "scripts/native-keycloak-startup.ps1",
                 "tests/native-bootstrap-retirement.test.mjs", "tests/native-keycloak-extraction-space.test.ps1",
                 "tests/native-keycloak-postgres-archive.test.ps1"]:
        staged(name, content(root/name))
    fixture = content(root/"scripts/native-keycloak-fixture.mjs")
    for dep in ["keycloak-profile", "export-native-setup", "native-keycloak-sql", "native-keycloak-forms"]:
        fixture = one(fixture, "'./"+dep+".mjs'", "'../../../../scripts/"+dep+".mjs'")
    staged("scripts/native-keycloak-fixture.mjs", one(fixture, "'../dist/server/", "'../../../../dist/server/", 4))
    launcher = content(root/"scripts/start-native-keycloak-lab.ps1")
    launcher = one(launcher, "$appRoot = Split-Path -Parent $PSScriptRoot",
                   "$appRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))", 2)
    staged("scripts/start-native-keycloak-lab.ps1", launcher)
    verifier = content(ref/"scripts/verify-native-keycloak.mjs").replace("native-bootstrap-v13/", "native-bootstrap-v14/")
    verifier = one(verifier, "'scripts/native-keycloak-startup.ps1'", "'docs/local/native-bootstrap-v14/scripts/native-keycloak-startup.ps1'")
    after = "'docs/local/native-bootstrap-v14/tests/native-bootstrap-retirement.test.mjs'"
    verifier = one(verifier, after, after + ", 'docs/local/native-bootstrap-v14/tests/native-keycloak-postgres-archive.test.ps1'")
    managed = content(root/"scripts/verify-native-keycloak.mjs")
    begin = managed.index("    files.push('scripts/native-bootstrap-grant.mjs'")
    end = managed.index("    freezeJose('node_modules/jose/dist/webapi');", begin) + len("    freezeJose('node_modules/jose/dist/webapi');")
    frozen_grant = managed[begin:end]
    for name in ["scripts/native-bootstrap-grant.mjs","tests/native-bootstrap-grant.test.mjs","tests/native-keycloak-extraction-space.test.ps1"]:
        frozen_grant = one(frozen_grant, "'" + name + "'", "'docs/local/native-bootstrap-v14/" + name + "'")
    verifier = one(verifier, "    function clientSources(dir)", frozen_grant + "\n    function clientSources(dir)")
    staged("scripts/verify-native-keycloak.mjs", verifier)
    controller = content(ref/"run-v13.ps1").replace("native-bootstrap-v13", "native-bootstrap-v14")
    for old,new in [("$Version='v13'", "$Version='v14'"),("$FreezeVersion='v9'","$FreezeVersion='v10'"),
                    ("'admission-v13.json'","'admission-v14.json'"),
                    ("'userInfoAccepted','userInfoSubjectMatches'","'grantSubjectMatches','grantSignatureVerified','grantIssuerVerified','grantAudienceVerified','grantAuthorizedParty','grantFresh','grantAccessHashVerified'"),
                    ("$r.diskGiB -lt 8","($r.diskGiB*1GB) -lt (8GB+650756096+96MB)")]:
        controller = one(controller, old, new)
    staged("run-v14.ps1", controller)
    out.mkdir(exist_ok=False)
    for name,data in files.items():
        path = out/name
        path.parent.mkdir(exist_ok=True,parents=True)
        with path.open("xb") as file:
            file.write(data)
    print(json.dumps({k:digest(v) for k,v in files.items()}, indent=2))


if __name__ == "__main__":
    main()
