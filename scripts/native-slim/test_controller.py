"""Exercise the slim guard with short-lived disposable processes. No provider is started."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
job=runpy.run_path(str(HERE/"job.py"))
ctl=runpy.run_path(str(HERE/"controller.py"))
identity=runpy.run_path(str(HERE/"identity.py"))
prepare=runpy.run_path(str(HERE/"prepare.py"))
repo=HERE.parents[2] if HERE.name=="native-bootstrap-v18" else HERE.parents[2]/"forum-harness"
PY=str(Path(sys.executable).resolve())

class GuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir=Path(self.tmp.name).resolve()
    def child(self,program,timeout=4,gate=lambda _:None):
        return job["run_owned"]([PY,"-I","-S","-c",program],self.dir,os.environ.copy(),timeout,gate)
    def test_success_counts_bytes_without_persisting_output(self):
        r=self.child("import os;os.write(1,b'x'*1000000);os.write(2,b'y'*128)")
        self.assertEqual((r["exitCode"],r["stdoutBytes"],r["stderrBytes"],r["remainingOwned"],r["residualAtRootExit"]),(0,1000000,128,0,0))
        self.assertEqual(list(self.dir.iterdir()),[])
    def test_refusal_before_first_instruction_and_pid_teardown(self):
        pid=[]
        def refuse(p):
            pid.append(p)
            ctl["gate"](dict(clusterBytes=4096,physicalMiB=768,commitMiB=1535,diskBytes=ctl["DISK"]),True)
        with self.assertRaisesRegex(Exception,"NOT_STARTED_RESOURCE_FLOOR"):
            self.child("open('started','x').close()",gate=refuse)
        self.assertEqual(list(self.dir.iterdir()),[])
        with self.assertRaises((ValueError,OSError)):
            job["process_identity"](pid[0])
    def test_child_error_is_visible_and_terminal(self):
        r=self.child("raise SystemExit(7)")
        self.assertEqual((r["exitCode"],r["timedOut"],r["remainingOwned"]),(7,False,0))
    def test_timeout_kills_root_and_descendant(self):
        r=self.child("import subprocess,sys,time; p=subprocess.Popen([sys.executable,'-I','-S','-c','import time;time.sleep(20)']);open('pid','w').write(str(p.pid));time.sleep(20)",.55)
        self.assertTrue(r["timedOut"])
        self.assertEqual(r["remainingOwned"],0)
        self.assertGreaterEqual(r["jobProcesses"],2)
        with self.assertRaises((ValueError,OSError)):
            job["process_identity"](int((self.dir/"pid").read_text()))
    def test_live_descendant_on_clean_root_exit_is_visible(self):
        r=self.child("import subprocess,sys;p=subprocess.Popen([sys.executable,'-I','-S','-c','import time;time.sleep(20)']);")
        self.assertEqual((r["exitCode"],r["remainingOwned"]),(0,0))
        self.assertGreaterEqual(r["residualAtRootExit"],1)
        self.assertGreaterEqual(r["jobProcesses"],2)
    def test_terminal_digest_rechecks_files_and_absence(self):
        sentinel=self.dir/"input"
        sentinel.write_bytes(b"one")
        sha=ctl["digest"](sentinel)
        self.child("open('input','wb').write(b'two')")
        r={"result":"PASS"}
        ctl["terminal_pins"](r,{sentinel:sha},{self.dir/"missing":sha},sentinel,sha)
        self.assertEqual(r,dict(result="FAIL_TERMINAL_DRIFT",sourceDrift=[str(sentinel)],externalDrift=[str(self.dir/"missing")]))
    def test_durable_claim_exclusive(self):
        p=self.dir/"receipt.json"
        ctl["durable"](p,{"result":"CLAIMED"},True)
        with self.assertRaises(FileExistsError):
            ctl["durable"](p,{"result":"duplicate"},True)
        self.assertEqual(ctl["read"](p),{"result":"CLAIMED"})
        ctl["durable"](p,{"result":"DONE"})
        self.assertEqual(ctl["read"](p),{"result":"DONE"})
    def test_bounds_are_original(self):
        s=job["capacity"](self.dir)
        self.assertGreater(s["physicalMiB"],0)
        self.assertGreater(s["diskBytes"],0)
        for execute,physical,commit,disk in ((True,768,1536,ctl["DISK"]),(False,256,768,0)):
            sample=dict(clusterBytes=4096,physicalMiB=physical,commitMiB=commit,diskBytes=disk)
            ctl["gate"](sample,execute)
            for key in ("physicalMiB","commitMiB","clusterBytes")+(("diskBytes",) if execute else ()):
                with self.subTest(key=key,execute=execute),self.assertRaises(Exception):
                    ctl["gate"](sample|{key:sample[key]-1},execute)
    def test_actual_keeper_identity_and_rejections(self):
        root=self.dir/"workspace/outputs/app/docs/local/native-bootstrap-v18"
        root.mkdir(parents=True)
        for n in ("job.py","identity.py"):
            shutil.copyfile(HERE/n,root/n)
        freeze=root/"source-freeze-v14.json"
        freeze.write_bytes(b'{}')
        sha=ctl["digest"](freeze)
        marker_id=str(uuid.uuid4())
        program = """
import os,runpy,sys,json,uuid
from pathlib import Path
p=Path(__file__).resolve()
j=runpy.run_path(str(p.with_name('job.py')))
i=runpy.run_path(str(p.with_name('identity.py')))
img,created=j['process_identity'](os.getpid())
control=p.with_name('warm-control-MARKER.json')
marker=dict(schema=2,mode='TRUSTED_WORKSPACE_TOOLS',id='MARKER',keeperPid=os.getpid(),
            keeperCreation=created,keeperMode=sys.argv[1],keeperImageSha256=i['digest'](img),
            keeperScriptSha256=i['digest'](p),archiveRoot=str(p.parents[5]/'.tooling/identity-test'),
            javaFiles=431,postgresFiles=1588,freezeSha256=sys.argv[2])
def write(value):
    control.write_text(json.dumps(value))
write(marker)
i['verify'](control,os.getpid())
for change in ({'keeperScriptSha256':'0'*64},{'keeperPid':1},{'keeperCreation':'0'},{'keeperMode':'execute'}):
    write(marker|change)
    try: i['verify'](control,os.getpid())
    except ValueError: continue
    raise RuntimeError('invalid keeper accepted')
"""
        (root/"controller.py").write_text(program.replace("MARKER",marker_id))
        r=subprocess.run([PY,"-I","-S",str(root/"controller.py"),"admission",sha],capture_output=True,timeout=8)
        self.assertEqual(r.returncode,0,r.stderr.decode(errors="replace"))
    def test_frozen_security_block_and_disposable_reports(self):
        frozen=repo/prepare["OLD"]/"run-v17.ps1"
        block=prepare["evidence_block"](frozen.read_text("utf-8-sig"))
        self.assertEqual(hashlib.sha256(block.encode()).hexdigest(),prepare["BLOCK"])
        # Test the actual prospective assertions independently from the parent-identity wrapper.
        local=self.dir/"docs/local"
        name="native-keycloak-run-"+str(uuid.uuid4())
        (local/name).mkdir(parents=True)
        inner={"sourceDrift":[],"sourceUnavailable":[],"compiledDrift":[],"compiledUnavailable":[],
               "binaryDrift":[],"binaryUnavailable":[],"status":"COMPILED_NOT_EXECUTED","scenario":"OWNER_RECOVERY_SESSIONS",
               "cleanup":"NO_PROVIDER_SPAWNED","spawns":[],"dillSha256":"kernel","toolDistribution":"TRUSTED_WORKSPACE_CACHE_PRIVATE_ENTRYPOINTS_AND_STATE",
               "recoveryOperator":{"verifiedAtFinish":True,"receiptSha256":"receipt","sourceRevision":"rev","fingerprint":"fp"}}
        (local/name/"baseline.json").write_text(json.dumps(inner))
        harness=self.dir/"check.ps1"
        harness.write_text("$ErrorActionPreference='Stop'\n"
            "$freeze=@{freshKernelSha256='kernel'};$operator=@{receiptSha256='receipt';sourceRevision='rev';fingerprint='fp'};$Execute=$false\n"
            "foreach($case in @('valid','kernel','drift','operator','projection','execute')){\n"+
            "$dir='docs/local/"+name+"';$inner=Get-Content -Raw ($dir+'/baseline.json')|ConvertFrom-Json;"+
            "$r=@{result='PASS';childStarted=$true;createdRunDirectories=@('"+name+"');warmVendorAfter=$true;"+
            "warmVendorBefore=$true;warmPrivateProjectionBytes=21872640}\n"
            "switch($case){kernel{$inner.dillSha256='other'} drift{$inner.compiledDrift=@('one')} operator{$inner.recoveryOperator.verifiedAtFinish=$false} "
            "projection{$r.warmVendorBefore=$false} execute{$Execute=$true}}\n"
            "$inner|ConvertTo-Json -Depth 5|Set-Content ($dir+'/report.json');try{\n"+block+
            "}catch{if($case -ne 'execute'){throw};$r.result='FAIL_INVALID_EXECUTION'}\n"
            "if(($case -ceq 'valid') -ne ($r.result -ceq 'PASS')){throw 'Receipt mismatch'}}\n")
        pwsh=next(p for p in json.loads((repo/prepare["OLD"]/"source-freeze-v13.json").read_bytes())["externalToolsAndArchives"] if Path(p).name.lower()=="pwsh.exe")
        r=subprocess.run([pwsh,"-NoLogo","-NoProfile","-NonInteractive","-File",str(harness)],cwd=self.dir,capture_output=True,timeout=15)
        self.assertEqual(r.returncode,0,r.stderr.decode(errors="replace"))

if __name__=="__main__":
    unittest.main(verbosity=2)
