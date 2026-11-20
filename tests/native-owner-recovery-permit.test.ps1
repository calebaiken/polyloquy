$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../scripts/native-owner-recovery-permit.ps1')
$time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$witness=@{oldJvmStopped=$true;identityPortClosed=$true;stoppedAtMs=$time-50;runId=[guid]::NewGuid().ToString();
    recoveryId=[guid]::NewGuid().ToString();wrapperPid=42;auditEventId=23;challenge=[guid]::NewGuid().ToString()}
$grant=@{}
foreach($key in @('runId','recoveryId','auditEventId','wrapperPid','challenge')){$grant[$key]=$witness[$key]}
$grant.measuredFromMs=$time-10
$grant.issuedMs=$time
function Check-Grant($value,$seen,$clock,[bool]$expected){
    $g=$value|ConvertTo-Json|ConvertFrom-Json
    $pass=$true
    try{Assert-NativeRecoveryGrant $g $seen $clock}catch{$pass=$false}
    if($expected -ne $pass){throw 'Unexpected offline recovery grant verdict'}
}
Check-Grant $grant $witness $time $true
foreach($key in @('runId','recoveryId','challenge','wrapperPid','auditEventId','issuedMs','measuredFromMs')){
    $copy=$grant.Clone()
    $copy[$key]='invalid'
    Check-Grant $copy $witness $time $false
}
foreach($key in @('auditEventId','wrapperPid','issuedMs','measuredFromMs')){
    $copy=$grant.Clone()
    $copy[$key]=[string]$copy[$key]
    Check-Grant $copy $witness $time $false
}
$copy=$grant.Clone();$copy.newGrant=$true
Check-Grant $copy $witness $time $false
$copy=$grant.Clone();$copy.issuedMs=$time+1
Check-Grant $copy $witness $time $false
$copy=$grant.Clone();$copy.measuredFromMs=$witness.stoppedAtMs-1
Check-Grant $copy $witness $time $false
Check-Grant $grant $witness ($grant.measuredFromMs+10000) $false
foreach($key in @('oldJvmStopped','identityPortClosed')){
    $wrong=$witness.Clone();$wrong[$key]=$false
    Check-Grant $grant $wrong $time $false
}
Write-Output 'Confirmed grant freshness, process/identity bindings and affirmative stop evidence.'
