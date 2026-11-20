#Requires -Version 7.2
# Optional Windows component probe, retained in a new local directory after every outcome.
param([Parameter(Mandatory)][string]$Repository)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../scripts/native-warm-tools.ps1')
$repo=(Resolve-Path -LiteralPath $Repository).Path
$local=(Resolve-Path -LiteralPath (Join-Path $repo 'docs/local')).Path
$archiveRoot=[IO.Path]::GetFullPath((Join-Path $repo '../../.tooling/identity-test'))
$reader=Join-Path $local 'native-bootstrap-v15/Capacity.exe'
if ((Get-FileHash -LiteralPath $reader).Hash -cne '2280AFE74EB60149A9C0E4AA52638BD6A5BCDB2F8E65B224A9FFF11207292384') {throw 'Unknown capacity reader'}
$folder=Join-Path $local ('warm-entrypoints-'+[guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $folder)
$report=[ordered]@{kind='PRIVATE_TOOL_VERSION_COMMANDS';status='IN_PROGRESS';checks=@();capacity=@()}
$receipt=Join-Path $folder 'report.json'
$lease=$null
function Measure-ComponentAdmission([string]$At,[long]$Allocation) {
    $report.lastStage=$At
    $raw=& $reader
    if ($LASTEXITCODE -ne 0 -or $raw -cnotmatch '^([0-9]+) ([0-9]+)$') {throw 'Capacity reader failed'}
    $p=[long]$Matches[1];$c=[long]$Matches[2]
    $budget=Get-NativeExtractionBudget (Get-NativeFixtureVolume $folder).AvailableBytes $Allocation
    $report.capacity+=@{stage=$At;physicalMiB=$p;commitMiB=$c;availableBytes=$budget.availableBytes;requiredBytes=$budget.requiredBytes}
    if ($p -lt 768 -or $c -lt 1536 -or !$budget.admitted) {throw 'RESOURCE_FLOOR_REFUSED'}
}
try {
    Measure-ComponentAdmission 'acquire' 21872640
    $lease=Start-NativeWarmToolLease $archiveRoot
    Measure-ComponentAdmission 'project' (Get-NativeWarmProjectionBytes $lease)
    # Match the real launcher's directory depth for Win32 executable and config path checks.
    $runtime=Join-Path $local ('keycloak-postgres-runtime-'+[guid]::NewGuid().ToString())
    [void](New-Item -ItemType Directory -Path $runtime)
    $report.runtimeName=[IO.Path]::GetFileName($runtime)
    @{purpose='Version-only private tool projection';receipt=$receipt}|ConvertTo-Json|Out-File -NoClobber -LiteralPath (Join-Path $runtime 'version-only.json')
    $projection=Initialize-NativeWarmTools $lease $runtime
    if ($projection.PrivateFiles -ne 94 -or $projection.ProjectedBytes -ne 21872640) {throw 'Private tool projection differs'}
    $report.privateFiles=$projection.PrivateFiles
    $report.projectedBytes=$projection.ProjectedBytes
    $profile=[IO.Directory]::CreateDirectory((Join-Path $runtime 'tool-profile')).FullName
    $temp=[IO.Directory]::CreateDirectory((Join-Path $runtime 'tool-temp')).FullName
    $roaming=[IO.Directory]::CreateDirectory((Join-Path $profile 'Roaming')).FullName
    $appLocal=[IO.Directory]::CreateDirectory((Join-Path $profile 'Local')).FullName
    foreach ($name in @('pg_ctl','initdb','postgres','psql','java')) {
        Measure-ComponentAdmission $name 0
        $isJava=$name -ceq 'java'
        $file=if ($isJava) {Join-Path $projection.JavaHome 'bin/java.exe'} else {Join-Path $projection.PostgresBin ($name+'.exe')}
        $info=[Diagnostics.ProcessStartInfo]::new($file)
        $info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.WorkingDirectory=$runtime
        $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
        $info.Environment.Clear()
        foreach ($key in @('SystemRoot','WINDIR','ComSpec','PATHEXT')) {$info.Environment[$key]=[Environment]::GetEnvironmentVariable($key)}
        $info.Environment['PATH']=@($projection.PostgresBin,(Join-Path $env:WINDIR 'System32'),$lease.PostgresBin) -join ';'
        $info.Environment['OS']='Windows_NT';$info.Environment['JAVA_HOME']=$projection.JavaHome
        $info.Environment['USERPROFILE']=$profile;$info.Environment['APPDATA']=$roaming;$info.Environment['LOCALAPPDATA']=$appLocal
        $info.Environment['TMP']=$temp;$info.Environment['TEMP']=$temp
        $arr=if($isJava){@('-Xms8m','-Xmx16m','-XX:+UseSerialGC','-XX:ActiveProcessorCount=1',('-Duser.home='+$profile),('-Djava.io.tmpdir='+$temp),'-version')}else{@('--version')}
        foreach($arg in $arr){$info.ArgumentList.Add($arg)}
        $child=[Diagnostics.Process]::Start($info)
        try {
            $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync()
            if (!$child.WaitForExit(15000)) {$child.Kill($true);$child.WaitForExit();throw 'Version query exceeded deadline'}
            $text=$out.GetAwaiter().GetResult()+$err.GetAwaiter().GetResult()
            $expected=if($isJava){'(?m)^openjdk version "25\.0\.5"'}else{'(?m)\(PostgreSQL\) 18\.6(?:\r?$| )'}
            $ok=$child.ExitCode -eq 0 -and $text.Length -le 8192 -and $text -match $expected
            $why=if($ok){'EXPECTED_VERSION'}elseif($text -match 'could not open.*jvm[.]cfg'){'JVM_CFG_OPEN'}elseif($text -match 'could not find java[.]dll'){'JVM_DLL_OPEN'}else{'OTHER_FAILURE'}
            $report.checks+=@{executable=$name;exitCode=$child.ExitCode;expectedVersion=$ok;outputCharacters=$text.Length;diagnosis=$why}
            if (!$ok) {throw 'Private tool version or exit differed'}
        } finally {$child.Dispose()}
    }
    $report.noPgdata=!(Test-Path -LiteralPath (Join-Path $runtime 'pgdata'))
    if (!$report.noPgdata) {throw 'Unexpected PGDATA creation'}
    $report.status='PASS'
} catch {
    $type=$_.Exception.GetBaseException()
    $report.errorType=$type.GetType().Name
    if ($type -is [ComponentModel.Win32Exception]) {$report.nativeErrorCode=$type.NativeErrorCode}
    $report.status=if($_.Exception.Message -ceq 'RESOURCE_FLOOR_REFUSED'){'RESOURCE_FLOOR_REFUSED'}else{'FAILED_OR_INCOMPLETE'}
} finally {
    if ($lease) {
        try {$report.finalDonorReadback=Test-NativeWarmToolLease $lease}
        catch {$report.finalDonorReadback=$false;$report.status='FAILED_DONOR_READBACK'}
        finally {Close-NativeWarmToolLease $lease}
    }
    $report|ConvertTo-Json -Depth 6|Out-File -LiteralPath $receipt -NoClobber
}
Write-Output ($report.status+' '+$receipt)
if ($report.status -ne 'PASS') {exit 1}
