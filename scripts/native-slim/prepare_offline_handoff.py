"""Apply the stopped-provider handoff to the exact v18 slim rehearsal before a new attempt."""
import argparse
import difflib
import hashlib
import json
from pathlib import Path
import re
import subprocess

HERE=Path(__file__).resolve().parent
BASE="c3690b59c17e14e7a19546e37bd0e90fa45f26e2"
V18="b39750cb9ca25ae9f003a8850b6789d5b7addc8d5c489b85d73085533f085cb5"
V17="ad5990449d7a556187041778332076ae2e24d4bad74cd6721d32937bd83343f9"
OLD="docs/local/native-bootstrap-v18"
NEW="docs/local/native-bootstrap-v19"
SRC=("scripts/native-owner-recovery-rehearsal.mjs","scripts/start-native-keycloak-lab.ps1",
     "scripts/verify-native-keycloak.mjs","scripts/recover-native-owner.mjs",
     "scripts/native-owner-recovery-runtime.ps1","scripts/native-owner-recovery-command.ps1")
ADDED=("scripts/native-owner-recovery-permit.mjs","scripts/native-owner-recovery-permit.ps1",
       "tests/native-owner-recovery-permit.test.mjs","tests/native-owner-recovery-permit.test.ps1")
def sha(data):
    return hashlib.sha256(data).hexdigest()

def require(condition, message):
    if not condition:
        raise ValueError(message)

def one(text, old, new):
    require(text.count(old)==1,"Expected exact versioned controller anchor")
    return text.replace(old,new)

def git(repo,*args):
    return subprocess.run(["git","-C",str(repo),*args],check=True,capture_output=True,timeout=15).stdout

def normalize(raw):
    return raw.decode("utf-8-sig").replace("\r\n","\n")

def asset(name):
    locations=[HERE/name]
    if HERE.name=="recipe" and HERE.parent.name=="native-bootstrap-v19":
        locations.extend([HERE.parent/name,HERE.parent/"tests"/name])
    return next(p for p in locations if p.is_file())

def old_artifacts(repo,outer_hash,inner_hash):
    stage=repo/OLD
    outer=stage/"execute-v18.json"
    r=json.loads(outer.read_bytes())
    require(sha(outer.read_bytes())==outer_hash and r["sourceFreezeSha256"]==V18 and
            r["result"]=="FAIL_CHILD" and r["terminal"] is True and r["exitCode"]==1 and
            r["remainingOwned"]==0 and r["warmVendorAfter"] is True and not r["sourceDrift"] and
            not r["externalDrift"] and len(r["createdRunDirectories"])==1 and
            re.fullmatch(r"native-keycloak-run-[a-f0-9-]{36}",r["createdRunDirectories"][0]),"Prior outer differs")
    inner=stage.parent/r["createdRunDirectories"][0]/"report.json"
    i=json.loads(inner.read_bytes())
    require(sha(inner.read_bytes())==r["innerReportSha256"]==inner_hash and
            i["status"]=="NOT_STARTED_RESOURCE_FLOOR" and i["cleanup"]=="OWNED_FIXTURE_CLOSED" and
            i["ownedProcessesClosed"] is True and len(i["credentialCleanup"])==6 and
            all(x["absent"] is True for x in i["credentialCleanup"]) and
            [(x["id"],x["result"]) for x in i["cases"]]==[(k,"PASS") for k in
                ("BOOTSTRAP-OWNER-BEFORE","BOOTSTRAP-ADMIN-RETIRED","BOOTSTRAP-OWNER-AFTER")],"Prior case evidence differs")
    sample=[v for v in i["resources"] if v["stage"]=="provider_offline_recovery"]
    require(len(sample)==1 and sample[0]["commitMiB"]<sample[0]["limits"]["commitMiB"]==1536,"Original capacity refusal differs")
    return {p.relative_to(repo).as_posix():sha(p.read_bytes()) for p in [stage/"source-freeze-v14.json",outer,inner]}

def transfer(old,new,recipient):
    # Exact, contiguous, uniquely located source hunks only; ambiguity requires a new recipe.
    source=old.splitlines(keepends=True)
    changed=new.splitlines(keepends=True)
    target=recipient.splitlines(keepends=True)
    edits=[]
    for op,a,b,x,y in difflib.SequenceMatcher(None,source,changed,autojunk=False).get_opcodes():
        if op=="equal":
            continue
        anchors=[]
        for pairs in [[(3,3)],[(2,2)],[(1,1)],[(3,0),(0,3)],[(2,0),(0,2)],[(1,0),(0,1)],[(0,0)]]:
            # An inserted verifier input list follows lines whose source paths
            # already differ in the staged copy. Require a unique untouched side.
            for left_context,right_context in pairs:
                left,right=max(0,a-left_context),min(len(source),b+right_context)
                needle=source[left:right]
                if not needle:
                    continue
                matches=[i for i in range(len(target)-len(needle)+1) if target[i:i+len(needle)]==needle]
                if len(matches)==1:
                    anchors.append(matches[0]+a-left)
            if anchors:
                break
        require(len(set(anchors))==1,"Could not map a native handoff hunk unambiguously")
        first=anchors[0]
        require(not edits or first>=edits[-1][1],"Overlapping native handoff hunks")
        edits.append((first,first+b-a,changed[x:y]))
    require(edits,"Empty native handoff patch")
    for start,end,lines in reversed(edits):
        target[start:end]=lines
    result="".join(target)
    return result

def stage_text(name,text):
    if name=="prepare.py":
        return text  # v17 evidence_block() is still used by the synthetic regression.
    text=text.replace("native-bootstrap-v18","native-bootstrap-v19").replace("source-freeze-v14.json","source-freeze-v15.json")
    if name=="controller.py":
        text=one(text,'BASE = "'+V17+'"','BASE = "'+V18+'"')
        text=one(text,'OLD = "docs/local/native-bootstrap-v17/source-freeze-v13.json"',
                      'OLD = "docs/local/native-bootstrap-v18/source-freeze-v14.json"')
        text=one(text,'len(rows)>438 and len(old["inputs"])==438','len(rows)>482 and len(old["inputs"])==482')
        text=text.replace('"-v18.json"','"-v19.json"').replace('"admission-v18.json"','"admission-v19.json"')
        text=one(text,'"innerCleanup","warmProjectionVerified"}','"innerCleanup","warmProjectionVerified","offlineHandoffVerified"}')
        text=one(text,'r.update(innerReportSha256=digest(inner))',
                 'r.update(innerReportSha256=digest(inner))\n                    if execute:\n'
                 '                        inspect=runpy.run_path(str(STAGE/"offline_disposition.py"))["check"]\n'
                 '                        try:\n                            r["authorityReadback"]=inspect(repo,inner,r["innerReportSha256"])\n'
                 '                        except (OSError,ValueError,KeyError,TypeError):\n'
                 '                            raise Refusal("FAIL_OFFLINE_AUTHORITY_READBACK")')
    if name=="postcheck.ps1":
        text=one(text,"$answer=@{}",(HERE/"offline-handoff-check.ps1").read_text("utf-8-sig")+"\n$answer=@{}")
        text=one(text,"'innerCleanup','warmProjectionVerified'","'innerCleanup','warmProjectionVerified','offlineHandoffVerified'")
    if name=="test_postcheck.py":
        text=one(text,'files=prepare["render"](REPO)','files={n:(HERE/n).read_bytes() for n in ("job.py","identity.py","donor.py","postcheck.ps1","source-freeze-v15.json")}')
    return text

def render(repo,native,revision,outer_hash,inner_hash):
    require(re.fullmatch(r"[a-f0-9]{40}",revision),"Expected committed native revision")
    git(native,"merge-base","--is-ancestor",BASE,revision)
    stage=repo/OLD
    prior=stage/"source-freeze-v14.json"
    require(sha(prior.read_bytes())==V18,"Unexpected v18 source freeze")
    freeze=json.loads(prior.read_bytes())
    require(len(freeze["inputs"])==482 and len(freeze["externalToolsAndArchives"])==8610,"Original pin set differs")
    evidence=old_artifacts(repo,outer_hash,inner_hash)
    files={}
    for r in freeze["inputs"]:
        if r["path"].startswith(OLD+"/"):
            rel=r["path"][len(OLD)+1:]
            raw=(repo/r["path"]).read_bytes()
            require(sha(raw)==r["sha256"],"Baseline source changed")
            text=normalize(raw)
            updated=stage_text(rel,text)
            files[rel]=raw if updated==text else updated.encode()
    delta_names = set(git(native,"diff","--name-only",BASE,revision,"--","scripts","tests").decode().splitlines())
    require({p for p in delta_names if not p.startswith("scripts/native-slim/")}==set(SRC+ADDED),
            "Native source delta differs from the explicitly reviewed candidate")
    for name in SRC+ADDED:
        raw=git(native,"show",revision+":"+name)
        files["recipe/native-head/"+name]=raw
        if name in SRC:
            base=git(native,"show",BASE+":"+name)
            files["recipe/native-base/"+name]=base
            text=transfer(normalize(base),normalize(raw),normalize(files[name]))
        else:
            text=normalize(raw)
        if name.endswith("verify-native-keycloak.mjs"):
            for new_name in ADDED:
                text=one(text,"'"+new_name+"'","'"+NEW+"/"+new_name+"'")
        files[name]=text.encode()
    files["recipe/prepare_offline_handoff.py"]=Path(__file__).read_bytes()
    files["recipe/offline-handoff-check.ps1"]=(HERE/"offline-handoff-check.ps1").read_bytes()
    files["offline_disposition.py"]=asset("offline_disposition.py").read_bytes()
    files["tests/test_offline_handoff.ps1"]=asset("test_offline_handoff.ps1").read_bytes()
    files["tests/test_offline_disposition.py"]=asset("test_offline_disposition.py").read_bytes()
    freeze["inputs"] += [{"path":k,"sha256":v} for k,v in sorted(evidence.items())]+[
        {"path":NEW+"/"+k,"sha256":sha(v)} for k,v in sorted(files.items())]
    freeze["slimPredecessorSha256"]=V18
    freeze["handoffSource"]={"base":BASE,"revision":revision,"changed":list(SRC+ADDED)}
    freeze["scope"]="Trusted Windows warm fixture, slim keeper, fresh capacity after owned identity shutdown"
    files["source-freeze-v15.json"]=(json.dumps(freeze,indent=2)+"\n").encode()
    return files

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("repo",type=Path);p.add_argument("native",type=Path);p.add_argument("revision")
    p.add_argument("--outer-sha256",required=True);p.add_argument("--inner-sha256",required=True)
    p.add_argument("--write",action="store_true")
    args=p.parse_args()
    repo=args.repo.resolve(strict=True)
    files=render(repo,args.native.resolve(strict=True),args.revision,args.outer_sha256,args.inner_sha256)
    if args.write:
        dest=repo/NEW
        dest.mkdir(exist_ok=False)
        for n,raw in files.items():
            target=dest/n
            target.parent.mkdir(exist_ok=True,parents=True)
            with target.open("xb") as f:f.write(raw)
            require(target.read_bytes()==raw,"Published stage readback differs")
    print(json.dumps({"files":len(files),"freezeSha256":sha(files["source-freeze-v15.json"])}))
