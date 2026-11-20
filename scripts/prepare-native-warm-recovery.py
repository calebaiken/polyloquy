"""Build a separately labeled warm recovery stage from the retained v16 evidence."""
import argparse
import hashlib
import json
import re
from pathlib import Path

V15 = "docs/local/native-bootstrap-v15/"
V16 = "docs/local/native-bootstrap-v16/"
STAGE = "docs/local/native-bootstrap-v17/"
CONTROLLER = "scripts/native-warm-recovery-controller.ps1"
EXTRA = {
    "scripts/native-keycloak-startup.mjs", "scripts/native-keycloak-sql.mjs",
    "scripts/native-warm-tools.ps1", "scripts/native-warm-environment.mjs",
    "tests/native-keycloak-startup.test.mjs", "tests/native-warm-tools.test.ps1",
    "tests/native-warm-environment.test.mjs", "tests/native-warm-control.test.ps1", CONTROLLER,
}
MODE = "TRUSTED_WORKSPACE_CACHE_PRIVATE_ENTRYPOINTS_AND_STATE"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def once(text, old, new, count=1):
    require(text.count(old) == count, "Unrecognized predecessor context: " + old[:80])
    return text.replace(old, new)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def controller(text):
    text = once(text, "native-bootstrap-v16", "native-bootstrap-v17", 3)
    for old, new in [
        ("$Version='v16'", "$Version='v17'"),
        ("$FreezeVersion='v12'", "$FreezeVersion='v13'"),
        ("'admission-v16.json'", "'admission-v17.json'"),
        ("'--recover-owner-sessions',", "'--recover-owner-sessions','--warm-workspace-tools',"),
        ("if($Execute){23}else{20}", "if($Execute){24}else{21}"),
        ("8GB+650756096+96MB", "8GB+192950272+21872640+96MB"),
    ]:
        text = once(text, old, new)
    # The independent parent leases the tools before starting the verifier.
    text = once(text, "$before=@(", """
 $warmKeeper=$null
 $child=$null
 try {
 . (Join-Path $folder 'scripts/native-warm-tools.ps1')
 . (Join-Path $folder 'scripts/native-warm-recovery-controller.ps1')
 $warmKeeper=Open-NativeWarmControl $folder (Join-Path $workspace '.tooling/identity-test')
 $r.warmVendorBefore=$true
 $r.warmPrivateProjectionBytes=$warmKeeper.ProjectionBytes
 $before=@(""".lstrip())
    text = once(text, " foreach($argument in $arguments)", """
 $info.Environment['POLYLOQUY_NATIVE_WARM_CONTROL']=$warmKeeper.Control
 foreach($argument in $arguments)""".lstrip("\n"))
    text = once(text, "$child.Dispose()", "$child.Dispose();$child=$null")
    text = once(text, "\n}\nif($r.childStarted", """
 $r.warmVendorAfter=(Test-NativeWarmToolLease $warmKeeper.Lease)
 } catch {
  $r.result='FAIL_WARM_CONTROLLER'
  $r.warmVendorAfter=$false
 } finally {
  # Let this verifier run its normal bounded teardown before releasing the donor files.
  if($child){
   try{
    $remaining=[Math]::Max(0,([long]$seconds*1000)-$timer.ElapsedMilliseconds)
    if(!$child.HasExited -and !$child.WaitForExit([int]$remaining)){$child.Kill($true);$child.WaitForExit()}
    $r.warmMonitorChildClosed=$child.HasExited
   }catch{$r.result='FAIL_WARM_CLEANUP_UNCONFIRMED';$r.warmMonitorChildClosed=$false}
   finally{$child.Dispose()}
  }
  Close-NativeWarmControl $warmKeeper
 }
}
if($r.childStarted""")
    text = once(text, " if(@($inner.sourceDrift)", """
 if($r.warmVendorAfter -ne $true -or $r.warmVendorBefore -ne $true -or
    $r.warmPrivateProjectionBytes -ne 21872640 -or $inner.toolDistribution -cne '""" + MODE + """'){$r.result='FAIL_WARM_RECEIPT'}
 if(@($inner.sourceDrift)""".lstrip("\n"))
    text = once(text, "  $expected='BOOTSTRAP-OWNER-BEFORE", """
  try {$r.warmProjectionVerified=Test-NativeWarmRunEvidence $inner $warmKeeper.Control}
  catch {$r.warmProjectionVerified=$false}
  if($r.warmProjectionVerified -ne $true){$r.result='FAIL_WARM_PROJECTION_READBACK'}
  $expected='BOOTSTRAP-OWNER-BEFORE""".lstrip("\n"))
    return text


def collect(repo, source, expected, prior_summary_sha):
    previous = V16 + "source-freeze-v12.json"
    raw = (repo / previous).read_bytes()
    require(re.fullmatch(r"[0-9a-f]{64}", expected) and sha(raw) == expected, "Incorrect retained v16 freeze")
    base = json.loads(raw)
    pins = {row["path"]: row["sha256"] for row in base["inputs"]}
    require(len(pins) == 400 and len(base["externalToolsAndArchives"]) == 8610, "Incomplete v16 input set")
    pins[previous] = expected

    # Anchor the terminated cold run before authoring any separate warm result.
    summary_name = V16+"local-terminal-summary.json"
    historical_summary = (repo / summary_name).read_bytes()
    require(re.fullmatch(r"[0-9a-f]{64}", prior_summary_sha) and sha(historical_summary) == prior_summary_sha,
            "Incorrect retained v16 terminal evidence")
    pins[summary_name] = prior_summary_sha
    summary = json.loads(historical_summary)
    require(summary["freezeSha256"] == expected and re.fullmatch(r"native-keycloak-run-[a-f0-9-]{36}", summary["run"]),
            "Historical summary does not identify the v16 fixture")
    for path, digest in [(V16+"admission-v16.json", summary["admissionSha256"]),
                         (V16+"execute-v16.json", summary["executeSha256"]),
                         ("docs/local/"+summary["run"]+"/report.json", summary["innerSha256"])]:
        require(re.fullmatch(r"[a-f0-9]{64}", digest) and sha((repo / path).read_bytes()) == digest,
                "Changed v16 terminal evidence")
        pins[path] = digest

    def prior(name):
        data = (repo / name).read_bytes()
        require(sha(data) == pins[name], "Changed predecessor: " + name)
        return data

    files = {p[len(V15):] for p in pins if p.startswith((V15+"scripts/", V15+"tests/"))} | EXTRA
    verifier = "scripts/verify-native-keycloak.mjs"
    original = prior(V16+verifier).decode()
    observer = original[original.index("    const observer ="):original.index("    const disk = statfsSync(app);")]
    require(V15+"Capacity.exe" in observer, "Expected original pinned capacity reader")
    products = {}
    for path in sorted(files):
        text = (source / path).read_text(encoding="utf-8")
        if path.endswith(".mjs"):
            def dep(match):
                quote, name = match.groups()
                key = "scripts/" + name
                if key in files:
                    prefix = "./" if path.startswith("scripts/") else "../scripts/"
                    return quote+prefix+name+quote
                prior(key)
                return quote+"../../../../"+key+quote
            text = re.sub(r"""(['"])(?:\./|\.\./scripts/)([\w-]+\.mjs)\1""", dep, text)
        if path == "scripts/start-native-keycloak-lab.ps1":
            text = once(text, "$appRoot = Split-Path -Parent $PSScriptRoot",
                        "$appRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))", 2)
        if path == "scripts/native-keycloak-fixture.mjs":
            text = once(text, "'../dist/server/", "'../../../../dist/server/", 4)
        if path == verifier:
            text = once(text, "app = resolve(dirname(fileURLToPath(import.meta.url)), '..')",
                        "app = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')")
            sampler = [line for line in text.splitlines(keepends=True) if line.startswith("    const sample = JSON.parse(await ps(")]
            require(len(sampler) == 1, "Unexpected verifier sampler")
            text = once(text, sampler[0], observer)
            for item in files:
                text = text.replace("'"+item+"'", "'"+STAGE+item+"'")
            token = "const files = ['"+STAGE+verifier+"',"
            text = once(text, token, token+" '"+V15+"Capacity.cs', '"+V15+"Capacity.exe',")
            require("join(app, '"+STAGE+"scripts/start-native-keycloak-lab.ps1')" in text and
                    "join(app,'"+STAGE+"scripts/recover-native-owner.mjs')" in text, "Private phase tools were not rebound")
        products[path] = text.encode()
    products["run-v17.ps1"] = controller(prior(V16+"run-v16.ps1").decode()).encode()
    products["recipe/prepare-native-warm-recovery.py"] = Path(__file__).read_bytes()
    for path, data in products.items():
        require(STAGE+path not in pins, "New stage conflicts with retained inputs")
        pins[STAGE+path] = sha(data)
    result = {**base, "predecessorSha256": expected,
              "scope": "Trusted workspace binary cache with private executable paths, Keycloak and state",
              "inputs": [{"path": k, "sha256": pins[k]} for k in sorted(pins)]}
    return products, (json.dumps(result, indent=2)+"\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--previous-freeze-sha256", required=True)
    parser.add_argument("--previous-terminal-sha256", required=True)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    repo = args.repo.resolve(strict=True)
    products, manifest = collect(repo, Path(__file__).resolve().parents[1], args.previous_freeze_sha256,
                                 args.previous_terminal_sha256)
    if not args.check_only:
        stage = repo / STAGE
        stage.mkdir(exist_ok=False)
        for name, data in {**products, "source-freeze-v13.json": manifest}.items():
            target = stage / name
            target.parent.mkdir(exist_ok=True)
            with target.open("xb") as output:
                output.write(data)
    print(json.dumps({"sha256": sha(manifest), "stagedFiles": len(products), "mode": MODE}))


if __name__ == "__main__":
    main()
