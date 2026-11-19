"""Materialize the additive v15 local recovery rehearsal without running a provider."""
import argparse
import hashlib
import json
import re
from pathlib import Path

PREFIX = "docs/local/native-bootstrap-v15/"
PRIOR = "docs/local/native-bootstrap-v14/"
V14_FREEZE = "0bf18c354bbea2a3224ab68b39a2bed266a8d8a8d9d77496b02aeb23558080f2"
NEW = [
    "scripts/native-owner-recovery-copy.mjs", "scripts/native-owner-recovery-fence.mjs",
    "scripts/native-owner-recovery-provider.mjs", "scripts/native-owner-recovery-rehearsal.mjs",
    "scripts/native-owner-recovery-runtime.ps1", "scripts/native-owner-recovery-command.ps1",
    "scripts/native-owner-sessions.mjs", "scripts/recover-native-owner.mjs",
    "scripts/native-recovery-operator-correspondence.mjs", "tests/native-owner-recovery.test.mjs",
    "tests/native-recovery-operator-correspondence.test.mjs",
]

def require(condition, why):
    if not condition:
        raise ValueError(why)

def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()

def one(text, old, new, expected=1):
    require(text.count(old) == expected, "Unexpected template context: " + old)
    return text.replace(old,new)

def staged_controller(prior):
    s = prior.replace("native-bootstrap-v14", "native-bootstrap-v15")
    for old, new in [("$Version='v14'", "$Version='v15'"), ("$FreezeVersion='v10'", "$FreezeVersion='v11'"),
                     ("'admission-v14.json'", "'admission-v15.json'"),
                     ("$arguments+=@('--bootstrap-retirement')",
                      "$operator = $freeze.recoveryOperator\n"
                      "if (!$operator.root -or !$operator.receiptPath -or $operator.receiptSha256 -cnotmatch '^[a-f0-9]{64}$' -or "
                      "(Get-FileHash -LiteralPath $operator.receiptPath).Hash.ToLowerInvariant() -cne $operator.receiptSha256) {throw 'Missing exact recovery operator receipt'}\n"
                      "$arguments+=@('--bootstrap-retirement','--recover-owner-sessions','--recovery-operator-root',$operator.root,"
                      "'--recovery-operator-receipt',$operator.receiptPath,'--recovery-operator-sha256',$operator.receiptSha256)"),
                     ("if($Execute){16}else{13}", "if($Execute){23}else{20}"),
                     ("BOOTSTRAP-OWNER-AFTER'", "BOOTSTRAP-OWNER-AFTER,OWNER-RECOVERY-AGENCY-FENCED,OWNER-RECOVERY-SESSIONS-REVOKED,OWNER-RECOVERY-OLD-REFRESH-DENIED,OWNER-RECOVERY-AUTHORITY-RETIRED'"),
                     ("if($Execute) {", "if($inner.recoveryOperator.verifiedAtFinish -isnot [bool] -or !$inner.recoveryOperator.verifiedAtFinish -or "
                      "$inner.recoveryOperator.receiptSha256 -cne $operator.receiptSha256 -or $inner.recoveryOperator.sourceRevision -cne $operator.sourceRevision -or "
                      "$inner.recoveryOperator.fingerprint -cne $operator.fingerprint){$r.result='FAIL_OPERATOR_CLOSURE'}\n if($Execute) {")]:
        s = one(s, old, new)
    checks = """
  $fenced=$inner.cases[3].observations
  $sessions=$inner.cases[4].observations
  $denial=$inner.cases[5].observations
  $retired=$inner.cases[6].observations
  if($fenced.revokedDevices -lt 1 -or $fenced.activeDevices -ne 0 -or $fenced.pendingEnrollments -ne 0 -or
     $fenced.epochChanged -isnot [bool] -or !$fenced.epochChanged -or $fenced.matchedStoredOwner -isnot [bool] -or !$fenced.matchedStoredOwner -or
     $sessions.before.userSessions -lt 1 -or $sessions.before.clientSessions -lt 1 -or $sessions.after.userSessions -ne 0 -or $sessions.after.clientSessions -ne 0 -or
     $sessions.offlineTemporaryAdminUsed -isnot [bool] -or !$sessions.offlineTemporaryAdminUsed -or
     $denial.refreshAttempts -ne 1 -or $denial.providerTokenStatuses -isnot [array] -or $denial.providerTokenStatuses.Count -ne 1 -or $denial.providerTokenStatuses[0] -ne 400 -or
     $denial.clientAdmitted -isnot [bool] -or $denial.clientAdmitted -or
     $retired.replacementFactorMfa -cne 'NOT_REHEARSED' -or $retired.factors.realms -ne 1 -or $retired.factors.owners -ne 1 -or
     $retired.factors.originalOtp -ne 1 -or $retired.factors.otherOtp -ne 0 -or $retired.factors.passwords -ne 1){$r.result='FAIL_RECOVERY_OBSERVATIONS'}
"""
    s=one(s,'  $credentials=@(',checks+'  $credentials=@(')
    start="foreach($row in $external){if((Get-FileHash -LiteralPath $row.Name).Hash.ToLowerInvariant() -ne $row.Value){throw 'External binary/archive changed'}}"
    verify="""function Get-ExternalDrift {
 foreach($row in $external){
  try{
   $stream=[IO.File]::OpenRead($row.Name)
   try{$digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()}finally{$stream.Dispose()}
   if($digest -cne $row.Value){$row.Name}
  }catch{$row.Name}
 }
}
if(@(Get-ExternalDrift).Count){throw 'External binary, archive or recovery operator input changed'}"""
    s=one(s,start,verify)
    s=one(s,"$r.sourceDrift=@(","$r.externalDrift=@(Get-ExternalDrift)\nif($r.externalDrift.Count){$r.result='FAIL_EXTERNAL_DRIFT'}\n$r.sourceDrift=@(")
    return one(s,"'BOOTSTRAP_RETIREMENT'","'OWNER_RECOVERY_SESSIONS'",2)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",required=True,type=Path,help="original checkout containing the sealed v14 stage")
    parser.add_argument("--output",required=True,type=Path,help="new stage directory")
    args=parser.parse_args()
    repo=args.repo.resolve(strict=True)
    managed=Path(__file__).resolve().parents[1]
    folder=repo/PRIOR
    prior=folder/"source-freeze-v10.json"
    require(sha(prior)==V14_FREEZE,"v14 freeze mismatch")
    pins={r["path"]:r["sha256"] for r in json.loads(prior.read_bytes())["inputs"]}
    previous={key[len(PRIOR):] for key in pins if key.startswith(PRIOR+"scripts/") or key.startswith(PRIOR+"tests/")}
    paths=previous|set(NEW)
    products={}
    for key in previous|{"Capacity.cs","Capacity.exe","run-v14.ps1"}:
        require(sha(folder/key)==pins[PRIOR+key],"Changed v14 source or observer: "+key)
    for key in ("Capacity.cs","Capacity.exe"):
        products[key]=(folder/key).read_bytes()
    historical=(folder/"scripts/verify-native-keycloak.mjs").read_text(encoding="utf-8")
    observer=historical[historical.index("    const observer ="):historical.index("    const disk = statfsSync(app);")]
    observer=one(observer,PRIOR,PREFIX)
    for key in sorted(paths):
        text=(managed/key).read_text(encoding="utf-8")
        if key.endswith(".mjs"):
            def imports(match):
                quoted,dep=match.group(1),match.group(2)
                target="scripts/"+dep
                if target in paths:
                    return quoted+("./" if key.startswith("scripts/") else "../scripts/")+dep+quoted
                require(target in pins and sha(repo/target)==pins[target],"Unpinned shared module: "+target)
                return quoted+"../../../../"+target+quoted
            text=re.sub(r"""(['"])(?:\./|\.\./scripts/)([A-Za-z0-9_-]+\.mjs)\1""",imports,text)
        if key=="scripts/native-keycloak-fixture.mjs":
            text=one(text,"'../dist/server/","'../../../../dist/server/",4)
        if key=="scripts/start-native-keycloak-lab.ps1":
            text=one(text, "$appRoot = Split-Path -Parent $PSScriptRoot",
                     "$appRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))",2)
        if key=="scripts/verify-native-keycloak.mjs":
            text=one(text,"app = resolve(dirname(fileURLToPath(import.meta.url)), '..')",
                     "app = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')")
            lines=text.splitlines(keepends=True)
            matches=[i for i,line in enumerate(lines) if line.startswith("    const sample = JSON.parse(await ps(")]
            require(len(matches)==1,"Changed capacity sampler")
            lines[matches[0]]=observer
            text="".join(lines)
            for path in sorted(paths):
                text=text.replace("'"+path+"'","'"+PREFIX+path+"'")
            token="'"+PREFIX+"scripts/verify-native-keycloak.mjs'"
            text=one(text, "const files = ["+token+",",
                     "const files = ["+token+", '"+PREFIX+"Capacity.cs', '"+PREFIX+"Capacity.exe',")
            token="'"+PREFIX+"tests/native-bootstrap-retirement.test.mjs'"
            text=one(text,token,token+", '"+PREFIX+"tests/native-keycloak-postgres-archive.test.ps1'")
            require("join(app, '"+PREFIX+"scripts/start-native-keycloak-lab.ps1')" in text and
                    "join(app,'"+PREFIX+"scripts/recover-native-owner.mjs')" in text,"Missing run-bound phase tools")
        products[key]=text.encode("utf-8")
    products["run-v15.ps1"]=staged_controller((folder/"run-v14.ps1").read_text(encoding="utf-8")).encode()
    products["recipe/prepare-native-owner-recovery.py"]=Path(__file__).read_bytes()
    products["freeze.py"]=(managed/"scripts/freeze-native-owner-recovery.py").read_bytes()
    output=args.output.resolve()
    output.mkdir(exist_ok=False)
    for name,data in products.items():
        p=output/name
        p.parent.mkdir(parents=True,exist_ok=True)
        with p.open("xb") as file:
            file.write(data)
    print(json.dumps({k:hashlib.sha256(v).hexdigest() for k,v in sorted(products.items())}))

if __name__=="__main__":
    main()
