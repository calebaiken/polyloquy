#Requires -Version 7.2
[CmdletBinding(DefaultParameterSetName = 'Archives')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Archives')][string]$JavaArchive,
    [Parameter(Mandatory, ParameterSetName = 'Archives')][string]$KeycloakArchive,
    [Parameter(Mandatory, ParameterSetName = 'Archives')][string]$PostgresArchive,
    [Parameter(Mandatory, ParameterSetName = 'Prepare')][switch]$PrepareCompact,
    [Parameter(Mandatory, ParameterSetName = 'Prepared')][string]$PreparedDirectory,
    [Parameter(Mandatory, ParameterSetName = 'Prepared')][ValidatePattern('^[a-f0-9]{64}$')][string]$RuntimeSha256,
    [Parameter(ParameterSetName = 'Prepared')][Parameter(ParameterSetName = 'Archives')][switch]$Https
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This helper is an isolated Windows lab, not a deployment installer.' }
$appRoot = Split-Path -Parent $PSScriptRoot
$stageHelper = Join-Path $PSScriptRoot 'stage-windows-identity.py'
if ($PSCmdlet.ParameterSetName -eq 'Archives') {
    $packages = @(
        @{ Path = (Resolve-Path -LiteralPath $JavaArchive).Path; Folder = 'java'; Hash = '636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42' },
        @{ Path = (Resolve-Path -LiteralPath $KeycloakArchive).Path; Folder = 'identity'; Hash = '321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3' },
        @{ Path = (Resolve-Path -LiteralPath $PostgresArchive).Path; Folder = 'database'; Hash = 'e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2' }
    )
    foreach ($package in $packages) {
        if ((Get-FileHash -LiteralPath $package.Path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $package.Hash) { throw 'Pinned package checksum mismatch; nothing executed.' }
    }
}
if ($PSCmdlet.ParameterSetName -eq 'Prepared') {
    $labRoot = (Resolve-Path -LiteralPath $PreparedDirectory).Path
    $acl = Get-Acl -LiteralPath $labRoot
    $allowed = @([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18')
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or
        $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'Expected the private fixture directory' }
    foreach ($rule in $rules) {
        if ($rule.IdentityReference.Value -notin $allowed -or $rule.IsInherited -or
            $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or
            $rule.InheritanceFlags -ne 'ContainerInherit,ObjectInherit' -or $rule.PropagationFlags -ne 'None') {
            throw 'Private fixture permissions changed'
        }
    }
    & python -I -S -B $stageHelper $labRoot --verify $RuntimeSha256
    if ($LASTEXITCODE) { throw 'Staged runtime verification failed' }
} else {
    $labRoot = Join-Path (Join-Path $appRoot 'docs\local') ('keycloak-postgres-runtime-' + [Guid]::NewGuid().ToString())
    [System.IO.Directory]::CreateDirectory($labRoot) | Out-Null
    # Protect the whole fresh fixture before writing any synthetic credentials or databases.
    $acl = Get-Acl -LiteralPath $labRoot
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @([System.Security.Principal.WindowsIdentity]::GetCurrent().User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    }
    Set-Acl -LiteralPath $labRoot -AclObject $acl
    if ($PrepareCompact) {
        Write-Output "Prepared directory $labRoot"
        & python -I -S -B $stageHelper $labRoot --download
        if ($LASTEXITCODE) { throw 'Compact runtime preparation failed' }
        return
    }
    foreach ($package in $packages) { Expand-Archive -LiteralPath $package.Path -DestinationPath (Join-Path $labRoot $package.Folder) }
}
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
foreach ($port in @(18181, 15432)) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
    try { $listener.Start() } finally { $listener.Stop() }
}
if ($Https -or $PreparedDirectory) {
    $os = Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory,FreePhysicalMemory
    $drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($labRoot))
    if ($os.FreeVirtualMemory -lt 1536 * 1024 -or $os.FreePhysicalMemory -lt 1024 * 1024 -or
        $drive.AvailableFreeSpace -lt 420MB) { throw 'Insufficient resources for the isolated identity lab' }
}
if ($Https) {
    $cert = Join-Path $labRoot 'issuer.crt'
    $key = Join-Path $labRoot 'issuer.key'
    $openssl = Join-Path $env:ProgramFiles 'Git\mingw64\bin\openssl.exe'
    & $openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj '/CN=Disposable identity lab' -addext 'subjectAltName=IP:127.0.0.1' -out $cert -keyout $key *> (Join-Path $labRoot 'certificate.log')
    if ($LASTEXITCODE) { throw 'Unable to create the disposable identity certificate' }
}
$javaPath = Join-Path $labRoot 'java\jdk-25.0.5+8'
$identityCommand = Join-Path $labRoot 'identity\keycloak-26.8.2\bin\kc.bat'
$pgBin = Join-Path $labRoot 'database\pgsql\bin'
$pgControl = Join-Path $pgBin 'pg_ctl.exe'
$pgData = Join-Path $labRoot 'pgdata'
foreach ($required in @((Join-Path $javaPath 'bin\java.exe'), $identityCommand, $pgControl, (Join-Path $pgBin 'initdb.exe'), (Join-Path $pgBin 'psql.exe'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Verified archive layout differs from the pinned packages.' }
}
$adminPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$databasePassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
$adminPasswordFile = Join-Path $labRoot 'postgres-admin-password.txt'
[System.IO.File]::WriteAllText($adminPasswordFile, $adminPassword + "`n", [System.Text.UTF8Encoding]::new($false))
@{ password = $databasePassword; scope = 'Synthetic isolated PostgreSQL fixture only' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $labRoot 'postgres-credential.json')
$credentialPath = Join-Path $labRoot 'bootstrap.json'
@{ username = 'polyloquy-local-test'; password = $password; scope = 'Disposable loopback lab only; never a real owner credential'; database = @{ mode = 'postgresql'; version = '18.6'; host = '127.0.0.1'; port = 15432; name = 'polyloquy_identity_lab'; username = 'polyloquy_identity'; applicationName = 'polyloquy-keycloak-lab' } } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $credentialPath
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
    # Ignore machine-wide provider, proxy and debugger options in the local lab.
    foreach ($entry in @(Get-ChildItem Env:)) {
        if ($entry.Name -match '^(KC_|KCKEY_|QUARKUS_|PG|JAVA_TOOL_OPTIONS$|JAVA_OPTS_APPEND$|JDK_JAVA_OPTIONS$|_JAVA_OPTIONS$|DEBUG$)') {
            $savedEnvironment[$entry.Name] = $entry.Value
            [Environment]::SetEnvironmentVariable($entry.Name, $null, 'Process')
        }
    }
    Save-ProcessRecord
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
    $pgStartAttempted = $true
    $startCode = Invoke-PgControl @('-D', $pgData, '-l', (Join-Path $labRoot 'postgres.log'), '-w', '-t', '30', 'start') 'postgres-start.json'
    if ($startCode -ne 0) { throw 'Isolated PostgreSQL startup failed; inspect the protected local log.' }
    $pgStarted = $true
    $postmasterLines = [System.IO.File]::ReadAllLines((Join-Path $pgData 'postmaster.pid'))
    $postmasterPid = [int]$postmasterLines[0]
    $postmasterProcess = [System.Diagnostics.Process]::GetProcessById($postmasterPid)
    try { $postmasterExe = $postmasterProcess.MainModule.FileName } finally { $postmasterProcess.Dispose() }
    if ($postmasterExe -ne (Join-Path $pgBin 'postgres.exe') -or [System.IO.Path]::GetFullPath($postmasterLines[1]) -ne [System.IO.Path]::GetFullPath($pgData)) { throw 'PostgreSQL process ownership does not match this fresh fixture.' }
    $processRecord.postgresStarted = $true
    $processRecord.postgresPid = $postmasterPid
    $processRecord.postgresExecutable = $postmasterExe
    Save-ProcessRecord
    Invoke-LocalSql "CREATE ROLE polyloquy_identity LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$databasePassword';`nCREATE DATABASE polyloquy_identity_lab OWNER polyloquy_identity;`nREVOKE CONNECT ON DATABASE polyloquy_identity_lab FROM PUBLIC;`nGRANT CONNECT ON DATABASE polyloquy_identity_lab TO polyloquy_identity;" | Out-Null
    Invoke-LocalSql 'REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE, CREATE ON SCHEMA public TO polyloquy_identity;' 'polyloquy_identity_lab' | Out-Null
    $databaseReadback = Invoke-LocalSql "SELECT json_build_object('version',current_setting('server_version'),'listen',current_setting('listen_addresses'),'port',current_setting('port'),'passwordEncryption',current_setting('password_encryption'),'maxConnections',current_setting('max_connections'),'fsync',current_setting('fsync'),'synchronousCommit',current_setting('synchronous_commit'),'fullPageWrites',current_setting('full_page_writes'),'hbaErrors',(SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL),'scramSecret',(SELECT left(rolpassword,13) = 'SCRAM-SHA-256' FROM pg_authid WHERE rolname='polyloquy_identity'));"
    [System.IO.File]::WriteAllText((Join-Path $labRoot 'postgres-admin-readback.json'), $databaseReadback + "`n", [System.Text.UTF8Encoding]::new($false))
    $env:JAVA_HOME = $javaPath
    $env:JAVA_OPTS = '-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true'
    $env:KC_BOOTSTRAP_ADMIN_USERNAME = 'polyloquy-local-test'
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
    if ($Https) {
        $processRecord.transport = 'https'
        Save-ProcessRecord
        & $identityCommand start --http-enabled=false --http-host=127.0.0.1 --https-port=18181 --hostname=https://127.0.0.1:18181 "--https-certificate-file=$cert" "--https-certificate-key-file=$key" --cache=local --health-enabled=false --metrics-enabled=false *> (Join-Path $labRoot 'runtime.log')
    } else {
        & $identityCommand start-dev --http-host=127.0.0.1 --http-port=18181 --hostname=http://127.0.0.1:18181 --cache=local --health-enabled=false --metrics-enabled=false *> (Join-Path $labRoot 'runtime.log')
    }
    $processRecord.identityExitCode = $LASTEXITCODE
    if ($LASTEXITCODE -ne 0) { throw 'Identity lab stopped with an error; inspect its protected local runtime log.' }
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
        $adminPassword = $null
        $databasePassword = $null
        $password = $null
    }
    if ($pgStartAttempted -and -not $processRecord.postgresStopped) { throw 'Owned PostgreSQL cleanup is incomplete; do not report a passed fixture lifecycle.' }
}
