"""Seal the staged recovery controller, its v14 evidence and the independent operator build."""
import argparse
import hashlib
import json
import re
import runpy
from pathlib import Path, PurePosixPath


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path, digest):
    require(sha(path) == digest, "Evidence differs: " + str(path))
    return json.loads(path.read_bytes())


def child(base, name):
    p = PurePosixPath(name)
    require(isinstance(name, str) and p.as_posix() == name and not p.is_absolute()
            and not any(v in ("", ".", "..") for v in name.split("/"))
            and not any(c in name for c in ":\\\0"), "Invalid evidence path")
    return base / p


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--operator", required=True, type=Path)
    args = parser.parse_args()
    repo, source, operator = (p.resolve(strict=True) for p in (args.repo,args.source,args.operator))
    stage = repo / "docs/local/native-bootstrap-v15"
    previous = repo / "docs/local/native-bootstrap-v14"
    require(Path(__file__).resolve() == stage / "freeze.py", "Use the new staged freeze recipe")
    output = stage / "source-freeze-v11.json"
    require(not output.exists(), "Existing freeze preserved")
    recipe = runpy.run_path(str(stage / "recipe/prepare-native-owner-recovery.py"))
    prior_file = previous / "source-freeze-v10.json"
    previous_freeze = read(prior_file, recipe["V14_FREEZE"])
    repository = {}
    external = {}

    def bind(table, key, path, digest):
        require(re.fullmatch("[a-f0-9]{64}", digest) and sha(path) == digest, "Frozen bytes differ: " + str(path))
        require(key not in table or table[key] == digest, "Conflicting input hash: " + key)
        table[key] = digest

    def relative_pin(path, digest):
        bind(repository,path.relative_to(repo).as_posix(),path,digest)

    def external_pin(path, digest):
        bind(external,str(path),path,digest)

    for item in previous_freeze["inputs"]:
        relative_pin(child(repo,item["path"]),item["sha256"])
    for path,digest in previous_freeze["externalToolsAndArchives"].items():
        external_pin(Path(path),digest)
    require(len(repository) == 349 and len(external) == 9, "Incomplete v14 baseline")
    relative_pin(prior_file, recipe["V14_FREEZE"])
    verdict_file = previous / "local-verdict.json"
    verdict_hash = "59e351f02e24b44552e9d7b7a7df2cb5c6580088bae0e513c7e3eca75db3766c"
    verdict = read(verdict_file, verdict_hash)
    relative_pin(verdict_file,verdict_hash)
    for name, field in [("admission-v14.json","admissionSha256"),("execute-v14.json","outerSha256")]:
        relative_pin(previous / name,verdict[field])
    admission = json.loads((previous / "admission-v14.json").read_bytes())
    require(len(admission["createdRunDirectories"]) == 1 and re.fullmatch(r"native-keycloak-run-[0-9a-f-]{36}",admission["createdRunDirectories"][0]),"Expected v14 admission evidence")
    relative_pin(repo/"docs/local"/admission["createdRunDirectories"][0]/"report.json",admission["innerReportSha256"])
    inner = repo/"docs/local"/("native-keycloak-run-"+verdict["run"])/"report.json"
    relative_pin(inner,verdict["innerSha256"])
    runtime = Path(json.loads(inner.read_bytes())["runtimeRoot"]).resolve(strict=True)
    require(runtime.parent == repo/"docs/local" and re.fullmatch(r"keycloak-postgres-runtime-[0-9a-f-]{36}",runtime.name),"Unexpected retained fixture root")
    relative_pin(runtime/"native-fixture-report.json",verdict["protectedProviderReceiptSha256"])
    relative_pin(runtime/"native-extraction-space.json",verdict["extractionSpaceSha256"])

    prior_scripts = {PurePosixPath(k).relative_to(recipe["PRIOR"]).as_posix() for k in repository
                     if any(k.startswith(recipe["PRIOR"] + d) for d in ("scripts/","tests/"))}
    scripts = prior_scripts | set(recipe["NEW"])
    staged = scripts | {"recipe/prepare-native-owner-recovery.py","freeze.py","Capacity.cs","Capacity.exe","run-v15.ps1"}
    actual = {p.relative_to(stage).as_posix() for p in stage.rglob("*") if p.is_file()}
    require(actual == staged,"Unexpected staged file set: " + str(sorted(actual ^ staged)))
    for name in sorted(staged):
        p = child(stage,name)
        relative_pin(p,sha(p))
    for name in sorted(scripts | {"scripts/prepare-native-owner-recovery.py","scripts/freeze-native-owner-recovery.py"}):
        p = child(source,name)
        external_pin(p,sha(p))

    receipt_file = operator / "docs/local/owner-mfa-recovery-20261119/operator-correspondence.json"
    receipt_digest = "5c434e3b69dcc99a2de43de818b2679e0df021825435ff29ce2cee91026c2576"
    receipt = read(receipt_file,receipt_digest)
    external_pin(receipt_file,receipt_digest)
    require(receipt["sourceRevision"] == "865a565b4e31872871b981e5c40e298bfac956c0"
            and receipt["purpose"] == "stopped-store-owner-mfa-recovery","Independent operator identity differs")
    evidence = {}
    for label in ("compiler","wholeFileTests","dependencies"):
        row = receipt[label]
        p = child(operator,row["path"])
        external_pin(p,row["sha256"])
        evidence[label] = json.loads(p.read_bytes())
    inputs, outputs = (evidence["compiler"][k] for k in ("sourceInputs","outputs"))
    deps = evidence["dependencies"]
    require(len(inputs) == receipt["inputFiles"] and inputs == evidence["wholeFileTests"]["sourceInputs"] and
            len(outputs) == receipt["outputFiles"] and len(deps) == receipt["installedDependencyFiles"],"Incomplete operator closure")
    for table, root in ((inputs,operator),(outputs,operator),(deps,operator/"node_modules")):
        for path,digest in table.items():
            external_pin(child(root,path),digest)
    for name, entry in receipt["entryPoints"].items():
        require(inputs[name] == entry["sourceSha256"] and outputs["dist/"+name.removesuffix(".ts")+".js"] == entry["outputSha256"],"Operator entry point differs")
    node = Path(evidence["compiler"]["args"][0])
    matches = [digest for path,digest in external.items() if Path(path) == node]
    require(matches == [evidence["compiler"]["nodeExeSha256"]], "Independent operator compiler runtime differs")
    product = dict(previous_freeze, scope="Disposable Windows SDK/Keycloak owner-session recovery and stopped-store operator rehearsal",
                   predecessorSha256=recipe["V14_FREEZE"],
                   inputs=[{"path":k,"sha256":v} for k,v in sorted(repository.items())],
                   externalToolsAndArchives=dict(sorted(external.items())),
                   recoveryOperator={"root":str(operator),"receiptPath":str(receipt_file),"receiptSha256":receipt_digest,
                                     "fingerprint":receipt_digest,"sourceRevision":receipt["sourceRevision"],
                                     "sourceFiles":len(inputs),"emittedFiles":len(outputs),"dependencyFiles":len(deps)})
    with output.open("x",encoding="utf-8",newline="\n") as stream:
        json.dump(product,stream,indent=2)
        stream.write("\n")
    print(json.dumps({"repositoryInputs":len(repository),"externalInputs":len(external),"freezeSha256":sha(output)}))


if __name__ == "__main__":
    main()
