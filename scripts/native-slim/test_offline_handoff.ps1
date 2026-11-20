# Disposable positive and contradictory native handoff receipts for the independent outer check.
$ErrorActionPreference='Stop'
$assertions=Join-Path $PSScriptRoot 'offline-handoff-check.ps1'
if(!(Test-Path -LiteralPath $assertions)){$assertions=Join-Path $PSScriptRoot '../recipe/offline-handoff-check.ps1'}
$Execute=$false
. $assertions
$scratch=[IO.Directory]::CreateTempSubdirectory('polyloquy-slim-offline-').FullName
Push-Location $scratch
try{
    $rid=[guid]::NewGuid().ToString()
    $recovery=[guid]::NewGuid().ToString()
    $runtime=[IO.Directory]::CreateDirectory((Join-Path $scratch ('docs/local/keycloak-postgres-runtime-'+[guid]::NewGuid().ToString()))).FullName
    $folder=[IO.Directory]::CreateDirectory((Join-Path $runtime 'owner-recovery')).FullName
    function Save([string]$file,$value){$value|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $file}
    $launcher=@{nativeRunId=$rid;wrapperPid=23}
    $intent=@{runId=$rid;recoveryId=$recovery;wrapperPid=23;kind='Fresh disposable owner factor recovery'}
    $request=@{runId=$rid;recoveryId=$recovery;auditEventId=13}
    $stopped=@{runId=$rid;recoveryId=$recovery;auditEventId=13;wrapperPid=23;challenge=[guid]::NewGuid().ToString()
        stoppedAtMs=1780000000000L;oldJvmStopped=$true;identityPortClosed=$true}
    $used=@{runId=$rid;recoveryId=$recovery;auditEventId=13;wrapperPid=23;challenge=$stopped.challenge;
        measuredFromMs=1780000000050L;issuedMs=1780000000075L}
    $limits=@{physicalMiB=768;commitMiB=1536;diskGiB=8;seconds=240}
    $sample=@{physicalMiB=800;commitMiB=1550;diskGiB=8;limits=$limits;stage='provider_offline_recovery';
        source='Windows K32GetPerformanceInfo';at=[DateTimeOffset]::FromUnixTimeMilliseconds(1780000000060L).UtcDateTime}
    $proof=@{oldJvmStopped=$true;identityPortClosed=$true;freshCapacityChecked=$true;consumedBeforeOfflineAction=$true}
    $disposition=@{status='ABSENT_BY_PROVIDER_READBACK';operatorAction='NONE';isolatedProcessesClosed=$true;
        authorityIntent=$true;creationConfirmed=$true;retirementConfirmed=$true}
    $count=0
    function Check($target,$field,$change){
        $s=$stopped.Clone();$u=$used.Clone();$m=$sample.Clone();$m.limits=$limits.Clone()
        $w=$proof.Clone();$i=$intent.Clone();$q=$request.Clone();$l=$launcher.Clone()
        $d=$disposition.Clone()
        $tables=@{stopped=$s;used=$u;sample=$m;limits=$m.limits;proof=$w;intent=$i;request=$q;launcher=$l;disposition=$d}
        if($target){$tables[$target][$field]=$change}
        Save (Join-Path $runtime 'native-launcher-owner.json') $l
        Save (Join-Path $runtime 'native-owner-recovery-intent.json') $i
        Save (Join-Path $runtime 'native-owner-recovery-maintenance.json') $q
        Save (Join-Path $folder 'stopped-provider.json') $s
        Save (Join-Path $folder 'offline-permit-consumed.json') $u
        $inner=@{runId=$rid;runtimeRoot=$runtime;resources=@($m);recoveryAuthorityDisposition=$d;
            cases=@(@{},@{},@{},@{},@{observations=@{offlinePermit=$w}})}
        return Test-OfflineHandoff $inner
    }
    if(!(Check)){throw 'Canonical stopped-provider evidence refused'}
    foreach($test in @(
        @('stopped','oldJvmStopped',$false),@('stopped','identityPortClosed',$false),@('stopped','challenge','not-a-challenge'),
        @('used','challenge',[guid]::NewGuid().ToString()),@('used','wrapperPid',44),@('used','runId',[guid]::NewGuid().ToString()),
        @('used','measuredFromMs',1779999999999L),@('used','issuedMs',1780000011000L),@('used','issuedMs',1780000000058L),
        @('sample','at',[DateTimeOffset]::FromUnixTimeMilliseconds(1780000000040L).UtcDateTime),
        @('sample','commitMiB',1535),@('sample','physicalMiB',767),@('sample','diskGiB',7.9),@('limits','commitMiB',1024),
        @('limits','seconds',630),@('sample','source','untrusted'),@('sample','stage','client'),@('proof','consumedBeforeOfflineAction',$false),
        @('proof','freshCapacityChecked','true'),@('intent','recoveryId',[guid]::NewGuid().ToString()),@('request','auditEventId',41),
        @('launcher','nativeRunId',[guid]::NewGuid().ToString()),@('disposition','status','TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED'),
        @('disposition','creationConfirmed',$false),@('disposition','retirementConfirmed',$false),@('disposition','operatorAction','KEEP_SYNTHETIC_AGENCY_STOPPED_AND_FENCED')
    )){
        if(Check $test[0] $test[1] $test[2]){throw 'Contradictory evidence accepted'}
        $count++
    }
    Save (Join-Path $folder 'offline-permit.json') $used
    if(Check){throw 'Unconsumed permit accepted'}
    Write-Output ("One positive handoff accepted; "+($count+1)+" contradictory records refused.")
}finally{
    Pop-Location
    $resolved=[IO.Path]::GetFullPath($scratch)
    $temp=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if([IO.Path]::GetDirectoryName($resolved) -eq $temp -and [IO.Path]::GetFileName($resolved).StartsWith('polyloquy-slim-offline-')){
        [IO.Directory]::Delete($resolved,$true)
    }
}
