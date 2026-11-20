# Additional v19 success evidence. The original seven-case block runs first.
function Read-HandoffRecord([string]$Path) {
    $file=Get-Item -LiteralPath $Path -ErrorAction Stop
    if($file.PSIsContainer -or $file.LinkType -eq 'HardLink' -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
       $file.Length -le 0 -or $file.Length -gt 8192){throw 'Invalid offline handoff evidence file'}
    return (Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json -DateKind String)
}
function Test-OfflineHandoff($inner) {
    $disposition=$inner.recoveryAuthorityDisposition
    if($disposition.status -cne 'ABSENT_BY_PROVIDER_READBACK' -or $disposition.operatorAction -cne 'NONE'){return $false}
    foreach($name in 'isolatedProcessesClosed','authorityIntent','creationConfirmed','retirementConfirmed'){
        if($disposition.$name -isnot [bool] -or !$disposition.$name){return $false}
    }
    $proof=$inner.cases[4].observations.offlinePermit
    foreach($name in 'oldJvmStopped','identityPortClosed','freshCapacityChecked','consumedBeforeOfflineAction'){
        if($proof.$name -isnot [bool] -or !$proof.$name){return $false}
    }
    $local=(Resolve-Path -LiteralPath 'docs/local').Path
    $runtime=Get-Item -LiteralPath $inner.runtimeRoot
    if($runtime.Parent.FullName -cne $local -or $runtime.Name -cnotmatch '^keycloak-postgres-runtime-[0-9a-f-]{36}$' -or
       ($runtime.Attributes -band [IO.FileAttributes]::ReparsePoint)){return $false}
    $directory=Get-Item -LiteralPath (Join-Path $runtime.FullName 'owner-recovery')
    if(!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
       (Test-Path -LiteralPath (Join-Path $directory.FullName 'offline-permit.json'))){return $false}
    $stopped=Read-HandoffRecord (Join-Path $directory.FullName 'stopped-provider.json')
    $used=Read-HandoffRecord (Join-Path $directory.FullName 'offline-permit-consumed.json')
    $launcher=Read-HandoffRecord (Join-Path $runtime.FullName 'native-launcher-owner.json')
    $intent=Read-HandoffRecord (Join-Path $runtime.FullName 'native-owner-recovery-intent.json')
    $maintenance=Read-HandoffRecord (Join-Path $runtime.FullName 'native-owner-recovery-maintenance.json')
    if($intent.kind -cne 'Fresh disposable owner factor recovery' -or $intent.runId -cne $inner.runId -or
       $intent.wrapperPid -ne $launcher.wrapperPid -or $intent.recoveryId -cne $stopped.recoveryId -or
       $maintenance.runId -cne $inner.runId -or $maintenance.recoveryId -cne $stopped.recoveryId -or
       $maintenance.auditEventId -ne $stopped.auditEventId -or
       $launcher.nativeRunId -cne $inner.runId -or $stopped.runId -cne $inner.runId -or
       $stopped.wrapperPid -ne $launcher.wrapperPid -or $stopped.wrapperPid -le 0 -or $stopped.auditEventId -le 0 -or
       $stopped.recoveryId -ceq $inner.runId -or $stopped.recoveryId -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
       $stopped.challenge -cnotmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
       $stopped.oldJvmStopped -isnot [bool] -or !$stopped.oldJvmStopped -or
       $stopped.identityPortClosed -isnot [bool] -or !$stopped.identityPortClosed){return $false}
    foreach($name in 'runId','recoveryId','auditEventId','wrapperPid','challenge'){
        if($used.$name -cne $stopped.$name){return $false}
    }
    $all=@($inner.resources | Where-Object stage -ceq 'provider_offline_recovery')
    if($all.Count -ne 1){return $false}
    $sample=$all[0]
    $instant=if($sample.at -is [datetime]){[DateTimeOffset]$sample.at.ToUniversalTime()}
             else{[DateTimeOffset]::Parse($sample.at,[Globalization.CultureInfo]::InvariantCulture)}
    $sampleMs=$instant.ToUnixTimeMilliseconds()
    return $stopped.stoppedAtMs -gt 0 -and $used.measuredFromMs -ge $stopped.stoppedAtMs -and
       $used.measuredFromMs -le $sampleMs -and $sampleMs -le $used.issuedMs -and
       $used.issuedMs-$used.measuredFromMs -lt 10000 -and $used.issuedMs-$stopped.stoppedAtMs -lt 30000 -and
       $sample.source -ceq 'Windows K32GetPerformanceInfo' -and
       $sample.limits.physicalMiB -eq 768 -and $sample.limits.commitMiB -eq 1536 -and
       $sample.limits.diskGiB -eq 8 -and $sample.limits.seconds -eq 240 -and
       $sample.physicalMiB -ge 768 -and $sample.commitMiB -ge 1536 -and $sample.diskGiB -ge 8
}
if($Execute -and $r.childStarted -and $r.result -ceq 'PASS'){
    try{$r.offlineHandoffVerified=Test-OfflineHandoff $inner}
    catch{$r.offlineHandoffVerified=$false}
    if($r.offlineHandoffVerified -ne $true){$r.result='FAIL_OFFLINE_HANDOFF_READBACK'}
}
