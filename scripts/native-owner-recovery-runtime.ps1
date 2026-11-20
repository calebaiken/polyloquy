# Read-only OS binding for one live disposable fixture. The caller supplies no endpoints.
param([Parameter(Mandatory=$true)][string]$RuntimeRoot,[Parameter(Mandatory=$true)][Guid]$RunId,
      [Parameter(Mandatory=$true)][ValidateSet('Offline','Online')][string]$Mode,[switch]$ForBootstrap)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $RuntimeRoot).Path
if([IO.Path]::GetFileName($root) -notmatch '^keycloak-postgres-runtime-[0-9a-f-]{36}$'){throw 'recovery runtime path'}
$marker=Get-Content -LiteralPath (Join-Path $root 'native-owner-recovery-intent.json') -Raw|ConvertFrom-Json
$owner=Get-Content -LiteralPath (Join-Path $root 'native-launcher-owner.json') -Raw|ConvertFrom-Json
$record=Get-Content -LiteralPath (Join-Path $root 'process.json') -Raw|ConvertFrom-Json
if($marker.kind -cne 'Fresh disposable owner factor recovery' -or $marker.runId -cne $RunId.ToString() -or
   $owner.nativeRunId -cne $marker.runId -or $owner.wrapperPid -ne $marker.wrapperPid -or
   $record.wrapperPid -ne $marker.wrapperPid -or $record.postgresStarted -ne $true -or $record.finishedAt -or
   $record.postgresStopped -eq $true -or (Test-Path -LiteralPath $owner.cancellationFile)){throw 'recovery launcher inactive'}
$wrapper=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$record.wrapperPid)
if(-not $wrapper -or [IO.Path]::GetFileName($wrapper.ExecutablePath) -ine 'pwsh.exe' -or
   -not $wrapper.CommandLine.Contains($RunId.ToString()) -or -not $wrapper.CommandLine.Contains('start-native-keycloak-lab.ps1')){throw 'recovery wrapper binding'}
$pg=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$record.postgresPid)
$pgImage=[IO.Path]::GetFullPath((Join-Path $root 'database/pgsql/bin/postgres.exe'))
if(-not $pg -or $pg.ExecutablePath -ine $pgImage -or $record.postgresExecutable -ine $pgImage){throw 'recovery postgres identity'}
function Assert-BoundPort([int]$port,[int]$processId){
    $all=@(Get-NetTCPConnection -State Listen | Where-Object {$_.LocalPort -eq $port -or $_.OwningProcess -eq $processId})
    if(@($all|Where-Object {$_.LocalPort -eq $port -and $_.OwningProcess -eq $processId}).Count -ne 1 -or
       @($all|Where-Object {$_.LocalPort -eq $port -and $_.OwningProcess -ne $processId}).Count -gt 0 -or
       @($all|Where-Object {-not [Net.IPAddress]::IsLoopback([Net.IPAddress]::Parse($_.LocalAddress))}).Count -gt 0){throw 'recovery socket binding'}
}
Assert-BoundPort 15432 $pg.ProcessId
$javaImage=[IO.Path]::GetFullPath((Join-Path $root 'java/jdk-25.0.5+8/bin/java.exe'))
$java=@(Get-CimInstance Win32_Process -Filter "Name='java.exe'"|Where-Object {$_.ExecutablePath -eq $javaImage})
if($Mode -eq 'Online'){
    if($java.Count -ne 1){throw 'recovery provider unconfirmed'}
    Assert-BoundPort 18181 $java[0].ProcessId
}else{
    $listeners=@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()|Where-Object Port -eq 18181)
    if($listeners.Count -gt 0 -or $java.Count -gt 0){throw 'recovery provider must be stopped'}
}
if($ForBootstrap){
    if($Mode -ne 'Offline'){throw 'Offline bootstrap requires the existing JVM to be stopped'}
    $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
    $caller=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$current.ParentProcessId)
    if(!$caller -or $caller.Name -ine 'node.exe' -or $caller.ParentProcessId -ne $wrapper.ProcessId -or
       !$caller.CommandLine.Contains('recover-native-owner.mjs') -or !$caller.CommandLine.Contains('bootstrap-offline') -or
       !$caller.CommandLine.Contains($RunId.ToString())){throw 'Offline bootstrap requires the actual launcher-owned operator'}
    $capacity=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    if($capacity.AvailableMBytes -lt 768 -or ($capacity.CommitLimit-$capacity.CommittedBytes) -lt 1536MB -or
       [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).AvailableFreeSpace -lt 8GB){throw 'Offline operator resource floor'}
}
Write-Output 'OWNED_RECOVERY_RUNTIME'
