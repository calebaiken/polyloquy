"""Materialize one prospective slim controller from a caller-selected, pinned original checkout."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
OLD = "docs/local/native-bootstrap-v17"
NEW = "docs/local/native-bootstrap-v18"
V17 = "ad5990449d7a556187041778332076ae2e24d4bad74cd6721d32937bd83343f9"
BLOCK = "5dba24f40347f3e103a1b7b3f5d0ed9938c7973e1c75ca51ab150c7fe544d1b7"

def sha(data):
    return hashlib.sha256(data).hexdigest()

def one(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Original controller structure changed")
    return text.replace(old, new)

def evidence_block(outer):
    start = outer.index("if($r.childStarted -and $r.result -eq 'PASS'){")
    end = outer.index("$r.externalDrift=@(Get-ExternalDrift)", start)
    block = outer[start:end]
    if sha(block.encode()) != BLOCK:
        raise ValueError("Original security assertions changed")
    return block

def render(repo):
    baseline = repo/OLD/"source-freeze-v13.json"
    if sha(baseline.read_bytes()) != V17:
        raise ValueError("Unsupported v17 predecessor")
    freeze = json.loads(baseline.read_bytes())
    if len(freeze["inputs"]) != 438 or len(freeze["externalToolsAndArchives"]) != 8610:
        raise ValueError("Baseline cardinality differs")
    python = Path(sys.executable).resolve()
    images = freeze["externalToolsAndArchives"]
    fixed = lambda name: next(key for key in images if Path(key).name.lower() == name)
    slim_tools = {name: {"path": path, "sha256": images[path]} for name,path in
                  (("node",fixed("node.exe")), ("pwsh",fixed("pwsh.exe")))}
    for key, path in (("python",python), ("pythonDll",python.with_name("python" + str(sys.version_info.major) +
                                                                       str(sys.version_info.minor) + ".dll"))):
        slim_tools[key] = {"path": str(path), "sha256": sha(path.read_bytes())}
    files = {}
    for row in freeze["inputs"]:
        rel = row["path"]
        if not rel.startswith(OLD+"/"):
            continue
        raw = (repo/rel).read_bytes()
        if sha(raw) != row["sha256"]:
            raise ValueError("v17 material changed")
        dst = rel[len(OLD)+1:]
        if not dst.startswith(("scripts/", "tests/")):
            continue
        data = raw.decode("utf-8-sig").replace("\r\n","\n").replace("native-bootstrap-v17", "native-bootstrap-v18")
        if dst == "scripts/native-warm-environment.mjs":
            data = one(data, "import {basename", "import {spawnSync} from 'node:child_process';\nimport {basename")
            data = one(data, "marker.schema===1&&marker.mode", "marker.schema===2&&marker.mode")
            # Use the fixed interpreter location and helper, verify the live owning process, keep SQL helpers bounded.
            code = ("    const keeper=spawnSync("+json.dumps(str(python))+
                    ",['-I','-S',join(dirname(control),'identity.py'),control,String(expectedPid)],"
                    "{windowsHide:true,timeout:10000,stdio:'ignore'});\n"
                    "    demand(!keeper.error&&keeper.status===0,'WARM_KEEPER_IDENTITY');\n")
            data = one(data, "    return marker;", code+"    return marker;")
        if dst == "scripts/start-native-keycloak-lab.ps1":
            data = one(data, "$warm.schema -ne 1", "$warm.schema -ne 2")
            data = one(data, "$keeper.Name -ine 'pwsh.exe'", "$keeper.ExecutablePath -cne "+ps_quote(str(python)))
            anchor = "!$keeper.CommandLine.Contains('run-v17.ps1')"
            data = one(data, anchor, "$warm.keeperMode -cne 'execute'")
            data = one(data, "        $nativeNode=$parent.ExecutablePath",
                "        & $keeper.ExecutablePath -I -S (Join-Path $controlDir 'identity.py') $control.FullName ([string]$keeper.ProcessId)\n"
                "        if($LASTEXITCODE -ne 0){throw 'Keeper identity verification failed'}\n"
                "        $nativeNode=$parent.ExecutablePath")
        if dst == "tests/native-warm-environment.test.mjs":
            fixture = one(data,"mkdtempSync,mkdirSync","readFileSync,mkdtempSync,mkdirSync")
            fixture = one(fixture,"const workspace=realpathSync(mkdtempSync(join(tmpdir(),'warm-environment-')));",
                          "const workspace=realpathSync(join(process.cwd(),'..','..'));")
            fixture = one(fixture,"join(workspace,'outputs','app')","process.cwd()")
            begin=fixture.index("    const id=randomUUID(),runId=")
            finish=fixture.index("    assert.equal(warmController",begin)
            fixture=fixture[:begin]+("    const file=process.env.POLYLOQUY_TEST_CONTROL,runId=randomUUID();\n"
                                     "    const marker=JSON.parse(readFileSync(file,'utf8'));\n"
                                     "    const {id,keeperPid}=marker;\n")+fixture[finish:]
            files["tests/environment-fixture.mjs"]=fixture.encode()
            data=("import assert from 'node:assert/strict';\nimport test from 'node:test';\n"
                  "import {spawnSync} from 'node:child_process';\nimport {fileURLToPath} from 'node:url';\n"
                  "test('warm SQL environment under the pinned keeper',()=>{\n"
                  "  const result=spawnSync("+json.dumps(str(python))+",['-I','-S',fileURLToPath(new URL('../test_env_keeper.py',import.meta.url))],"
                  "{windowsHide:true,timeout:55000,encoding:'utf8'});\n"
                  "  assert.equal(result.status,0,result.stderr||result.stdout);\n});\n")
        # Keep unmodified copies byte-for-byte, including the original newline representation.
        files[dst] = raw if data == raw.decode("utf-8-sig").replace("\r\n","\n") else data.encode()
    for name in ("controller.py","job.py","identity.py","donor.py","prepare.py","postcheck-head.ps1",
                 "test_controller.py","test_postcheck.py","test_env_keeper.py","test_donor.py"):
        files[name] = (HERE/name).read_bytes()
    outer = (repo/OLD/"run-v17.ps1").read_text("utf-8-sig")
    helper = (repo/OLD/"scripts/native-warm-recovery-controller.ps1").read_text("utf-8-sig")
    helper = helper[helper.index("function Test-NativeWarmRunEvidence"):]
    helper = one(helper, "$marker.keeperPid -eq $PID", "$marker.keeperPid -eq $script:ValidatedSlimKeeperPid")
    tail = ("$answer=@{}\nforeach($key in 'result','innerReportSha256','innerStatus','innerCleanup','warmProjectionVerified')"
            "{if($r.Contains($key)){$answer[$key]=$r[$key]}}\n"
            "$dest=Join-Path $stage ('post-result-'+$ctx.id+'.json')\n"
            "$writer=[IO.File]::Open($dest,'CreateNew','Write','None')\n"
            "try{$bytes=[Text.Encoding]::UTF8.GetBytes(($answer | ConvertTo-Json -Compress));"
            "$writer.Write($bytes,0,$bytes.Length);$writer.Flush($true)}finally{$writer.Dispose()}\n")
    files["postcheck.ps1"] = (files["postcheck-head.ps1"].decode().replace("\r\n","\n")+"\n"+
                              helper+"\n"+evidence_block(outer)+tail).encode()
    freeze["inputs"] += [{"path":OLD+"/source-freeze-v13.json","sha256":V17}] + [
        {"path":NEW+"/"+name, "sha256":sha(raw)} for name,raw in sorted(files.items())]
    freeze["slimPredecessorSha256"] = V17
    freeze["slimTools"] = slim_tools
    freeze["originalPostconditionSha256"] = BLOCK
    freeze["scope"] = "Trusted Windows host, private fixture state, leased workspace tools, lightweight outer"
    files["source-freeze-v14.json"] = (json.dumps(freeze,indent=2)+"\n").encode()
    return files

def ps_quote(text):
    return "'"+text.replace("'","''")+"'"

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path)
    parser.add_argument("--write", action="store_true")
    opts = parser.parse_args()
    repo = opts.repo.resolve(strict=True)
    files = render(repo)
    if opts.write:
        stage = repo/NEW
        stage.mkdir(exist_ok=False)
        for name, raw in files.items():
            target = stage/name
            target.parent.mkdir(exist_ok=True,parents=True)
            with target.open("xb") as out:
                out.write(raw)
            if target.read_bytes() != raw:
                raise OSError("Stage readback failed")
    print(json.dumps({"files":len(files),"freezeSha256":sha(files["source-freeze-v14.json"])}))
