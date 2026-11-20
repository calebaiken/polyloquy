"""Own a Windows process tree from before its first instruction through teardown."""
import _winapi
import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack
import msvcrt
import os
import shutil
import subprocess
import threading
import time

kernel = c.WinDLL("kernel32", use_last_error=True)

def api(name, result, *args):
    fn = getattr(kernel, name)
    fn.argtypes, fn.restype = args, result
    return fn

class Basic(c.Structure):
    _fields_ = [("times", c.c_longlong * 2), ("flags", w.DWORD),
                ("minWorkingSet", c.c_size_t), ("maxWorkingSet", c.c_size_t),
                ("activeLimit", w.DWORD), ("affinity", c.c_size_t),
                ("priority", w.DWORD), ("scheduling", w.DWORD)]

class Limits(c.Structure):
    _fields_ = [("basic", Basic), ("io", c.c_ulonglong * 6), ("memory", c.c_size_t * 4)]

class Accounting(c.Structure):
    _fields_ = [("times", c.c_longlong * 4), ("faults", w.DWORD),
                ("total", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD)]

class Performance(c.Structure):
    _fields_ = [("cb", w.DWORD)] + [(key, c.c_size_t) for key in
        ("commitTotal", "commitLimit", "commitPeak", "physicalTotal", "physicalAvailable",
         "cache", "kernelTotal", "paged", "nonpaged", "pageSize")] + [
        ("counts", w.DWORD * 3)]

new_job = api("CreateJobObjectW", w.HANDLE, w.LPVOID, w.LPCWSTR)
set_job = api("SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, w.LPVOID, w.DWORD)
query_job = api("QueryInformationJobObject", w.BOOL, w.HANDLE, c.c_int, w.LPVOID, w.DWORD, w.LPVOID)
assign_job = api("AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
end_job = api("TerminateJobObject", w.BOOL, w.HANDLE, w.UINT)
resume = api("ResumeThread", w.DWORD, w.HANDLE)
measure = api("K32GetPerformanceInfo", w.BOOL, w.LPVOID, w.DWORD)
volume_info = api("GetDiskFreeSpaceW", w.BOOL, w.LPCWSTR, *([w.LPVOID] * 4))
process_times = api("GetProcessTimes", w.BOOL, w.HANDLE, *([w.LPVOID] * 4))
open_process = api("OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
image_name = api("QueryFullProcessImageNameW", w.BOOL, w.HANDLE, w.DWORD, w.LPWSTR, w.LPVOID)

def checked(result):
    if not result:
        raise c.WinError(c.get_last_error())
    return result

def process_identity(pid):
    handle = checked(open_process(0x1000 | 0x100000, False, pid))
    try:
        if _winapi.WaitForSingleObject(handle, 0) != _winapi.WAIT_TIMEOUT:
            raise ValueError("Keeper exited")
        buf, size = c.create_unicode_buffer(32768), w.DWORD(32768)
        checked(image_name(handle, 0, buf, c.byref(size)))
        stamps = [c.c_ulonglong() for _ in range(4)]
        checked(process_times(handle, *(c.byref(v) for v in stamps)))
        return buf.value, str(stamps[0].value)
    finally:
        _winapi.CloseHandle(handle)

def capacity(path):
    info = Performance()
    info.cb = c.sizeof(info)
    checked(measure(c.byref(info), info.cb))
    fields = [w.DWORD() for _ in range(4)]
    checked(volume_info(path.anchor, *(c.byref(v) for v in fields)))
    return dict(physicalMiB=info.physicalAvailable*info.pageSize//2**20,
                commitMiB=(info.commitLimit-info.commitTotal)*info.pageSize//2**20,
                diskBytes=shutil.disk_usage(path).free, clusterBytes=fields[0].value*fields[1].value)

def job_info(job, info_class, structure):
    data = structure()
    checked(query_job(job, info_class, c.byref(data), c.sizeof(data), None))
    return data

def run_owned(args, cwd, env, seconds, before_resume, on_launch=lambda: None,
              on_teardown=lambda _pid,_processes: None):
    """Pass only stdio. Unknown stdout/stderr are counted and discarded at source."""
    counts = [0, 0]
    errors = []
    def drain(stream, index):
        try:
            with stream:
                while block := stream.read(32768):
                    counts[index] += len(block)
        except BaseException:
            errors.append(index)
    with ExitStack() as scope:
        job = checked(new_job(None, None))
        scope.callback(_winapi.CloseHandle, job)
        limits = Limits()
        limits.basic.flags = 0x2000
        checked(set_job(job, 9, c.byref(limits), c.sizeof(limits)))
        if job_info(job, 9, Limits).basic.flags != 0x2000 or job_info(job, 1, Accounting).active:
            raise RuntimeError("Job limits differ")
        stdin = scope.enter_context(open(os.devnull, "rb"))
        read_ends, writers = [], []
        for _ in range(2):
            rd, wr = os.pipe()
            read_ends.append(scope.enter_context(os.fdopen(rd, "rb", buffering=0)))
            writers.append(scope.enter_context(os.fdopen(wr, "wb", buffering=0)))
        handles = [msvcrt.get_osfhandle(f.fileno()) for f in [stdin, *writers]]
        startup = subprocess.STARTUPINFO()
        startup.dwFlags = subprocess.STARTF_USESTDHANDLES
        startup.hStdInput, startup.hStdOutput, startup.hStdError = handles
        startup.lpAttributeList = {"handle_list": handles}
        for h in handles:
            os.set_handle_inheritable(h, True)
        try:
            proc, thread, pid, _ = _winapi.CreateProcess(
                args[0], subprocess.list2cmdline(args), None, None, True,
                4 | subprocess.CREATE_NO_WINDOW, env, str(cwd), startup)
        finally:
            for h in handles:
                os.set_handle_inheritable(h, False)
        scope.callback(_winapi.CloseHandle, proc)
        scope.callback(_winapi.CloseHandle, thread)
        workers = []
        assigned = False
        try:
            checked(assign_job(job, proc))
            assigned = True
            if job_info(job, 1, Accounting).active != 1:
                raise RuntimeError("Job assignment differs")
            for writer in writers:
                writer.close()
            for index, stream in enumerate(read_ends):
                worker = threading.Thread(target=drain, args=(stream, index))
                worker.start()
                workers.append(worker)
            before_resume(pid)
            if resume(thread) != 1:
                raise RuntimeError("Unable to resume the suspended job")
            on_launch()
            failed_timeout = _winapi.WaitForSingleObject(proc, max(1, int(seconds * 1000))) == _winapi.WAIT_TIMEOUT
            if failed_timeout:
                checked(end_job(job, 124))
            if _winapi.WaitForSingleObject(proc, 10000) != 0:
                raise RuntimeError("Root teardown timed out")
            code = _winapi.GetExitCodeProcess(proc)
            # A console host or a child already exiting can outlive the signalled
            # root briefly. Give the entire job a bounded opportunity to drain.
            deadline = time.monotonic() + 1
            remaining_at_exit = job_info(job, 1, Accounting).active
            while remaining_at_exit and time.monotonic() < deadline:
                time.sleep(.025)
                remaining_at_exit = job_info(job, 1, Accounting).active
        finally:
            if assigned:
                checked(end_job(job, 125))
            else:
                _winapi.TerminateProcess(proc, 125)
            if _winapi.WaitForSingleObject(proc, 10000) != 0:
                raise RuntimeError("Root teardown unconfirmed")
            until = time.monotonic() + 10
            while job_info(job, 1, Accounting).active:
                if time.monotonic() >= until:
                    raise RuntimeError("Job teardown unconfirmed")
                time.sleep(.025)
            for worker in workers:
                worker.join(5)
                if worker.is_alive():
                    raise RuntimeError("Output teardown unconfirmed")
            on_teardown(pid,job_info(job,1,Accounting).total)
        if errors:
            raise RuntimeError("Output accounting failed")
        return dict(pid=pid, exitCode=code, timedOut=failed_timeout, terminal=True,
                    residualAtRootExit=remaining_at_exit, remainingOwned=0,
                    jobProcesses=job_info(job, 1, Accounting).total,
                    stdoutBytes=counts[0], stderrBytes=counts[1])
