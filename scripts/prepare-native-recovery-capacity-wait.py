"""Materialize the v16 capacity-wait overlay on the independently frozen v15 fixture."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

BASE = "cbd10a0716283819370c7945ca096d3b54f3c533"
OLD = "docs/local/native-bootstrap-v15/"
NEW = "docs/local/native-bootstrap-v16/"

def require(condition, why):
    if not condition:
        raise ValueError(why)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def once(text, old, new):
    require(text.count(old) == 1, "Unexpected source correspondence: " + old[:60])
    return text.replace(old, new)

def block(text):
    start = text.index("                            if(state.needsPermit){")
    end = text.index("                                ensure(!existsSync(permitPath)", start)
    return text[start:end]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--previous-freeze-sha256", required=True, help="Independently verified local v15 freeze")
    parser.add_argument("--previous-refusal-sha256", required=True, help="Paired v15 terminal summary")
    parser.add_argument("--retry-refusal-sha256", required=True, help="Paired v15r1 terminal summary")
    parser.add_argument("--check-only", action="store_true", help="Verify correspondence and compute the prospective freeze without writing files")
    args = parser.parse_args()
    repo = args.repo.resolve(strict=True)
    source = Path(__file__).resolve().parents[1]
    output = args.output.resolve()
    require(output.parent == (repo/"docs/local").resolve(strict=True) and not output.exists(), "Fresh local directory required")
    previous_path = OLD + "source-freeze-v11.json"
    historical = (repo/previous_path).read_bytes()
    require(digest(historical) == args.previous_freeze_sha256, "Historical v15 freeze differs")
    freeze = json.loads(historical)
    pins = {item["path"]:item["sha256"] for item in freeze["inputs"]}
    require(len(pins) == 384 and len(freeze["externalToolsAndArchives"]) == 8610, "Incomplete v15 freeze")
    def pin_file(name, pin):
        require(re.fullmatch(r"[a-f0-9]{64}",pin) and digest((repo/name).read_bytes()) == pin and pins.get(name,pin) == pin, "Historical receipt differs")
        pins[name] = pin
    pin_file(previous_path,args.previous_freeze_sha256)
    for suffix,version,summary_hash in [("","v15",args.previous_refusal_sha256),("-r1","v15r1",args.retry_refusal_sha256)]:
        summary_path=OLD+"local-terminal-summary"+suffix+".json"
        pin_file(summary_path,summary_hash)
        summary=json.loads((repo/summary_path).read_bytes())
        require(summary["freezeSha256"]==args.previous_freeze_sha256,"Predecessor freeze differs")
        pin_file(OLD+"admission-"+version+".json",summary["admissionSha256"])
        outer_path=OLD+"execute-"+version+".json"
        pin_file(outer_path,summary["executeSha256"])
        outer=json.loads((repo/outer_path).read_bytes())
        require(outer["terminal"] is True and outer["result"]=="FAIL" and outer["createdRunDirectories"]==[summary["run"]],"Predecessor termination differs")
        pin_file(OLD+"run-"+version+".ps1",outer["controllerSha256"])
        require(re.fullmatch(r"native-keycloak-run-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",summary["run"]) and
                re.fullmatch(r"[a-f0-9]{64}",summary["innerSha256"]),"Invalid predecessor report binding")
        name="docs/local/"+summary["run"]+"/report.json"
        pin_file(name,summary["innerSha256"])
    def prior(name):
        data = (repo/(OLD+name)).read_bytes()
        require(digest(data) == pins[OLD+name], "Unexpected v15 input")
        return data.decode("utf-8")
    relative = "scripts/verify-native-keycloak.mjs"
    normal = (source/relative).read_text(encoding="utf-8")
    baseline = subprocess.check_output(["git","-C",str(source),"show",BASE+":"+relative]).decode().replace("\r\n","\n")
    previous_import = "import {NativeStartupBudget} from './native-keycloak-startup.mjs';"
    new_import = "import {NativeStartupBudget,waitForNativeStartupPermit} from './native-keycloak-startup.mjs';"
    require(once(once(baseline,previous_import,new_import),block(baseline),block(normal)) == normal,
            "The intended startup import and pending-permit block must be the only verifier edits")
    verifier = prior(relative)
    # Preserve other opt-in helpers from the exact historical stage.
    def sibling_import(match):
        module = "scripts/"+match[1]
        require(OLD+module in pins, "Unpinned module in v15 verifier")
        return "'../../native-bootstrap-v15/"+module+"'"
    verifier = re.sub(r"'\./([\w-]+\.mjs)'",sibling_import,verifier)
    verifier = once(verifier,previous_import.replace("'./","'../../../../scripts/"),new_import)
    verifier = once(verifier,block(baseline),block(normal))
    verifier = once(verifier,"'"+OLD+relative+"'","'"+NEW+relative+"'")
    startup = "scripts/native-keycloak-startup.mjs"
    tests = "tests/native-keycloak-startup.test.mjs"
    for name in (startup,tests):
        verifier=once(verifier,"'"+name+"'","'"+NEW+name+"'")
    controller=prior("run-v15.ps1")
    controller=once(once(controller,"$Version='v15'","$Version='v16'"),"$FreezeVersion='v11'","$FreezeVersion='v12'")
    require(controller.count("docs/local/native-bootstrap-v15")==3,"Unexpected controller references")
    controller=once(controller.replace("docs/local/native-bootstrap-v15","docs/local/native-bootstrap-v16"),"'admission-v15.json'","'admission-v16.json'")
    products={relative:verifier.encode(),startup:(source/startup).read_bytes(),tests:(source/tests).read_bytes(),
              "run-v16.ps1":controller.encode(),"recipe/verify-native-keycloak.source.mjs":normal.encode(),
              "recipe/prepare-native-recovery-capacity-wait.py":Path(__file__).read_bytes()}
    for name,data in products.items():
        require(NEW+name not in pins,"New input conflicts")
        pins[NEW+name]=digest(data)
    updated={**freeze,"predecessorSha256":args.previous_freeze_sha256,"scope":"Fresh v15 provider rehearsal with resampling within existing permit freshness",
             "inputs":[{"path":key,"sha256":pins[key]} for key in sorted(pins)]}
    payload=(json.dumps(updated,indent=2)+"\n").encode()
    if not args.check_only:
        output.mkdir()
        for name,data in {**products,"source-freeze-v12.json":payload}.items():
            path=output/name
            path.parent.mkdir(exist_ok=True)
            with path.open("xb") as writer:
                writer.write(data)
    print(json.dumps({"sourceInputs":len(pins),"externalInputs":len(freeze["externalToolsAndArchives"]),"sha256":digest(payload)}))

if __name__ == "__main__":
    main()
