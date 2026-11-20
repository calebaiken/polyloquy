# The parent has the stopped-agency lock and has proved the dedicated database idle.
param([Parameter(Mandatory=$true)][string]$RuntimeRoot,[Parameter(Mandatory=$true)][Guid]$RunId,
      [Parameter(Mandatory=$true)][Guid]$RecoveryId,[Parameter(Mandatory=$true)][long]$AuditEventId)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $RuntimeRoot).Path
$me=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$me.ParentProcessId)
$owner=Get-Content -Raw -LiteralPath (Join-Path $root 'native-launcher-owner.json')|ConvertFrom-Json
$agencyLock=Join-Path $root 'owner-recovery/agency/forum.sqlite.lock'
if(-not $parent -or $parent.Name -ine 'node.exe' -or -not $parent.CommandLine.Contains('recover-native-owner.mjs') -or
   $parent.ParentProcessId -ne $owner.wrapperPid -or $owner.nativeRunId -cne $RunId.ToString() -or
   -not $parent.CommandLine.Contains('bootstrap-offline') -or -not $parent.CommandLine.Contains($RunId.ToString()) -or
   (Get-Content -LiteralPath $agencyLock -Raw).Trim() -cne $parent.ProcessId.ToString()){throw 'guarded stopped-agency parent required'}
. (Join-Path $PSScriptRoot 'native-owner-recovery-permit.ps1')
$dir=Join-Path $root 'owner-recovery'
$witness=Get-Content -Raw -LiteralPath (Join-Path $dir 'stopped-provider.json')|ConvertFrom-Json
$consumed=Get-Content -Raw -LiteralPath (Join-Path $dir 'offline-permit-consumed.json')|ConvertFrom-Json
if($witness.runId -cne $RunId.ToString() -or $witness.recoveryId -cne $RecoveryId.ToString() -or
   $witness.auditEventId -ne $AuditEventId -or $witness.wrapperPid -ne $parent.ParentProcessId -or
   (Test-Path -LiteralPath (Join-Path $dir 'offline-permit.json'))){throw 'offline bootstrap permit binding required'}
# The wrapper consumed the permit at startup. This process measures its own floor immediately before the JVM.
Assert-NativeRecoveryGrant $consumed $witness $consumed.issuedMs
$os=& (Join-Path $PSScriptRoot 'native-owner-recovery-runtime.ps1') -RuntimeRoot $root -RunId $RunId -Mode Offline
if($os -cne 'OWNED_RECOVERY_RUNTIME'){throw 'unbound recovery runtime'}
$purpose=Get-Content -LiteralPath (Join-Path $root 'native-owner-recovery-intent.json') -Raw|ConvertFrom-Json
if($purpose.recoveryId -cne $RecoveryId.ToString() -or $RecoveryId -eq $RunId){throw 'recovery authority identity'}
$db=Get-Content -LiteralPath (Join-Path $root 'postgres-credential.json') -Raw|ConvertFrom-Json
if($db.password -cnotmatch '^[0-9a-f]{64}$' -or $env:POLYLOQUY_FIXTURE_RECOVERY_SECRET -cnotmatch '^[0-9a-f]{64}$'){throw 'unavailable private recovery secret'}
$j=[IO.Path]::GetFullPath((Join-Path $root 'java/jdk-25.0.5+8'))
$kc=[IO.Path]::GetFullPath((Join-Path $root 'identity/keycloak-26.8.2/bin/kc.bat'))
$env:JAVA_HOME=$j
$env:KC_DB='postgres'
$env:KC_DB_URL='jdbc:postgresql://127.0.0.1:15432/polyloquy_identity_lab?ApplicationName=polyloquy-keycloak-lab&sslmode=disable'
$env:KC_DB_USERNAME='polyloquy_identity'
$env:KC_DB_PASSWORD=$db.password
$env:KC_DB_POOL_INITIAL_SIZE='1'
$env:KC_DB_POOL_MIN_SIZE='1'
$env:KC_DB_POOL_MAX_SIZE='3'
$env:JAVA_OPTS='-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true'
if(Test-Path -LiteralPath (Join-Path $root 'native-warm-tools.json')){
    $profileDir=(Resolve-Path -LiteralPath (Join-Path $root 'tool-profile')).Path
    $scratchDir=(Resolve-Path -LiteralPath (Join-Path $root 'tool-temp')).Path
    $env:JAVA_OPTS+=' -Duser.home="'+$profileDir+'" -Djava.io.tmpdir="'+$scratchDir+'"'
    $env:TEMP=$scratchDir
    $env:TMP=$scratchDir
    $env:USERPROFILE=$profileDir
    $env:APPDATA=Join-Path $profileDir 'Roaming'
    $env:LOCALAPPDATA=Join-Path $profileDir 'Local'
}
$env:PATH=(Join-Path $j 'bin')+';'+(Join-Path $env:WINDIR 'System32')
$memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
if($memory.AvailableMBytes -lt 768 -or ($memory.CommitLimit-$memory.CommittedBytes) -lt 1536MB -or
   [IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).AvailableFreeSpace -lt 8GB){throw 'recovery provider resource floor'}
$logs=Join-Path $root 'owner-recovery'
$output=Join-Path $logs 'protected-keycloak-bootstrap.log'
$errors=Join-Path $logs 'protected-keycloak-bootstrap-errors.log'
if($kc -cnotmatch '^[A-Za-z]:[A-Za-z0-9._+ \\-]+$'){throw 'unsupported fixture path for Windows batch command'}
$child=$null
$stdout=$null
$stderr=$null
try {
    $stdout=[IO.File]::Open($output,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $stderr=[IO.File]::Open($errors,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $info=[Diagnostics.ProcessStartInfo]::new((Join-Path $env:WINDIR 'System32/cmd.exe'))
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true
    $info.RedirectStandardError=$true
    $info.Arguments='/D /S /V:OFF /C ""'+$kc+'" bootstrap-admin user --username polyloquy-bootstrap-'+$RecoveryId.ToString()+' --password:env POLYLOQUY_FIXTURE_RECOVERY_SECRET --no-prompt"'
    $child=[Diagnostics.Process]::Start($info)
    $outTask=$child.StandardOutput.BaseStream.CopyToAsync($stdout)
    $errTask=$child.StandardError.BaseStream.CopyToAsync($stderr)
    if(-not $child.WaitForExit(240000)){throw 'recovery administrator timed out'}
    if(-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask,$errTask),5000) -or $child.ExitCode -ne 0){throw 'recovery administrator outcome unconfirmed'}
}finally{
    if($child){try{if(-not $child.HasExited){$child.Kill($true);if(-not $child.WaitForExit(5000)){throw 'recovery child shutdown unconfirmed'}}}finally{$child.Dispose()}}
    if($stdout){$stdout.Dispose()}
    if($stderr){$stderr.Dispose()}
    $env:POLYLOQUY_FIXTURE_RECOVERY_SECRET=$null
    $env:KC_DB_PASSWORD=$null
}
Write-Output 'RECOVERY_COMMAND_FINISHED'
