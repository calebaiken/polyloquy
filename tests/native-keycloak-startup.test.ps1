$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'scripts/native-keycloak-startup.ps1')
$runId=[Guid]::NewGuid()
$directory=Join-Path $root ('docs/local/native-keycloak-run-'+$runId.ToString())
[IO.Directory]::CreateDirectory($directory) | Out-Null
$cancel=Join-Path $directory 'stop-requested'
$permit=Join-Path $directory 'startup-permit-2.json'
$consumed=Join-Path $directory 'startup-permit-2.consumed.json'
$journalFile=Join-Path $directory 'native-startup-phases.json'
$results=[Collections.Generic.List[object]]::new()
function Save-Permit($Value){$Value | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $permit}
function New-Clock([long]$Value){return [pscustomobject]@{ElapsedMilliseconds=$Value}}
function Invoke-Wait($Clock){Wait-NativeStartupPermit -CancellationFile $cancel -NativeRunId $runId -WrapperPid $PID -Sequence 2 -Clock $Clock -JournalFile $journalFile}
function Reset-Fixture {
    foreach($path in @($cancel,$permit,$consumed)){if(Test-Path -LiteralPath $path){Remove-Item -LiteralPath $path}}
    @{version=1;nativeRunId=$runId.ToString();wrapperPid=$PID;phases=@(@{sequence=1;phase='prepare';elapsedMs=0},@{sequence=2;phase='postgres';elapsedMs=100})} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $journalFile
    return @{version=2;nativeRunId=$runId.ToString();wrapperPid=$PID;sequence=2;phaseStartedMs=100;maxAgeMs=10000;journalSha256=(Get-FileHash -LiteralPath $journalFile).Hash.ToLowerInvariant()}
}
function Invoke-Case([string]$Name,[scriptblock]$Action,[bool]$MustRefuse){
    $refused=$false
    try{& $Action}catch{$refused=$true}
    if($refused -ne $MustRefuse){throw ('Permit component case failed: '+$Name)}
    $results.Add(@{name=$Name;result='PASS';refused=$refused})
}
try{
    $valid=Reset-Fixture;Save-Permit $valid
    Invoke-Case 'valid-exact-binding' {Invoke-Wait (New-Clock 101)} $false
    if((Test-Path -LiteralPath $permit) -or -not (Test-Path -LiteralPath $consumed)){throw 'Permit was not atomically consumed'}
    Invoke-Case 'consumed-permit-replay' {Invoke-Wait (New-Clock 102)} $true
    Save-Permit $valid
    Invoke-Case 'copied-permit-after-consumption' {Invoke-Wait (New-Clock 103)} $true
    foreach($field in @('version','nativeRunId','wrapperPid','sequence','phaseStartedMs','maxAgeMs','journalSha256')){
        $changed=Reset-Fixture
        $changed[$field]=switch($field){version{1}nativeRunId{[Guid]::NewGuid().ToString()}wrapperPid{$PID+1}sequence{3}phaseStartedMs{101}maxAgeMs{10001}journalSha256{'0'*64}}
        Save-Permit $changed
        Invoke-Case ('wrong-'+$field) {Invoke-Wait (New-Clock 101)} $true
    }
    $changed=Reset-Fixture;$changed.version='2';Save-Permit $changed
    Invoke-Case 'string-number-refused' {Invoke-Wait (New-Clock 101)} $true
    $changed=Reset-Fixture;$changed.unexpected='x';Save-Permit $changed
    Invoke-Case 'extra-field-refused' {Invoke-Wait (New-Clock 101)} $true
    $valid=Reset-Fixture;Save-Permit $valid;[IO.File]::WriteAllText($cancel,'Cancellation')
    Invoke-Case 'cancel-before-existing-permit' {Invoke-Wait (New-Clock 101)} $true
    $valid=Reset-Fixture;Save-Permit $valid
    Invoke-Case 'existing-permit-at-exact-deadline' {Invoke-Wait (New-Clock 10100)} $true
    $valid=Reset-Fixture;Save-Permit $valid
    Invoke-Case 'existing-permit-before-request' {Invoke-Wait (New-Clock 99)} $true
    $valid=Reset-Fixture
    $clock=[pscustomobject]@{count=0};$clock | Add-Member -MemberType ScriptProperty -Name ElapsedMilliseconds -Value {$this.count++;if($this.count -eq 1){return [long]101}else{return [long]10100}}
    Invoke-Case 'missing-permit-exact-deadline' {Invoke-Wait $clock} $true
    $valid=Reset-Fixture;[IO.File]::WriteAllText($permit,('x'*4097))
    Invoke-Case 'oversize-refused' {Invoke-Wait (New-Clock 101)} $true
    $valid=Reset-Fixture;[IO.File]::WriteAllText($permit,'not JSON')
    Invoke-Case 'malformed-json-refused' {Invoke-Wait (New-Clock 101)} $true
    $valid=Reset-Fixture;Save-Permit $valid
    $journal=Get-Content -LiteralPath $journalFile -Raw | ConvertFrom-Json;$journal.nativeRunId=[Guid]::NewGuid().ToString();$journal | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $journalFile
    Invoke-Case 'foreign-journal-refused' {Invoke-Wait (New-Clock 101)} $true
    $valid=Reset-Fixture;Save-Permit $valid
    $journal=Get-Content -LiteralPath $journalFile -Raw | ConvertFrom-Json;$journal.phases[1].elapsedMs=101;$journal | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $journalFile
    Invoke-Case 'rewritten-journal-prefix-refused' {Invoke-Wait (New-Clock 102)} $true
}finally{
    $absolute=[IO.Path]::GetFullPath($directory)
    $intended=[IO.Path]::GetFullPath((Join-Path $root 'docs/local'))+[IO.Path]::DirectorySeparatorChar
    if(-not $absolute.StartsWith($intended,[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($absolute) -cne ('native-keycloak-run-'+$runId.ToString())){throw 'Permit fixture cleanup target mismatch'}
    Remove-Item -LiteralPath $absolute -Recurse -Force
}
@{scope='Actual PowerShell file-permit parser; no provider, credentials or service startup';cases=$results.ToArray();passed=$results.Count;failed=0;fixtureRemoved=(-not (Test-Path -LiteralPath $directory))} | ConvertTo-Json -Depth 6
