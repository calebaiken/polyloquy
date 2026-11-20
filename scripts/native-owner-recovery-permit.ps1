# The original online process must be gone before the parent measures offline startup capacity.
function Assert-NativeRecoveryGrant($Grant,$Witness,[long]$NowMs){
    if (!$Grant -or @($Grant.PSObject.Properties).Count -ne 7 -or $Witness.oldJvmStopped -isnot [bool] -or
        !$Witness.oldJvmStopped -or $Witness.identityPortClosed -isnot [bool] -or !$Witness.identityPortClosed -or
        $Grant.runId -isnot [string] -or $Grant.recoveryId -isnot [string] -or $Grant.challenge -isnot [string] -or
        ($Grant.auditEventId -isnot [long] -and $Grant.auditEventId -isnot [int]) -or
        ($Grant.wrapperPid -isnot [long] -and $Grant.wrapperPid -isnot [int]) -or
        $Grant.runId -cne $Witness.runId -or $Grant.recoveryId -cne $Witness.recoveryId -or
        $Grant.auditEventId -ne $Witness.auditEventId -or $Grant.wrapperPid -ne $Witness.wrapperPid -or
        $Grant.challenge -cne $Witness.challenge -or $Grant.measuredFromMs -isnot [long] -or $Grant.issuedMs -isnot [long] -or
        $Grant.measuredFromMs -lt $Witness.stoppedAtMs -or $Grant.issuedMs -lt $Grant.measuredFromMs -or
        $Grant.issuedMs -gt $NowMs -or $NowMs-$Grant.measuredFromMs -ge 10000 -or
        $NowMs-$Witness.stoppedAtMs -ge 30000) {throw 'Offline recovery permit is stale or does not match this stopped provider.'}
}

function Wait-NativeOwnerOfflinePermit([string]$RuntimeRoot,[guid]$RunId,[guid]$RecoveryId,[long]$AuditEventId,[string]$CancellationFile){
    if($RunId -eq $RecoveryId -or $AuditEventId -lt 1 -or (Test-Path -LiteralPath $CancellationFile)){throw 'Cancelled or invalid offline handoff'}
    $dir=Join-Path $RuntimeRoot 'owner-recovery'
    $ready=Join-Path $dir 'stopped-provider.json'
    $permit=Join-Path $dir 'offline-permit.json'
    $used=Join-Path $dir 'offline-permit-consumed.json'
    foreach($path in @($ready,$permit,$used)){if(Test-Path -LiteralPath $path){throw 'Existing offline recovery handoff evidence'}}
    $status=& (Join-Path $PSScriptRoot 'native-owner-recovery-runtime.ps1') -RuntimeRoot $RuntimeRoot -RunId $RunId -Mode Offline
    if ($status -cne 'OWNED_RECOVERY_RUNTIME' -or (Test-Path -LiteralPath $CancellationFile)) {throw 'Original JVM shutdown or database ownership not confirmed'}
    $witness=@{runId=$RunId.ToString();recoveryId=$RecoveryId.ToString();auditEventId=$AuditEventId;wrapperPid=$PID;
        challenge=[guid]::NewGuid().ToString();stoppedAtMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();oldJvmStopped=$true;identityPortClosed=$true}
    $temporary=Join-Path $dir ('stopped-'+$witness.challenge+'.tmp')
    $witness|ConvertTo-Json -Compress|Out-File -Encoding utf8NoBOM -LiteralPath $temporary -NoClobber
    [IO.File]::Move($temporary,$ready)
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $grant=$null
    while(!$grant -and $clock.ElapsedMilliseconds -lt 30000){
        if(Test-Path -LiteralPath $CancellationFile){throw 'Cancelled offline recovery handoff'}
        if(Test-Path -LiteralPath $permit){
            $item=Get-Item -LiteralPath $permit
            if($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 2048){throw 'Invalid offline recovery grant file'}
            # The issuer creates the file exclusively. It can briefly be visible before its write completes.
            try{$grant=Get-Content -Raw -LiteralPath $permit|ConvertFrom-Json -ErrorAction Stop}catch [ArgumentException]{}
        }
        if(!$grant){Start-Sleep -Milliseconds 50}
    }
    Assert-NativeRecoveryGrant $grant $witness ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    $memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    if($memory.AvailableMBytes -lt 768 -or ($memory.CommitLimit-$memory.CommittedBytes) -lt 1536MB -or
       [IO.DriveInfo]::new([IO.Path]::GetPathRoot($RuntimeRoot)).AvailableFreeSpace -lt 8GB){throw 'Offline helper resource floor'}
    if(Test-Path -LiteralPath $CancellationFile){throw 'Cancelled offline recovery handoff'}
    # Consume within the measurement lifetime, without overwriting a previous consumption.
    Assert-NativeRecoveryGrant $grant $witness ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    [IO.File]::Move($permit,$used)
}
