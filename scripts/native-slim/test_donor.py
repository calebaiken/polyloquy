from contextlib import ExitStack
import hashlib
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

spec=importlib.util.spec_from_file_location('native_slim_donor',Path(__file__).with_name('donor.py'))
donor=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=donor
spec.loader.exec_module(donor)


class LeaseTests(unittest.TestCase):
    def test_existing_bytes_remain_readable_and_have_a_read_only_lease(self):
        data=b'disposable test input'
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'tool.bin'
            path.write_bytes(data)
            with ExitStack() as handles:
                bound=donor.BoundFile.bind(path,hashlib.sha256(data).hexdigest(),handles,len(data))
                with self.assertRaises(PermissionError):
                    with path.open('r+b'):
                        self.fail('Unexpected write access')
                with self.assertRaises(PermissionError):
                    path.rename(path.with_suffix('.moved'))
                bound.recheck()
            with path.open('r+b') as stream:
                self.assertEqual(stream.read(),data)

    def test_changed_bytes_refuse_and_partial_handles_can_close(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'tool.bin'
            path.write_bytes(b'different')
            with self.assertRaisesRegex(ValueError,'digest differs'), ExitStack() as handles:
                donor.BoundFile.bind(path,'0'*64,handles)
            path.write_bytes(b'released')

    def test_postgres_scope_checks_excluded_sibling_name_but_leaves_its_contents_private(self):
        with io.BytesIO() as blob:
            with zipfile.ZipFile(blob,'w') as z:
                z.writestr('pgsql/bin/postgres.exe',b'fixture')
                z.writestr('pgsql/server_license.txt',b'fixture')
                z.writestr('pgsql/doc/private/index.html',b'fixture')
            with zipfile.ZipFile(blob) as z:
                names,excluded,members=donor.package_layout(z,'pgsql',True)
        self.assertEqual(set(members),{'bin/postgres.exe','server_license.txt'})
        self.assertEqual(excluded,{'doc'})
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            (root/'bin').mkdir()
            (root/'bin/postgres.exe').write_bytes(b'fixture')
            (root/'doc').mkdir()
            (root/'doc/ignored').write_bytes(b'fixture')
            (root/'server_license.txt').write_bytes(b'fixture')
            self.assertEqual(donor.inventory(root,excluded),names)
            (root/'bin/unexpected').write_bytes(b'fixture')
            self.assertNotEqual(donor.inventory(root,excluded),names)

    def test_inactive_and_noncanonical_leases_refuse(self):
        with self.assertRaisesRegex(ValueError,'inactive'):
            donor.DonorLease(Path('.')).recheck()
        with self.assertRaisesRegex(ValueError,'absolute'):
            with donor.DonorLease(Path('.')):
                self.fail('Unexpected relative root')


if __name__=='__main__':
    unittest.main()
