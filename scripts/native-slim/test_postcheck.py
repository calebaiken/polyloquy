"""Exercise the generated postcheck as the verified child of an actual temporary test keeper."""
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
import uuid

HERE=Path(__file__).resolve().parent
sys.dont_write_bytecode=True
prepare=runpy.run_path(str(HERE/"prepare.py"))
REPO=HERE.parents[2] if HERE.name=="native-bootstrap-v18" else HERE.parents[2]/"forum-harness"
PY=str(Path(sys.executable).resolve())

HARNESS="""
from contextlib import ExitStack
import json,os,runpy,subprocess,sys,uuid
from pathlib import Path
here=Path(__file__).resolve().parent
repo=here.parents[2]
idn=runpy.run_path(str(here/'identity.py'))
job=runpy.run_path(str(here/'job.py'))
donor=runpy.run_path(str(here/'donor.py'))
def save(path,obj):
    path.write_text(json.dumps(obj),encoding='utf8')
img,created=job['process_identity'](os.getpid())
freeze=json.loads((here/'source-freeze-v14.json').read_bytes())
name=str(uuid.uuid4())
control=here/('warm-control-'+name+'.json')
marker=dict(schema=2,mode='TRUSTED_WORKSPACE_TOOLS',id=name,keeperPid=os.getpid(),keeperMode=sys.argv[1],
            keeperCreation=created,keeperImageSha256=idn['digest'](img),keeperScriptSha256=idn['digest'](__file__),
            archiveRoot=str(repo.parents[1]/'.tooling/identity-test'),javaFiles=431,postgresFiles=1588,freezeSha256=sys.argv[2])
save(control,marker)
inner_dir=repo/'docs/local'/('native-keycloak-run-'+name)
inner_dir.mkdir()
inner=dict(scenario='OWNER_RECOVERY_SESSIONS',status='COMPILED_NOT_EXECUTED',cleanup='NO_PROVIDER_SPAWNED',
           sourceDrift=[],sourceUnavailable=[],compiledDrift=[],compiledUnavailable=[],binaryDrift=[],binaryUnavailable=[],
           dillSha256='test',spawns=[],toolDistribution='TRUSTED_WORKSPACE_CACHE_PRIVATE_ENTRYPOINTS_AND_STATE',
           recoveryOperator=dict(receiptSha256='op',sourceRevision='rev',fingerprint='fp',verifiedAtFinish=True))
save(inner_dir/'report.json',inner)
run=dict(mode=sys.argv[1],childStarted=True,result='PASS',createdRunDirectories=[inner_dir.name],
         warmVendorBefore=True,warmVendorAfter=True,warmPrivateProjectionBytes=21872640)
context=here/('post-'+name+'.json')
meta=dict(id=name,run=run,keeperPid=os.getpid(),keeperCreation=created)
save(context,meta)
cmd=[freeze['slimTools']['pwsh']['path'],'-NoLogo','-NoProfile','-NonInteractive','-File',str(here/'postcheck.ps1'),str(context)]
with ExitStack() as stack:
    held=donor['BoundFile'].bind(control,idn['digest'](control),stack)
    result=job['run_owned'](cmd,repo,os.environ.copy(),20,lambda _:None)
    if result['exitCode'] or result['remainingOwned'] or result['residualAtRootExit']:
        diagnostic=subprocess.run(cmd,cwd=repo,capture_output=True,timeout=20)
        raise RuntimeError('Synthetic postcheck failed: '+diagnostic.stderr.decode(errors='replace')[:1600])
    answer=json.loads((here/('post-result-'+name+'.json')).read_bytes())
    assert answer['result']=='PASS' and answer['innerReportSha256']==idn['digest'](inner_dir/'report.json')
    # Same live keeper and immutable control, contradictory expected PID in a fresh context.
    meta['keeperPid'] += 1
    save(context,meta)
    failed=job['run_owned'](cmd,repo,os.environ.copy(),20,lambda _:None)
    assert failed['exitCode']!=0 and failed['remainingOwned']==0
    held.recheck()
"""

class PostcheckTests(unittest.TestCase):
    def test_generated_postcheck_requires_actual_immediate_parent(self):
        files=prepare["render"](REPO)
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)/"workspace/outputs/sample"
            stage=root/"docs/local/native-bootstrap-v18"
            stage.mkdir(parents=True)
            for name in ("job.py","identity.py","donor.py","postcheck.ps1"):
                (stage/name).write_bytes(files[name])
            source=stage/"controller.py"
            source.write_text(HARNESS,encoding="utf8")
            slim=json.loads(files["source-freeze-v14.json"])["slimTools"]
            freeze=dict(slimTools=slim,freshKernelSha256="test",recoveryOperator=dict(receiptSha256="op",sourceRevision="rev",fingerprint="fp"))
            raw=json.dumps(freeze).encode()
            (stage/"source-freeze-v14.json").write_bytes(raw)
            p=subprocess.run([PY,"-I","-S",str(source),"admission",hashlib.sha256(raw).hexdigest()],
                             cwd=root,capture_output=True,timeout=50)
            self.assertEqual(p.returncode,0,p.stderr.decode(errors="replace"))

if __name__=="__main__":
    unittest.main(verbosity=2)
