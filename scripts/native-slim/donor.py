"""Windows read leases for the two vendor distributions used in the warm fixture."""
from contextlib import ExitStack
import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import hashlib
import msvcrt
import os
from pathlib import Path
import stat
import zipfile


JDK_ARCHIVE = 'jdk25.zip'
JDK_SHA = '636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42'
PG_ARCHIVE = 'postgresql-18.6-5-windows-x64-binaries.zip'
PG_SHA = 'e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2'
PG_LICENSES = {
    'commandlinetools_3rd_party_licenses.txt', 'pgAdmin_3rd_party_licenses.txt',
    'pgAdmin_license.txt', 'server_license.txt', 'StackBuilder_3rd_party_licenses.txt',
}
PG_COMMANDS = {'bin/initdb.exe', 'bin/pg_ctl.exe', 'bin/postgres.exe', 'bin/psql.exe'}
kernel = ctypes.WinDLL('kernel32', use_last_error=True)


def api(name, result, *args):
    call = getattr(kernel, name)
    call.argtypes = args
    call.restype = result
    return call


class FileInfo(ctypes.Structure):
    _fields_ = [('attributes',wintypes.DWORD), ('created',wintypes.FILETIME),
                ('accessed',wintypes.FILETIME), ('written',wintypes.FILETIME),
                ('volume',wintypes.DWORD), ('size_high',wintypes.DWORD), ('size_low',wintypes.DWORD),
                ('links',wintypes.DWORD), ('index_high',wintypes.DWORD), ('index_low',wintypes.DWORD)]


open_file = api('CreateFileW', wintypes.HANDLE, wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
close_handle = api('CloseHandle', wintypes.BOOL, wintypes.HANDLE)
info_of = api('GetFileInformationByHandle', wintypes.BOOL, wintypes.HANDLE, ctypes.POINTER(FileInfo))
current_process = api('GetCurrentProcess', wintypes.HANDLE)
duplicate_handle = api('DuplicateHandle', wintypes.BOOL, wintypes.HANDLE, wintypes.HANDLE,
                       wintypes.HANDLE, ctypes.POINTER(wintypes.HANDLE), wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def canonical(path, directory):
    require(path.is_absolute() and len(path.drive)==2 and path.drive[1]==':' and
            '..' not in path.parts, 'Expected an absolute local vendor path')
    for part in (path, *path.parents):
        require(not part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                'Unexpected reparse point in the vendor path')
    require(path.is_dir() == directory and (directory or path.is_file()), 'Unexpected vendor path type')


def hold(path, stack):
    # Raw handles avoid consuming one CRT file descriptor per long-lived lease.
    handle = open_file(str(path), 0x80000000, 1, None, 3, 0x00200000, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    stack.callback(close_handle,handle)
    return handle


def identity(handle):
    result = FileInfo()
    if not info_of(handle,ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())
    require(result.links==1 and not result.attributes & (stat.FILE_ATTRIBUTE_DIRECTORY | stat.FILE_ATTRIBUTE_REPARSE_POINT),
            'Vendor input must be an ordinary single-link file')
    return (result.volume, result.index_high, result.index_low, result.size_high << 32 | result.size_low)


def reader(handle):
    copy = wintypes.HANDLE()
    process = current_process()
    if not duplicate_handle(process,handle,process,ctypes.byref(copy),0,False,2):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(copy.value, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        close_handle(copy)
        raise
    stream = os.fdopen(fd,'rb')
    try:
        stream.seek(0)
        return stream
    except BaseException:
        stream.close()
        raise


@dataclass
class BoundFile:
    path: Path
    handle: int
    fingerprint: tuple
    digest: str

    @classmethod
    def bind(cls, path, digest, stack, size=None):
        handle = hold(path,stack)
        fingerprint = identity(handle)
        require(size is None or fingerprint[3]==size, 'Vendor member length differs')
        with reader(handle) as stream:
            require(hashlib.file_digest(stream,'sha256').hexdigest()==digest, 'Vendor input digest differs')
        return cls(path,handle,fingerprint,digest)

    def recheck(self):
        require(identity(self.handle)==self.fingerprint, 'Vendor lease identity changed')
        with ExitStack() as check:
            current = hold(self.path,check)
            require(identity(current)==self.fingerprint, 'The vendor name now resolves to another file')
            with reader(current) as stream:
                require(hashlib.file_digest(stream,'sha256').hexdigest()==self.digest, 'Vendor content changed')


def inventory(root, excluded):
    canonical(root,True)
    found = {}
    pending = [root]
    while pending:
        with os.scandir(pending.pop()) as entries:
            for entry in entries:
                path = Path(entry.path)
                name = path.relative_to(root).as_posix()
                attrs = entry.stat(follow_symlinks=False).st_file_attributes
                require(not attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT, 'Unexpected vendor namespace reparse point')
                directory = bool(attrs & stat.FILE_ATTRIBUTE_DIRECTORY)
                require(name not in found, 'Duplicate vendor path')
                found[name] = directory
                if directory and name not in excluded:
                    pending.append(path)
    return found


def put_name(names, name, directory):
    require(name not in names or names[name]==directory, 'Conflicting package path types')
    names[name] = directory


def package_layout(archive, prefix, postgres):
    names, excluded, members = {}, set(), {}
    for entry in archive.infolist():
        require(entry.filename.startswith(prefix+'/'), 'Unexpected vendor archive prefix')
        name = entry.filename[len(prefix)+1:].removesuffix('/')
        if not name:
            continue
        parts = name.split('/')
        require(all(p and p not in ('.','..') and ':' not in p and chr(92) not in p for p in parts),
                'Unexpected vendor member path')
        if postgres and parts[0] not in ('bin','lib','share') and name not in PG_LICENSES:
            put_name(names, parts[0], len(parts)>1 or entry.is_dir())
            excluded.add(parts[0])
            continue
        for i in range(1,len(parts)):
            put_name(names, '/'.join(parts[:i]), True)
        put_name(names,name,entry.is_dir())
        if not entry.is_dir():
            require(name not in members, 'Duplicate vendor member')
            members[name] = entry
    return names, excluded, members


class DonorLease:
    def __init__(self, archive_root):
        self.root = Path(archive_root)
        self._stack = None
        self._files = []
        self._trees = []
        self.private_bytes = 0

    def _package(self, archive_name, pin, root, prefix, postgres):
        archive_path = self.root/archive_name
        canonical(archive_path,False)
        canonical(root,True)
        archive_file = BoundFile.bind(archive_path,pin,self._stack)
        self._files.append(archive_file)
        private = []
        with reader(archive_file.handle) as stream, zipfile.ZipFile(stream) as archive:
            names, excluded, members = package_layout(archive,prefix,postgres)
            require(len(members)==(1588 if postgres else 431), 'Selected vendor file count differs')
            require(inventory(root,excluded)==names, 'Vendor inventory differs before binding')
            for name, member in members.items():
                with archive.open(member) as source:
                    digest = hashlib.file_digest(source,'sha256').hexdigest()
                self._files.append(BoundFile.bind(root/name,digest,self._stack,member.file_size))
                selected = name in PG_COMMANDS if postgres else (
                    name=='bin/java.exe' or name.startswith('bin/') and name.count('/')==1 and name.endswith('.dll'))
                if selected:
                    private.append(member.file_size)
        require(len(private)==(4 if postgres else 90), 'Unexpected private entry points')
        require(inventory(root,excluded)==names, 'Vendor inventory changed while binding')
        self._trees.append((root,excluded,names))
        self.private_bytes += sum(((size+4095)//4096)*4096 for size in private)

    def __enter__(self):
        require(self._stack is None, 'Donor lease is already active')
        canonical(self.root,True)
        require(self.root.name=='identity-test' and self.root.parent.name=='.tooling', 'Expected the workspace identity cache')
        self._stack = ExitStack()
        try:
            self._package(JDK_ARCHIVE,JDK_SHA,self.root/'java/jdk-25.0.5+8','jdk-25.0.5+8',False)
            self._package(PG_ARCHIVE,PG_SHA,self.root/'postgresql-18.6-5/pgsql','pgsql',True)
            require(len(self._files)==2021 and self.private_bytes==21872640, 'Unexpected donor projection')
            return self
        except BaseException:
            self.__exit__(None,None,None)
            raise

    def recheck(self):
        require(self._stack is not None and len(self._files)==2021, 'Donor lease is inactive or incomplete')
        canonical(self.root,True)
        for root,excluded,names in self._trees:
            require(inventory(root,excluded)==names, 'Vendor namespace changed')
        for bound in self._files:
            bound.recheck()
        for root,excluded,names in self._trees:
            require(inventory(root,excluded)==names, 'Vendor namespace changed during readback')

    def __exit__(self, exc_type, exc, traceback):
        if self._stack is not None:
            self._stack.close()
        self._stack = None
        self._trees.clear()
        self._files.clear()
        self.private_bytes = 0
