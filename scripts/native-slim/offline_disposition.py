"""Read back the new offline handoff's bounded status and nonsecret journals."""
import hashlib
import json
from pathlib import Path
import re
import stat

def require(ok):
    if not ok:
        raise ValueError("Offline authority evidence differs")

def regular(path, size):
    data=path.lstat()
    require(path.resolve(strict=True)==path and stat.S_ISREG(data.st_mode) and data.st_nlink==1 and
            not data.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and 0 < data.st_size <= size)
    return path.read_bytes()

def directory(path):
    require(path.is_dir() and path.resolve(strict=True)==path and
            not path.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)

def check(repo, inner_path, expected_hash):
    raw=regular(inner_path,2**20)
    require(hashlib.sha256(raw).hexdigest()==expected_hash)
    inner=json.loads(raw)
    disposition=inner.get("recoveryAuthorityDisposition")
    root=inner.get("runtimeRoot")
    if root is None:
        require(not inner.get("cases") and
                (disposition is None or disposition.get("status")=="OFFLINE_AUTHORITY_NEVER_REQUESTED"))
        return {"status":"NO_RUNTIME_EVIDENCE"}
    runtime=Path(root)
    require(runtime.parent==repo/"docs/local" and bool(re.fullmatch(r"keycloak-postgres-runtime-[a-f0-9-]{36}",runtime.name)))
    directory(runtime)
    folder=runtime/"owner-recovery"
    if not folder.exists():
        require(disposition is None or disposition.get("status")=="OFFLINE_AUTHORITY_NEVER_REQUESTED")
        return {"status":"NO_MAINTENANCE_WORKSPACE"}
    directory(folder)
    saved=regular(folder/"authority-disposition.json",8192)
    require(disposition==json.loads(saved))
    fields=("isolatedProcessesClosed","authorityIntent","creationConfirmed","retirementConfirmed")
    require(all(type(disposition[k]) is bool for k in fields))
    status=disposition["status"]
    require(status in ("ABSENT_BY_PROVIDER_READBACK","OFFLINE_AUTHORITY_NEVER_REQUESTED","TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED"))
    proof={"status":status,**{k:disposition[k] for k in fields},"operatorAction":disposition["operatorAction"],
           "journalSha256":hashlib.sha256(saved).hexdigest()}
    require(proof["isolatedProcessesClosed"] is (inner.get("ownedProcessesClosed") is True))
    require(proof["authorityIntent"] is (folder/"temporary-operator.json").exists() and
            proof["creationConfirmed"] is (folder/"offline-admin-created.json").exists() and
            proof["retirementConfirmed"] is any(x["id"]=="OWNER-RECOVERY-AUTHORITY-RETIRED" and
                                                 x["result"]=="PASS" for x in inner.get("cases",[])))
    published=(folder/"offline-permit.json").exists()
    consumed=(folder/"offline-permit-consumed.json").exists()
    stopped=(folder/"stopped-provider.json").exists()
    require(not (published and consumed) and (stopped or not (published or consumed)))
    require(not proof["creationConfirmed"] or proof["authorityIntent"])
    require(not proof["authorityIntent"] or consumed)
    if status=="ABSENT_BY_PROVIDER_READBACK":
        require(all(proof[k] for k in fields) and proof["operatorAction"]=="NONE")
    if status=="OFFLINE_AUTHORITY_NEVER_REQUESTED":
        require(not proof["authorityIntent"] and not proof["creationConfirmed"] and not proof["retirementConfirmed"] and
                proof["operatorAction"]=="NONE")
    if status=="TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED":
        require(proof["operatorAction"]=="KEEP_SYNTHETIC_AGENCY_STOPPED_AND_FENCED" and not proof["retirementConfirmed"])
    proof.update(stoppedWitnessPresent=stopped,permitPublishedUnconsumed=published,permitConsumed=consumed)
    return proof
