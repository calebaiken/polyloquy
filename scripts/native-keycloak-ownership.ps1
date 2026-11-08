# Dot-source only. A per-process result never skips another owned cleanup phase.
# The caller selects rows from its exact fresh runtime or bound batch shell.
function Close-NativeLabProcess {
    param([Parameter(Mandatory=$true)]$Row,
          [Parameter(Mandatory=$true)][string]$ExpectedExecutable)
    $process = $null
    $verified = $false
    $result = @{ pid = 0; closed = $false; ownershipVerified = $false; outcome = 'invalid_binding' }
    try {
        $candidateId = [long]$Row.ProcessId
        if ($candidateId -lt 1 -or $candidateId -gt [int]::MaxValue -or
            $Row.CreationDate -isnot [DateTime] -or
            -not [string]::Equals([string]$Row.ExecutablePath, $ExpectedExecutable, [StringComparison]::OrdinalIgnoreCase)) {
            return [pscustomobject]$result
        }
        $result.pid = $candidateId
        try { $process = [Diagnostics.Process]::GetProcessById([int]$candidateId) }
        catch [ArgumentException] {
            $result.closed = $true; $result.outcome = 'gone_before_handle'
            return [pscustomobject]$result
        }
        if ($process.HasExited) {
            $result.closed = $true; $result.outcome = 'gone_before_recheck'
            return [pscustomobject]$result
        }
        $actualExecutable = $process.MainModule.FileName
        $actualCreation = $process.StartTime.ToUniversalTime()
        if (-not [string]::Equals($actualExecutable, $ExpectedExecutable, [StringComparison]::OrdinalIgnoreCase) -or
            [Math]::Abs(($actualCreation - $Row.CreationDate.ToUniversalTime()).TotalSeconds) -gt 1) {
            $result.outcome = 'ownership_refused'
            return [pscustomobject]$result
        }
        $verified = $true; $result.ownershipVerified = $true
        $process.Kill()
        $result.closed = $process.WaitForExit(15000)
        $result.outcome = if ($result.closed) { 'intentional_forced_exit' } else { 'exit_unconfirmed' }
        return [pscustomobject]$result
    } catch {
        # Only an observed exit is tolerated. Access/identity errors remain
        # explicit failed outcomes; no raw process diagnostics are exported.
        $gone = $false
        if ($null -ne $process) { try { $gone = $process.HasExited } catch { } }
        if ($gone) {
            $result.closed = $true
            $result.ownershipVerified = $verified
            $result.outcome = if ($verified) { 'exited_after_binding' } else { 'gone_during_recheck' }
        } else { $result.outcome = 'process_error' }
        return [pscustomobject]$result
    } finally { if ($null -ne $process) { $process.Dispose() } }
}
