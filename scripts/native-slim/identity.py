"""Bind a retained control file to the measured, still-running Windows keeper."""
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import uuid

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
DIGEST = re.compile(r"[0-9a-f]{64}\Z")

def digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def require(ok):
    if not ok:
        raise ValueError("Keeper identity differs")

def owner_cmdline(pid):
    job = runpy.run_path(str(HERE / "job.py"))
    h = job["checked"](job["open_process"](0x1000, False, pid))
    try:
        ntdll = c.WinDLL("ntdll")
        query = ntdll.NtQueryInformationProcess
        query.argtypes = [w.HANDLE, c.c_ulong, w.LPVOID, w.ULONG, w.LPVOID]
        query.restype = c.c_long
        needed = w.ULONG()
        query(h, 60, None, 0, c.byref(needed))
        require(0 < needed.value <= 131072)
        buf = c.create_string_buffer(needed.value)
        require(query(h, 60, buf, len(buf), c.byref(needed)) == 0)
        class Unicode(c.Structure):
            _fields_ = [("length", w.USHORT), ("maximum", w.USHORT), ("text", w.LPVOID)]
        value = Unicode.from_buffer(buf)
        require(value.length <= value.maximum and value.length % 2 == 0 and
                c.addressof(buf) <= value.text <= c.addressof(buf)+len(buf)-value.length)
        cmd = c.wstring_at(value.text, value.length//2)
        argc = c.c_int()
        split = c.WinDLL("shell32").CommandLineToArgvW
        split.argtypes = [w.LPCWSTR, c.POINTER(c.c_int)]
        split.restype = c.POINTER(w.LPWSTR)
        ptr = split(cmd, c.byref(argc))
        require(ptr and 1 <= argc.value <= 32)
        free = job["api"]("LocalFree", w.HANDLE, w.HANDLE)
        try:
            return [ptr[i] for i in range(argc.value)]
        finally:
            free(c.cast(ptr, w.HANDLE))
    finally:
        job["_winapi"].CloseHandle(h)

def verify(control, expected_pid):
    stage = HERE
    repo = stage.parents[2]
    require(stage.name == "native-bootstrap-v18" and control.parent == stage and
            str(control) == str(control.resolve(strict=True)))
    st = control.lstat()
    require(stat.S_ISREG(st.st_mode) and not st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT and
            st.st_nlink == 1 and 0 < st.st_size <= 4096)
    marker = json.loads(control.read_bytes())
    require(marker["schema"] == 2 and marker["mode"] == "TRUSTED_WORKSPACE_TOOLS" and
            str(uuid.UUID(marker["id"])) == marker["id"] and control.name == f'warm-control-{marker["id"]}.json' and
            marker["keeperPid"] == expected_pid and marker["archiveRoot"] == str(repo.parents[1]/".tooling/identity-test") and
            marker["javaFiles"] == 431 and marker["postgresFiles"] == 1588)
    mode = marker["keeperMode"]
    freeze_sha = marker["freezeSha256"]
    require(mode in ("execute", "admission") and DIGEST.fullmatch(freeze_sha))
    argv = owner_cmdline(expected_pid)
    job = runpy.run_path(str(HERE / "job.py"))
    image, creation = job["process_identity"](expected_pid)
    require(argv == [image, "-I", "-S", str(stage/"controller.py"), mode, freeze_sha] and
            image == str(Path(sys.executable).resolve()) and creation == marker["keeperCreation"] and
            digest(image) == marker["keeperImageSha256"] and digest(stage/"controller.py") == marker["keeperScriptSha256"] and
            digest(stage/"source-freeze-v14.json") == freeze_sha)
    return marker

if __name__ == "__main__":
    try:
        require(len(sys.argv) == 3)
        verify(Path(sys.argv[1]), int(sys.argv[2]))
    except BaseException:
        sys.exit(1)
