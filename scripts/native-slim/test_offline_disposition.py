"""Check failure classification without reading any sensitive record."""
import hashlib,json,runpy,tempfile,unittest,uuid
from pathlib import Path

HERE=Path(__file__).resolve().parent
MODULE=HERE/"offline_disposition.py"
if not MODULE.exists():MODULE=HERE.parent/"offline_disposition.py"
check=runpy.run_path(str(MODULE))["check"]

class DispositionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo=Path(self.tmp.name).resolve()/"sample"
        self.runtime=self.repo/"docs/local"/("keycloak-postgres-runtime-"+str(uuid.uuid4()))
        self.dir=self.runtime/"owner-recovery";self.dir.mkdir(parents=True)
        self.path=self.repo/"report.json"
        self.mark=dict(status="OFFLINE_AUTHORITY_NEVER_REQUESTED",operatorAction="NONE",isolatedProcessesClosed=True,
                       authorityIntent=False,creationConfirmed=False,retirementConfirmed=False)
        self.inner=dict(ownedProcessesClosed=True,runtimeRoot=str(self.runtime),cases=[])
    def readback(self, saved=None):
        self.inner["recoveryAuthorityDisposition"]=self.mark
        self.path.write_text(json.dumps(self.inner))
        (self.dir/"authority-disposition.json").write_text(json.dumps(self.mark if saved is None else saved))
        return check(self.repo,self.path,hashlib.sha256(self.path.read_bytes()).hexdigest())
    def touch(self,*names):
        for name in names:(self.dir/name).write_bytes(b"deliberately non-JSON")
    def test_no_offline_authority(self):
        self.assertEqual(self.readback()["status"],"OFFLINE_AUTHORITY_NEVER_REQUESTED")
    def test_keep_fenced_on_uncertain_authority(self):
        self.touch("temporary-operator.json","offline-permit-consumed.json","stopped-provider.json")
        self.mark.update(authorityIntent=True,status="TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED",
                         operatorAction="KEEP_SYNTHETIC_AGENCY_STOPPED_AND_FENCED")
        self.assertEqual(self.readback()["status"],"TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED")
        self.mark["operatorAction"]="NONE"
        with self.assertRaises(ValueError):self.readback()
    def test_confirmed_retirement_requires_independent_evidence(self):
        self.mark.update(authorityIntent=True,creationConfirmed=True,retirementConfirmed=True,status="ABSENT_BY_PROVIDER_READBACK")
        self.touch("temporary-operator.json","offline-admin-created.json","offline-permit-consumed.json","stopped-provider.json")
        with self.assertRaises(ValueError):self.readback()
        self.inner["cases"]=[{"id":"OWNER-RECOVERY-AUTHORITY-RETIRED","result":"PASS"}]
        self.assertEqual(self.readback()["status"],"ABSENT_BY_PROVIDER_READBACK")
        self.touch("offline-permit.json")
        with self.assertRaises(ValueError):self.readback()
    def test_contradictory_historical_journal_refused(self):
        with self.assertRaises(ValueError):self.readback(saved=self.mark|{"authorityIntent":True})
        self.touch("temporary-operator.json")
        with self.assertRaises(ValueError):self.readback()

if __name__=="__main__":unittest.main(verbosity=2)
