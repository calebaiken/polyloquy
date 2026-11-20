#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$JavaArchive,
    [Parameter(Mandatory = $true)][string]$KeycloakArchive,
    [Parameter(Mandatory = $true)][string]$PostgresArchive,
    [Parameter(Mandatory = $true)][string]$CancellationFile,
    [Parameter(Mandatory = $true)][Guid]$NativeRunId,
    [switch]$BootstrapRetirement,
    [switch]$PrepareLostOwnerRecovery,
    [string]$WarmControlFile
)
$ErrorActionPreference = 'Stop'
if($PrepareLostOwnerRecovery -and -not $BootstrapRetirement){throw 'Recovery fixture requires initial bootstrap retirement mode.'}
. (Join-Path $PSScriptRoot 'native-keycloak-startup.ps1')
if($WarmControlFile){
    if(-not $PrepareLostOwnerRecovery){throw 'Warm tools require the explicit isolated recovery scenario.'}
    . (Join-Path $PSScriptRoot 'native-warm-tools.ps1')
}
$startupClock=[Diagnostics.Stopwatch]::StartNew()
if (-not $IsWindows) { throw 'This helper is an isolated Windows lab, not a deployment installer.' }
# Fork of the previously verified launcher, preserving its old source/evidence.
# Cancellation is checked before every startup phase. The parent owns Java stop
# during its foreground wait; this helper always attempts PostgreSQL finally.
$appRoot = Split-Path -Parent $PSScriptRoot
$expectedControl = [IO.Path]::GetFullPath((Join-Path $appRoot ('docs/local/native-keycloak-run-' + $NativeRunId.ToString() + '/stop-requested')))
if ([IO.Path]::GetFullPath($CancellationFile) -ne $expectedControl -or -not (Test-Path -LiteralPath (Split-Path -Parent $expectedControl) -PathType Container)) { throw 'Explicit run-bound cancellation path required.' }
function Assert-StartupActive { if (Test-Path -LiteralPath $expectedControl) { throw 'Owned native fixture startup cancelled.' } }
Assert-StartupActive
$packages = @(
    @{ Path = (Resolve-Path -LiteralPath $JavaArchive).Path; Folder = 'java'; Hash = '636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42' },
    @{ Path = (Resolve-Path -LiteralPath $KeycloakArchive).Path; Folder = 'identity'; Hash = '321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3' },
    @{ Path = (Resolve-Path -LiteralPath $PostgresArchive).Path; Folder = 'database'; Hash = 'e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2' }
)
try {
    foreach ($package in $packages) {
        Assert-StartupActive
        # Keep the verified bytes open without write/delete sharing until extraction.
        $package.Stream = [IO.File]::OpenRead($package.Path)
        if ((Get-FileHash -InputStream $package.Stream -Algorithm SHA256).Hash.ToLowerInvariant() -ne $package.Hash) { throw 'Pinned package checksum mismatch; nothing executed.' }
        $package.Stream.Position = 0
    }
    foreach ($port in @(18181, 15432)) {
        $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
        try { $listener.Start() } finally { $listener.Stop() }
    }
    $appRoot = Split-Path -Parent $PSScriptRoot
    $labRoot = Join-Path (Join-Path $appRoot 'docs\local') ('keycloak-postgres-runtime-' + [Guid]::NewGuid().ToString())
    [System.IO.Directory]::CreateDirectory($labRoot) | Out-Null
    # Protect the whole fresh fixture before writing any synthetic credentials or databases.
    $acl = Get-Acl -LiteralPath $labRoot
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @([System.Security.Principal.WindowsIdentity]::GetCurrent().User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    }
    Set-Acl -LiteralPath $labRoot -AclObject $acl
    @{nativeRunId=$NativeRunId.ToString();wrapperPid=$PID;createdAt=[DateTime]::UtcNow.ToString('o');cancellationFile=$expectedControl} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $labRoot 'native-launcher-owner.json')
    if($PrepareLostOwnerRecovery){
        $intent=@{kind='Fresh disposable owner factor recovery';runId=$NativeRunId.ToString();wrapperPid=$PID;recoveryId=[guid]::NewGuid().ToString()}
        $intent | ConvertTo-Json | Out-File -NoClobber -LiteralPath (Join-Path $labRoot 'native-owner-recovery-intent.json')
    }
    $startupPhases=[Collections.Generic.List[object]]::new()
    function Publish-StartupPhase([ValidateSet('prepare','postgres','identity')][string]$Phase){
        $sequence=$startupPhases.Count+1
        $elapsed=if($sequence -eq 1){0}else{$startupClock.ElapsedMilliseconds}
        $startupPhases.Add([pscustomobject]@{sequence=$sequence;phase=$Phase;elapsedMs=$elapsed})
        $frame=@{version=1;nativeRunId=$NativeRunId.ToString();wrapperPid=$PID;phases=$startupPhases.ToArray()}
        $phasePath=Join-Path $labRoot 'native-startup-phases.json'
        $temporary=Join-Path $labRoot 'native-startup-phases.tmp'
        [IO.File]::WriteAllText($temporary,($frame | ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
        [IO.File]::Move($temporary,$phasePath,$true)
    }
    function Wait-StartupPermit([ValidateSet(2,3)][int]$Sequence){
        Wait-NativeStartupPermit -CancellationFile $expectedControl -NativeRunId $NativeRunId -WrapperPid $PID -Sequence $Sequence -Clock $startupClock -JournalFile (Join-Path $labRoot 'native-startup-phases.json')
    }
    Publish-StartupPhase 'prepare'
    $volume = Get-NativeFixtureVolume $labRoot
    $projection = Measure-NativeVendorAllocation $packages $volume.ClusterBytes
    $warmSavedEnvironment=@{}
    $nativeNode=$null
    if($WarmControlFile){
        $controlDir=Join-Path $appRoot 'docs/local/native-bootstrap-v17'
        $control=(Get-Item -LiteralPath $WarmControlFile)
        if($control.Directory.FullName -ine [IO.Path]::GetFullPath($controlDir) -or $control.Length -gt 4096 -or
            ($control.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected warm tools control'}
        $warm=Get-Content -Raw -LiteralPath $control.FullName | ConvertFrom-Json
        $me=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
        $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$me.ParentProcessId)
        $keeper=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$warm.keeperPid)
        $cache=[IO.Path]::GetFullPath((Join-Path $appRoot '../../.tooling/identity-test'))
        if($warm.schema -ne 1 -or $warm.mode -cne 'TRUSTED_WORKSPACE_TOOLS' -or $control.Name -cne ('warm-control-'+[guid]::Parse($warm.id).ToString()+'.json') -or
           $warm.archiveRoot -ine $cache -or $warm.javaFiles -ne 431 -or $warm.postgresFiles -ne 1588 -or !$keeper -or !$parent -or
           $parent.ParentProcessId -ne $keeper.ProcessId -or $parent.Name -ine 'node.exe' -or $keeper.Name -ine 'pwsh.exe' -or
           !$keeper.CommandLine.Contains('run-v17.ps1') -or $parent.CommandLine -notmatch 'verify-native-keycloak\.mjs' -or
           [IO.Path]::GetDirectoryName($packages[0].Path) -ine $cache){throw 'Warm tools keeper binding failed'}
        $nativeNode=$parent.ExecutablePath
        $warmLease=Start-NativeWarmToolLease -ArchiveRoot $cache
        try{
            $warmBytes=Get-NativeWarmProjectionBytes $warmLease
            $required=$projection.Packages['identity']+$warmBytes
            $current=Get-NativeFixtureVolume $labRoot
            $budget=Get-NativeExtractionBudget $current.AvailableBytes $required
            @{nativeRunId=$NativeRunId.ToString();mode='TRUSTED_WORKSPACE_TOOLS';budget=$budget;
                privateToolBytes=$warmBytes;privateKeycloakBytes=$projection.Packages['identity'];clusterBytes=$volume.ClusterBytes} |
                ConvertTo-Json -Depth 4 | Out-File -LiteralPath (Join-Path $labRoot 'native-extraction-space.json') -NoClobber
            if(!$budget.admitted){throw 'RESOURCE_FLOOR_REFUSED: warm projection, private Keycloak and scratch do not fit'}
            $private=Initialize-NativeWarmTools $warmLease $labRoot
            if ($private.PrivateFiles -ne 94 -or $private.ProjectedBytes -ne $warmBytes) {throw 'Incomplete private executable projection'}
            if(!(Test-NativeWarmToolLease $warmLease)){throw 'Warm tool projection could not be reverified'}
            $warmPgBin=$warmLease.PostgresBin
        }finally{ Close-NativeWarmToolLease $warmLease }
        # The separate outer keeper retains read leases throughout process shutdown.
        $packagesToExtract=@($packages | Where-Object Folder -ceq 'identity')
        $remaining=[long]$projection.Packages['identity']
        foreach($dir in @('tool-temp','tool-profile','tool-profile/Roaming','tool-profile/Local')){
            $newDir=Join-Path $labRoot $dir
            if(Test-Path -LiteralPath $newDir){throw 'Unexpected existing warm tool state'}
            [IO.Directory]::CreateDirectory($newDir)|Out-Null
        }
        @{schema=1;mode='TRUSTED_WORKSPACE_TOOLS';runId=$NativeRunId.ToString();wrapperPid=$PID;
            control=$control.FullName;controlId=$warm.id;keeperPid=$warm.keeperPid} |
            ConvertTo-Json | Out-File -LiteralPath (Join-Path $labRoot 'native-warm-tools.json') -NoClobber
    }else{
        $packagesToExtract=$packages
        $remaining=$projection.Bytes
    }
    function Get-CurrentExtractionBudget([long]$RemainingBytes) {
        $current = Get-NativeFixtureVolume $labRoot
        if ($current.Root -cne $volume.Root -or $current.ClusterBytes -ne $volume.ClusterBytes) {
            throw 'The extraction volume changed during startup.'
        }
        return Get-NativeExtractionBudget $current.AvailableBytes $RemainingBytes
    }
    foreach ($package in $packagesToExtract) {
        Assert-StartupActive
        $budget = Get-CurrentExtractionBudget $remaining
        if (!$WarmControlFile -and $remaining -eq $projection.Bytes) {
            @{ nativeRunId = $NativeRunId.ToString(); clusterBytes = $volume.ClusterBytes; volume = $volume.Root
               budget = $budget; packageBytes = $projection.Packages } | ConvertTo-Json -Depth 4 |
                Set-Content -LiteralPath (Join-Path $labRoot 'native-extraction-space.json')
        }
        if (!$budget.admitted) { throw 'RESOURCE_FLOOR_REFUSED: vendor allocation and runtime scratch would cross the 8 GiB disk floor.' }
        $target = Join-Path $labRoot $package.Folder
        if (Test-Path -LiteralPath $target) { throw 'Fresh vendor extraction target already exists.' }
        $zip = [IO.Compression.ZipArchive]::new($package.Stream, [IO.Compression.ZipArchiveMode]::Read, $true)
        try {
            if ($package.Folder -ceq 'database') {
                Expand-NativePostgresRuntime $zip $target
            } else {
                [IO.Compression.ZipFileExtensions]::ExtractToDirectory($zip, $target)
            }
        } finally { $zip.Dispose() }
        $remaining -= $projection.Packages[$package.Folder]
    }
    if (!(Get-CurrentExtractionBudget 0).admitted) { throw 'RESOURCE_FLOOR_REFUSED: insufficient runtime scratch after extraction.' }
} finally {
    foreach ($package in $packages) {
        if ($package.ContainsKey('Stream')) { $package.Stream.Dispose() }
    }
}
Assert-StartupActive
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
$javaPath = Join-Path $labRoot 'java\jdk-25.0.5+8'
$identityCommand = Join-Path $labRoot 'identity\keycloak-26.8.2\bin\kc.bat'
$pgBin = Join-Path $labRoot 'database\pgsql\bin'
$pgControl = Join-Path $pgBin 'pg_ctl.exe'
$pgData = Join-Path $labRoot 'pgdata'
if($WarmControlFile){
    foreach($key in @('PATH','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA')){
        $warmSavedEnvironment[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
    }
    $env:PATH=@($pgBin,(Join-Path $env:WINDIR 'System32'),$warmPgBin,$PSHOME,(Split-Path -Parent $nativeNode)) -join ';'
    $env:TEMP=Join-Path $labRoot 'tool-temp'
    $env:TMP=$env:TEMP
    $env:USERPROFILE=Join-Path $labRoot 'tool-profile'
    $env:APPDATA=Join-Path $env:USERPROFILE 'Roaming'
    $env:LOCALAPPDATA=Join-Path $env:USERPROFILE 'Local'
}
foreach ($required in @((Join-Path $javaPath 'bin\java.exe'), $identityCommand, $pgControl, (Join-Path $pgBin 'initdb.exe'), (Join-Path $pgBin 'psql.exe'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Verified archive layout differs from the pinned packages.' }
}
Publish-StartupPhase 'postgres'
Wait-StartupPermit 2
$adminPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$databasePassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$adminPasswordFile = Join-Path $labRoot 'postgres-admin-password.txt'
[System.IO.File]::WriteAllText($adminPasswordFile, $adminPassword + "`n", [System.Text.UTF8Encoding]::new($false))
@{ password = $databasePassword; scope = 'Synthetic isolated PostgreSQL fixture only' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $labRoot 'postgres-credential.json')
$credentialPath = Join-Path $labRoot 'bootstrap.json'
$bootstrapName = if ($BootstrapRetirement) { 'polyloquy-bootstrap-' + $NativeRunId.ToString() } else { 'polyloquy-local-test' }
@{ username = $bootstrapName; password = $password; scope = 'Disposable loopback lab only; never a real owner credential'; database = @{ mode = 'postgresql'; version = '18.6'; host = '127.0.0.1'; port = 15432; name = 'polyloquy_identity_lab'; username = 'polyloquy_identity'; applicationName = 'polyloquy-keycloak-lab' } } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $credentialPath
$processRecord = @{ wrapperPid = $PID; startedAt = [DateTime]::UtcNow.ToString('o'); bind = '127.0.0.1'; port = 18181; version = '26.8.2'; database = 'PostgreSQL18.6, loopback15432, synthetic isolated cluster'; productionAcceptance = $false; postgresStarted = $false }
function Save-ProcessRecord { $processRecord | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $labRoot 'process.json') }
function Invoke-PgControl([string[]]$Arguments, [string]$Receipt) {
    # Wait for pg_ctl itself, not PowerShell's inherited native output streams.
    $controlInfo = [System.Diagnostics.ProcessStartInfo]::new($pgControl)
    $controlInfo.UseShellExecute = $false
    $controlInfo.CreateNoWindow = $true
    foreach ($argument in $Arguments) { $controlInfo.ArgumentList.Add($argument) }
    $controlProcess = [System.Diagnostics.Process]::Start($controlInfo)
    try {
        if (-not $controlProcess.WaitForExit(35000)) { $controlProcess.Kill(); throw 'Owned pg_ctl exceeded its bounded wait; server state must still be inspected.' }
        $controlCode = $controlProcess.ExitCode
        @{ at = [DateTime]::UtcNow.ToString('o'); exitCode = $controlCode; arguments = $Arguments } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $labRoot $Receipt)
        return $controlCode
    } finally { $controlProcess.Dispose() }
}
function Invoke-LocalSql([string]$Sql, [string]$Database = 'postgres') {
    $info = [System.Diagnostics.ProcessStartInfo]::new((Join-Path $pgBin 'psql.exe'))
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($key in @($info.Environment.Keys)) { if ($key.StartsWith('PG', [StringComparison]::OrdinalIgnoreCase)) { $info.Environment.Remove($key) | Out-Null } }
    $info.Environment['PGPASSWORD'] = $adminPassword
    $info.Environment['PGCONNECT_TIMEOUT'] = '5'
    $info.Environment['PGSSLMODE'] = 'disable'
    foreach ($arg in @('-X','-w','-h','127.0.0.1','-p','15432','-U','polyloquy_lab_admin','-d',$Database,'-At','-v','ON_ERROR_STOP=1')) { $info.ArgumentList.Add($arg) }
    $sqlProcess = [System.Diagnostics.Process]::Start($info)
    try {
        $outTask = $sqlProcess.StandardOutput.ReadToEndAsync()
        $errorTask = $sqlProcess.StandardError.ReadToEndAsync()
        $sqlProcess.StandardInput.WriteLine($Sql)
        $sqlProcess.StandardInput.Close()
        if (-not $sqlProcess.WaitForExit(20000)) { $sqlProcess.Kill($true); throw 'Owned fixture SQL command exceeded its time limit.' }
        $output = $outTask.GetAwaiter().GetResult()
        $diagnostic = $errorTask.GetAwaiter().GetResult()
        if ($sqlProcess.ExitCode -ne 0) { throw 'Fixture SQL command failed; credential-bearing SQL and diagnostics suppressed.' }
        return $output.Trim()
    } finally { $sqlProcess.Dispose() }
}
$pgStarted = $false
$pgStartAttempted = $false
$savedEnvironment = @{}
foreach ($name in @('JAVA_HOME','JAVA_OPTS','KC_BOOTSTRAP_ADMIN_USERNAME','KC_BOOTSTRAP_ADMIN_PASSWORD','KC_DB','KC_DB_URL','KC_DB_USERNAME','KC_DB_PASSWORD','KC_DB_POOL_INITIAL_SIZE','KC_DB_POOL_MIN_SIZE','KC_DB_POOL_MAX_SIZE')) { $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    Save-ProcessRecord
    Assert-StartupActive
    & (Join-Path $pgBin 'initdb.exe') -D $pgData --username=polyloquy_lab_admin --pwfile=$adminPasswordFile --auth=scram-sha-256 --encoding=UTF8 --locale=C *> (Join-Path $labRoot 'initdb.log')
    if ($LASTEXITCODE -ne 0) { throw 'Fresh PostgreSQL cluster initialization failed; inspect the protected local log.' }
    @"
listen_addresses = '127.0.0.1'
port = 15432
max_connections = 12
shared_buffers = '16MB'
work_mem = '1MB'
maintenance_work_mem = '16MB'
max_parallel_workers = 0
max_worker_processes = 2
password_encryption = 'scram-sha-256'
ssl = off
log_statement = 'none'
log_min_error_statement = 'fatal'
log_connections = off
log_disconnections = off
fsync = on
synchronous_commit = on
full_page_writes = on
"@ | Add-Content -LiteralPath (Join-Path $pgData 'postgresql.conf')
    @"
host polyloquy_identity_lab polyloquy_identity 127.0.0.1/32 scram-sha-256
host all polyloquy_lab_admin 127.0.0.1/32 scram-sha-256
host all all 0.0.0.0/0 reject
host all all ::0/0 reject
"@ | Set-Content -LiteralPath (Join-Path $pgData 'pg_hba.conf')
    Assert-StartupActive
    $pgStartAttempted = $true
    $startCode = Invoke-PgControl @('-D', $pgData, '-l', (Join-Path $labRoot 'postgres.log'), '-w', '-t', '30', 'start') 'postgres-start.json'
    if ($startCode -ne 0) { throw 'Isolated PostgreSQL startup failed; inspect the protected local log.' }
    $pgStarted = $true
    Assert-StartupActive
    $postmasterLines = [System.IO.File]::ReadAllLines((Join-Path $pgData 'postmaster.pid'))
    $postmasterPid = [int]$postmasterLines[0]
    $postmasterProcess = [System.Diagnostics.Process]::GetProcessById($postmasterPid)
    try { $postmasterExe = $postmasterProcess.MainModule.FileName } finally { $postmasterProcess.Dispose() }
    if ($postmasterExe -ne (Join-Path $pgBin 'postgres.exe') -or [System.IO.Path]::GetFullPath($postmasterLines[1]) -ne [System.IO.Path]::GetFullPath($pgData)) { throw 'PostgreSQL process ownership does not match this fresh fixture.' }
    $processRecord.postgresStarted = $true
    $processRecord.postgresPid = $postmasterPid
    $processRecord.postgresExecutable = $postmasterExe
    Save-ProcessRecord
    Assert-StartupActive
    Invoke-LocalSql "CREATE ROLE polyloquy_identity LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$databasePassword';`nCREATE DATABASE polyloquy_identity_lab OWNER polyloquy_identity;`nREVOKE CONNECT ON DATABASE polyloquy_identity_lab FROM PUBLIC;`nGRANT CONNECT ON DATABASE polyloquy_identity_lab TO polyloquy_identity;" | Out-Null
    Invoke-LocalSql 'REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE, CREATE ON SCHEMA public TO polyloquy_identity;' 'polyloquy_identity_lab' | Out-Null
    Assert-StartupActive
    $databaseReadback = Invoke-LocalSql "SELECT json_build_object('version',current_setting('server_version'),'listen',current_setting('listen_addresses'),'port',current_setting('port'),'passwordEncryption',current_setting('password_encryption'),'maxConnections',current_setting('max_connections'),'fsync',current_setting('fsync'),'synchronousCommit',current_setting('synchronous_commit'),'fullPageWrites',current_setting('full_page_writes'),'hbaErrors',(SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL),'scramSecret',(SELECT left(rolpassword,13) = 'SCRAM-SHA-256' FROM pg_authid WHERE rolname='polyloquy_identity'));"
    [System.IO.File]::WriteAllText((Join-Path $labRoot 'postgres-admin-readback.json'), $databaseReadback + "`n", [System.Text.UTF8Encoding]::new($false))
    $env:JAVA_HOME = $javaPath
    $env:JAVA_OPTS = '-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true'
    if($WarmControlFile){$env:JAVA_OPTS+=' -Duser.home="'+$env:USERPROFILE+'" -Djava.io.tmpdir="'+$env:TEMP+'"'}
    $env:KC_BOOTSTRAP_ADMIN_USERNAME = $bootstrapName
    $env:KC_BOOTSTRAP_ADMIN_PASSWORD = $password
    $env:KC_DB = 'postgres'
    $env:KC_DB_URL = 'jdbc:postgresql://127.0.0.1:15432/polyloquy_identity_lab?ApplicationName=polyloquy-keycloak-lab&sslmode=disable'
    $env:KC_DB_USERNAME = 'polyloquy_identity'
    $env:KC_DB_PASSWORD = $databasePassword
    $env:KC_DB_POOL_INITIAL_SIZE = '1'
    $env:KC_DB_POOL_MIN_SIZE = '1'
    $env:KC_DB_POOL_MAX_SIZE = '3'
    Write-Output "Starting the isolated PostgreSQL identity lab. Credential FILE: $credentialPath"
    Write-Output "Runtime log: $(Join-Path $labRoot 'runtime.log')"
    Assert-StartupActive
    Publish-StartupPhase 'identity'
    Wait-StartupPermit 3
    & $identityCommand start-dev --http-host=127.0.0.1 --http-port=18181 --hostname=http://127.0.0.1:18181 --cache=local --health-enabled=false --metrics-enabled=false *> (Join-Path $labRoot 'runtime.log')
    $processRecord.identityExitCode = $LASTEXITCODE
    $maintenance=Join-Path $labRoot 'native-owner-recovery-maintenance.json'
    if($PrepareLostOwnerRecovery -and (Test-Path -LiteralPath $maintenance) -and -not (Test-Path -LiteralPath $expectedControl)){
        $request=Get-Content -LiteralPath $maintenance -Raw|ConvertFrom-Json
        if($request.runId -cne $NativeRunId.ToString() -or $request.recoveryId -cne $intent.recoveryId -or [long]$request.auditEventId -lt 1){throw 'invalid recovery handoff'}
        . (Join-Path $PSScriptRoot 'native-owner-recovery-permit.ps1')
        Wait-NativeOwnerOfflinePermit $labRoot $NativeRunId ([guid]$intent.recoveryId) ([long]$request.auditEventId) $expectedControl
        $tool=Join-Path $PSScriptRoot 'recover-native-owner.mjs'
        if(!$nativeNode){$nativeNode=(Get-Command node -CommandType Application).Source}
        $reply=& $nativeNode --max-old-space-size=128 $tool bootstrap-offline $labRoot $NativeRunId.ToString() $request.auditEventId
        if($LASTEXITCODE -ne 0 -or ($reply|ConvertFrom-Json).status -cne 'OFFLINE_AUTHORITY_CONFIRMED'){throw 'offline owner recovery authority unconfirmed'}
        Assert-StartupActive
        $memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
        if($memory.AvailableMBytes -lt 768 -or ($memory.CommitLimit-$memory.CommittedBytes) -lt 1536MB -or
           [IO.DriveInfo]::new([IO.Path]::GetPathRoot($labRoot)).AvailableFreeSpace -lt 8GB){throw 'recovery restart resource floor'}
        $env:KC_BOOTSTRAP_ADMIN_USERNAME=$null
        $env:KC_BOOTSTRAP_ADMIN_PASSWORD=$null
        & $identityCommand start-dev --http-host=127.0.0.1 --http-port=18181 --hostname=http://127.0.0.1:18181 --cache=local --health-enabled=false --metrics-enabled=false *> (Join-Path $labRoot 'protected-recovery-restart.log')
        $processRecord.recoveryIdentityExitCode=$LASTEXITCODE
    } elseif ($processRecord.identityExitCode -ne 0) { throw 'Identity lab stopped with an error; inspect its protected local runtime log.' }
} finally {
    foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process') }
    try { if ($pgStartAttempted) {
        $beforeStopCode = Invoke-PgControl @('-D', $pgData, 'status') 'postgres-status-before-stop.json'
        if ($beforeStopCode -eq 3) { $processRecord.postgresStopped = $true }
        else {
            # Recheck the live executable and data directory before stopping only this fixture.
            $stopLines = [System.IO.File]::ReadAllLines((Join-Path $pgData 'postmaster.pid'))
            $stopProcess = [System.Diagnostics.Process]::GetProcessById([int]$stopLines[0])
            try { $stopExe = $stopProcess.MainModule.FileName } finally { $stopProcess.Dispose() }
            if ($stopExe -eq (Join-Path $pgBin 'postgres.exe') -and [System.IO.Path]::GetFullPath($stopLines[1]) -eq [System.IO.Path]::GetFullPath($pgData)) {
                $processRecord.postgresStopExitCode = Invoke-PgControl @('-D', $pgData, '-m', 'fast', '-w', '-t', '30', 'stop') 'postgres-stop.json'
                $afterStopCode = Invoke-PgControl @('-D', $pgData, 'status') 'postgres-status-after-stop.json'
                $processRecord.postgresStopped = ($processRecord.postgresStopExitCode -eq 0 -and $afterStopCode -eq 3)
            } else { $processRecord.postgresStopped = $false; $processRecord.stopRefused = 'Live process ownership changed; unrelated process preserved' }
        }
    } } catch {
        $processRecord.postgresStopped = $false
        $processRecord.postgresCleanupFailure = 'Owned fixture cleanup could not be confirmed; protected logs and process binding require operator inspection'
    } finally {
        $processRecord.finishedAt = [DateTime]::UtcNow.ToString('o')
        Save-ProcessRecord
        foreach($key in $warmSavedEnvironment.Keys){[Environment]::SetEnvironmentVariable($key,$warmSavedEnvironment[$key],'Process')}
        $adminPassword = $null
        $databasePassword = $null
        $password = $null
    }
    if ($pgStartAttempted -and -not $processRecord.postgresStopped) { throw 'Owned PostgreSQL cleanup is incomplete; do not report a passed fixture lifecycle.' }
}
