"""Run v17's SQL environment assertions with a genuine disposable Python-keeper parent."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import uuid

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent

def child():
    repo=HERE.parents[2]
    archive=repo.parents[1]/".tooling/identity-test"
    archive.mkdir(parents=True)
    ids=runpy.run_path(str(HERE/"identity.py"))
    job=runpy.run_path(str(HERE/"job.py"))
    image,creation=job["process_identity"](os.getpid())
    uid=str(uuid.uuid4())
    control=HERE/("warm-control-"+uid+".json")
    marker=dict(schema=2,mode="TRUSTED_WORKSPACE_TOOLS",archiveRoot=str(archive),keeperPid=os.getpid(),id=uid,
                keeperMode="admission",keeperCreation=creation,keeperImageSha256=ids["digest"](image),
                keeperScriptSha256=ids["digest"](__file__),javaFiles=431,postgresFiles=1588,freezeSha256=sys.argv[2])
    control.write_text(json.dumps(marker))
    node=json.loads((HERE/"source-freeze-v14.json").read_bytes())["node"]
    child_env={k:v for k,v in os.environ.items() if k!="NODE_TEST_CONTEXT"}
    result=subprocess.run([node,str(HERE/"tests/environment-fixture.mjs")],cwd=repo,
                          env={**child_env,"POLYLOQUY_TEST_CONTROL":str(control)},timeout=30)
    return result.returncode

def parent():
    with tempfile.TemporaryDirectory() as temp:
        root=Path(temp).resolve()/"workspace/outputs/sample/docs/local/native-bootstrap-v18"
        (root/"tests").mkdir(parents=True)
        (root/"scripts").mkdir()
        for name in ("identity.py","job.py","scripts/native-warm-environment.mjs","tests/environment-fixture.mjs"):
            shutil.copyfile(HERE/name,root/name)
        shutil.copyfile(__file__,root/"controller.py")
        node=json.loads((HERE/"source-freeze-v14.json").read_bytes())["slimTools"]["node"]["path"]
        data=json.dumps({"node":node}).encode()
        (root/"source-freeze-v14.json").write_bytes(data)
        return subprocess.run([str(Path(sys.executable).resolve()),"-I","-S",str(root/"controller.py"),
                               "admission",hashlib.sha256(data).hexdigest()],timeout=45).returncode

if __name__ == "__main__":
    sys.exit(child() if Path(__file__).name=="controller.py" else parent())
