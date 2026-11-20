"""Bounded native Windows identity rehearsal. Execute only from the materialized stage."""
from contextlib import ExitStack
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import time
import uuid

sys.dont_write_bytecode = True
STAGE = Path(__file__).resolve().parent
BASE = "ad5990449d7a556187041778332076ae2e24d4bad74cd6721d32937bd83343f9"
OLD = "docs/local/native-bootstrap-v17/source-freeze-v13.json"
KERNEL_RUN = "native-keycloak-run-80f10a06-ebb1-4fce-9f2f-df33b7a7a140"
KERNEL_REPORT = "abea9664820541b29e9d7dcacd9c9ee22749303c54e2e5caf19d5b5524ce1779"
BACKEND_DIR = "enrollment-adapter-build-c0d5eb1b-9ba9-4d17-a0ac-1eae27c9a9f9"
BACKEND_HASH = "a53c94efb44becc6cec0c9899bf09c29f5d3453b9275b96f040f137c8e66f1a2"
DISK = 8*2**30 + 96*2**20 + 192950272 + 21872640
RUN = re.compile(r"native-keycloak-run-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\Z")

class Refusal(Exception):
    """Codes are fixed by the controller; child text and unknown error messages are never persisted."""

def demand(ok, code):
    if not ok:
        raise Refusal(code)

def now():
    return datetime.now(timezone.utc).isoformat()

def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def read(path):
    return json.loads(path.read_bytes())

def durable(path, data, claim=False):
    target = path if claim else path.with_name(path.name+"."+uuid.uuid4().hex+".new")
    with target.open("xb") as stream:
        stream.write((json.dumps(data, indent=2, allow_nan=False)+"\n").encode())
        stream.flush()
        os.fsync(stream.fileno())
    if not claim:
        os.replace(target,path)

def drift(pins):
    changed = []
    for path, expected in pins.items():
        try:
            ok = digest(path) == expected
        except OSError:
            ok = False
        if not ok:
            changed.append(str(path))
    return changed

def terminal_pins(report, sources, externals, freeze_file, sha):
    report["sourceDrift"],report["externalDrift"]=drift(sources),drift(externals)
    try:
        freeze_ok=digest(freeze_file)==sha
    except OSError:
        freeze_ok=False
    if report["sourceDrift"] or report["externalDrift"] or not freeze_ok:
        report["result"]="FAIL_TERMINAL_DRIFT"

def load_manifest(repo, sha):
    path = STAGE/"source-freeze-v14.json"
    demand(digest(path)==sha and digest(repo/OLD)==BASE, "FAIL_FREEZE")
    freeze = read(path)
    old = read(repo/OLD)
    rows = freeze["inputs"]
    sources = {repo/x["path"]:x["sha256"] for x in rows}
    tools = freeze["externalToolsAndArchives"]
    demand(len(rows)==len(sources) and len(rows)>438 and len(old["inputs"])==438 and
           all(sources.get(repo/x["path"])==x["sha256"] for x in old["inputs"]) and
           sources.get(repo/OLD)==BASE and sources.get(STAGE/"controller.py")==digest(__file__) and
           freeze["slimPredecessorSha256"]==BASE and len(tools)==8610 and tools==old["externalToolsAndArchives"] and
           freeze["recoveryOperator"]==old["recoveryOperator"] and freeze["freshKernelSha256"]==old["freshKernelSha256"],
           "FAIL_PREDECESSOR")
    extra = {Path(x["path"]):x["sha256"] for x in freeze["slimTools"].values()}
    demand(freeze["slimTools"]["python"]["path"]==str(Path(sys.executable).resolve()) and
           tools.get(freeze["slimTools"]["node"]["path"])==freeze["slimTools"]["node"]["sha256"] and
           tools.get(freeze["slimTools"]["pwsh"]["path"])==freeze["slimTools"]["pwsh"]["sha256"], "FAIL_IMAGES")
    externals = {Path(path):value for path,value in tools.items()}
    return freeze, sources, externals | extra

def gate(sample, execute):
    demand(sample["clusterBytes"]==4096, "FAIL_CLUSTER")
    demand(sample["physicalMiB"] >= (768 if execute else 256) and
           sample["commitMiB"] >= (1536 if execute else 768) and
           (not execute or sample["diskBytes"]>=DISK), "NOT_STARTED_RESOURCE_FLOOR")

def arguments(repo, freeze, execute):
    workspace = repo.parents[1]
    local = repo/"docs/local"
    op = freeze["recoveryOperator"]
    demand(digest(op["receiptPath"])==op["receiptSha256"],"FAIL_OPERATOR_INPUT")
    args = [freeze["slimTools"]["node"]["path"], "--max-old-space-size="+("192" if execute else "128"),
            "docs/local/native-bootstrap-v18/scripts/verify-native-keycloak.mjs","--flutter-root",str(workspace/".tooling/flutter"),
            "--compiled-run",str(local/KERNEL_RUN),"--compiled-report-sha256",KERNEL_REPORT,
            "--backend-receipt",str(local/BACKEND_DIR/"backend-correspondence-v3.json"),"--backend-receipt-sha256",BACKEND_HASH]
    if execute:
        args += ["--identity-archives",str(workspace/".tooling/identity-test"),"--execute"]
    return args + ["--bootstrap-retirement","--recover-owner-sessions","--warm-workspace-tools",
                   "--recovery-operator-root",op["root"],"--recovery-operator-receipt",op["receiptPath"],
                   "--recovery-operator-sha256",op["receiptSha256"]]

def runs(repo):
    return {p.name for p in (repo/"docs/local").glob("native-keycloak-run-*") if p.is_dir()}

def execute_controller(mode, sha):
    repo = Path.cwd()
    demand(STAGE == repo/"docs/local/native-bootstrap-v18" and mode in ("execute","admission") and
           re.fullmatch(r"[a-f0-9]{64}", sha), "FAIL_INVOCATION")
    path = STAGE/(mode+"-v18.json")
    execute = mode=="execute"
    r = dict(mode=mode, atUtc=now(), result="CLAIMED", sourceFreezeSha256=sha, controllerSha256=digest(__file__),
             childStarted=False, minimumPhysicalMiB=768 if execute else 256, minimumCommitMiB=1536 if execute else 768,
             seconds=1800 if execute else 120, diskFloorBytes=DISK if execute else 0)
    durable(path,r,True)
    sources = externals = None
    try:
        freeze,sources,externals = load_manifest(repo, sha)
        r["sourceDriftBefore"],r["externalDriftBefore"] = drift(sources),drift(externals)
        demand(not r["sourceDriftBefore"] and not r["externalDriftBefore"],"FAIL_INPUT_DRIFT")
        if execute:
            admission = read(STAGE/"admission-v18.json")
            demand(admission["result"]=="PASS" and admission["sourceFreezeSha256"]==sha and
                   admission["terminal"] is True and admission["remainingOwned"]==0 and admission["exitCode"]==0 and
                   admission["timedOut"] is False and not admission["sourceDrift"] and not admission["externalDrift"] and
                   admission["innerStatus"]=="COMPILED_NOT_EXECUTED" and admission["innerCleanup"]=="NO_PROVIDER_SPAWNED",
                   "FAIL_ADMISSION_REQUIRED")
            demand(digest(repo/"docs/local"/admission["createdRunDirectories"][0]/"report.json")==admission["innerReportSha256"],
                   "FAIL_ADMISSION_CHANGED")
        job = runpy.run_path(str(STAGE/"job.py"))
        donor = runpy.run_path(str(STAGE/"donor.py"))
        ident = runpy.run_path(str(STAGE/"identity.py"))
        args = arguments(repo,freeze,execute)
        r["arguments"] = args[1:]
        r["initialCapacity"] = job["capacity"](repo)
        gate(r["initialCapacity"],execute)
        archives=repo.parents[1]/".tooling/identity-test"
        ident_id=str(uuid.uuid4())
        control=STAGE/("warm-control-"+ident_id+".json")
        own_image,created = job["process_identity"](os.getpid())
        marker=dict(schema=2, mode="TRUSTED_WORKSPACE_TOOLS", id=ident_id, keeperPid=os.getpid(), keeperCreation=created,
                    keeperMode=mode, keeperImageSha256=digest(own_image), keeperScriptSha256=digest(__file__),
                    archiveRoot=str(archives), javaFiles=431, postgresFiles=1588, freezeSha256=sha)
        with ExitStack() as keep:
            lease = keep.enter_context(donor["DonorLease"](archives))
            lease.recheck()
            durable(control,marker,True)
            locked = donor["BoundFile"].bind(control, digest(control), keep)
            ident["verify"](control,os.getpid())
            r.update(warmVendorBefore=True,warmPrivateProjectionBytes=lease.private_bytes,keeperPid=os.getpid(),
                     keeperCreation=created,keeperControl=control.name)
            before = runs(repo)
            env = {k:v for k,v in os.environ.items() if k.upper() not in
                   {"NODE_OPTIONS","NODE_PATH","JAVA_TOOL_OPTIONS","_JAVA_OPTIONS","POLYLOQUY_NATIVE_WARM_CONTROL"}}
            env["POLYLOQUY_NATIVE_WARM_CONTROL"]=str(control)
            def before_resume(pid):
                r.update(pid=pid,result="SUSPENDED",immediateCapacity=job["capacity"](repo))
                gate(r["immediateCapacity"],execute)
                durable(path,r)
            def launched():
                r.update(childStarted=True,result="RUNNING",startedAtUtc=now())
                durable(path,r)
            def closed(pid, processes):
                r.update(pid=pid, terminal=True, jobProcesses=processes, remainingOwned=0)
            try:
                r.update(job["run_owned"](args,repo,env,r["seconds"],before_resume,launched,closed))
                r["createdRunDirectories"] = sorted(runs(repo)-before)
                if len(r["createdRunDirectories"])==1 and RUN.fullmatch(r["createdRunDirectories"][0]):
                    inner=repo/"docs/local"/r["createdRunDirectories"][0]/"report.json"
                    st=inner.lstat()
                    demand(st.st_nlink==1 and stat.S_ISREG(st.st_mode) and inner.resolve(strict=True)==inner,
                           "FAIL_INNER_PATH")
                    r.update(innerReportSha256=digest(inner))
                demand(r["exitCode"]==0 and not r["timedOut"] and r["remainingOwned"]==r["residualAtRootExit"]==0,
                       "FAIL_CHILD")
                demand(len(r["createdRunDirectories"])==1 and RUN.fullmatch(r["createdRunDirectories"][0]) and
                       "innerReportSha256" in r,"FAIL_INNER_PATH")
            finally:
                lease.recheck()
                locked.recheck()
                r["warmVendorAfter"]=True
            r["result"]="PASS"
            context=STAGE/("post-"+ident_id+".json")
            result_path=STAGE/("post-result-"+ident_id+".json")
            ctx=dict(id=ident_id,keeperPid=os.getpid(),keeperCreation=created,run=r)
            durable(context,ctx,True)
            donor["BoundFile"].bind(context,digest(context),keep)
            post_args=[freeze["slimTools"]["pwsh"]["path"],"-NoLogo","-NoProfile","-NonInteractive","-File",
                       str(STAGE/"postcheck.ps1"),str(context)]
            post=job["run_owned"](post_args,repo,env,40,lambda _:None)
            r["postJob"]=post
            demand(post["exitCode"]==0 and not post["timedOut"] and post["remainingOwned"]==post["residualAtRootExit"]==0,
                   "FAIL_POSTCHECK_JOB")
            outcome=read(result_path)
            demand(set(outcome)<= {"result","innerReportSha256","innerStatus","innerCleanup","warmProjectionVerified"}
                   and outcome["innerReportSha256"]==r["innerReportSha256"],"FAIL_POSTCHECK_RESULT")
            r.update(outcome)
            locked.recheck()
    except Refusal as exc:
        r["result"]=exc.args[0]
    except BaseException as exc:
        r.update(result="FAIL_CONTROLLER",errorClass=type(exc).__name__)
    finally:
        if sources is not None and externals is not None:
            terminal_pins(r,sources,externals,STAGE/"source-freeze-v14.json",sha)
        r["closedAtUtc"]=now()
        durable(path,r)
    return r

if __name__=="__main__":
    try:
        demand(sys.flags.isolated and sys.flags.no_site and len(sys.argv)==3,"FAIL_INVOCATION")
        receipt=execute_controller(sys.argv[1],sys.argv[2])
        print(json.dumps({k:receipt[k] for k in ("mode","result","childStarted")}))
        sys.exit(0 if receipt["result"]=="PASS" else 1)
    except (OSError, Refusal, ValueError) as e:
        print(json.dumps({"result":"REFUSED","errorClass":type(e).__name__}))
        sys.exit(1)
