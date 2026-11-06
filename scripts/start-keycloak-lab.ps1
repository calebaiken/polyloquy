#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$JavaArchive,
    [Parameter(Mandatory = $true)][string]$KeycloakArchive
)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This helper is the Windows-only isolated protocol lab.' }
$javaZip = (Resolve-Path -LiteralPath $JavaArchive).Path
$identityZip = (Resolve-Path -LiteralPath $KeycloakArchive).Path
if ((Get-FileHash -LiteralPath $javaZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne '636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42') { throw 'Pinned Java25.0.5+8 archive checksum mismatch.' }
if ((Get-FileHash -LiteralPath $identityZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne '321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3') { throw 'Pinned Keycloak26.8.2 archive checksum mismatch.' }
$probe = [System.Net.Sockets.TcpClient]::new()
try {
    $probe.ConnectAsync('127.0.0.1', 18181).Wait(1500) | Out-Null
    if ($probe.Connected) { throw 'The lab port is in use; preserve the existing process.' }
} catch {
    if ($probe.Connected) { throw }
} finally { $probe.Dispose() }
$appRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $appRoot 'docs\local'
[System.IO.Directory]::CreateDirectory($localRoot) | Out-Null
$labRoot = Join-Path $localRoot ('keycloak-runtime-' + [Guid]::NewGuid().ToString())
[System.IO.Directory]::CreateDirectory($labRoot) | Out-Null
Expand-Archive -LiteralPath $javaZip -DestinationPath (Join-Path $labRoot 'java')
Expand-Archive -LiteralPath $identityZip -DestinationPath (Join-Path $labRoot 'identity')
[GC]::Collect()
[GC]::WaitForPendingFinalizers()
$javaPath = Join-Path $labRoot 'java\jdk-25.0.5+8'
$identityCommand = Join-Path $labRoot 'identity\keycloak-26.8.2\bin\kc.bat'
if (-not (Test-Path -LiteralPath (Join-Path $javaPath 'bin\java.exe')) -or -not (Test-Path -LiteralPath $identityCommand)) { throw 'Verified archive layout differs from pinned package.' }
$credentialPath = Join-Path $labRoot 'bootstrap.json'
$password = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
@{ username = 'polyloquy-local-test'; password = $password; scope = 'Disposable loopback lab only; never a real owner credential' } | ConvertTo-Json | Set-Content -LiteralPath $credentialPath
# This one newly created fixture file belongs only to the current Windows user and SYSTEM.
$acl = Get-Acl -LiteralPath $credentialPath
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @([System.Security.Principal.WindowsIdentity]::GetCurrent().User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
}
Set-Acl -LiteralPath $credentialPath -AclObject $acl
$savedEnvironment = @{}
foreach ($name in @('JAVA_HOME','JAVA_OPTS','KC_BOOTSTRAP_ADMIN_USERNAME','KC_BOOTSTRAP_ADMIN_PASSWORD')) { $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $env:JAVA_HOME = $javaPath
    $env:JAVA_OPTS = '-Xms32m -Xmx192m -XX:MaxMetaspaceSize=160m -XX:ReservedCodeCacheSize=32m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Xss512k -Djava.awt.headless=true'
    $env:KC_BOOTSTRAP_ADMIN_USERNAME = 'polyloquy-local-test'
    $env:KC_BOOTSTRAP_ADMIN_PASSWORD = $password
    @{ wrapperPid = $PID; startedAt = [DateTime]::UtcNow.ToString('o'); bind = '127.0.0.1'; port = 18181; version = '26.8.2'; database = 'disposable H2 dev-file'; productionAcceptance = $false } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $labRoot 'process.json')
    Write-Output "Starting the isolated identity lab. Credential FILE for the verifier: $credentialPath"
    Write-Output "Runtime log: $(Join-Path $labRoot 'runtime.log')"
    & $identityCommand start-dev --http-host=127.0.0.1 --http-port=18181 --hostname=http://127.0.0.1:18181 --cache=local --db=dev-file --health-enabled=false --metrics-enabled=false *> (Join-Path $labRoot 'runtime.log')
    if ($LASTEXITCODE -ne 0) { throw 'Identity lab stopped with an error; inspect its local runtime log.' }
} finally {
    foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process') }
    $password = $null
}
