#Requires -Version 7.2
param([string]$ArchiveRoot)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../scripts/native-warm-tools.ps1')

function Assert-WarmTest([bool]$Value,[string]$Name) {
    if (-not $Value) {throw "Test failed: $Name"}
}
function Assert-WarmRefusal([scriptblock]$Body,[string]$Message) {
    $seen=$false
    try { & $Body | Out-Null } catch { $seen=$_.Exception.Message -match $Message }
    Assert-WarmTest $seen $Message
}
function New-TestRoot($Root) {
    foreach ($relative in @('bin','bin/server','lib','share')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $Root $relative))
    }
    [IO.File]::WriteAllText((Join-Path $Root 'bin/java.exe'),'synthetic executable placeholder')
}
function Remove-TestTree([IO.DirectoryInfo]$Directory,[string]$Prefix) {
    if (-not $Directory.FullName.StartsWith($Prefix+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Test cleanup escaped its allocated directory.'}
    if (-not ($Directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        foreach ($entry in $Directory.EnumerateFileSystemInfos()) {
            if ($entry.Attributes -band [IO.FileAttributes]::Directory) {Remove-TestTree $entry $Prefix}
            else {$entry.Delete()}
        }
    }
    $Directory.Delete($false)
}

$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$scratch=Join-Path $temp ('polyloquy-warm-tests-'+[guid]::NewGuid().ToString())
[void](New-Item -ItemType Directory -Path $scratch)
$donor=Join-Path $scratch 'donor'
$runtime=Join-Path $scratch ('keycloak-postgres-runtime-'+[guid]::NewGuid().ToString())
$archive=Join-Path $scratch 'sample.zip'
$state=[pscustomobject]@{Handles=[Collections.Generic.List[IO.Stream]]::new()}
$lease=$null
try {
    New-TestRoot $donor
    $z=[IO.Compression.ZipFile]::Open($archive,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in @('jdk-test/bin/','jdk-test/bin/server/','jdk-test/lib/','jdk-test/share/')) {
            [void]$z.CreateEntry($name)
        }
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,(Join-Path $donor 'bin/java.exe'),'jdk-test/bin/java.exe')
    } finally {$z.Dispose()}
    $pin=(Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant()
    $pkg=Open-NativeWarmPackage $state $archive $pin $donor 'jdk-test' $false 1
    Assert-WarmTest ($state.Handles.Count -eq 2 -and $pkg.Files.Count -eq 1) 'pins and leases archive and member'
    $vendor=Join-Path $donor 'bin/java.exe'
    $denied=$false
    try {$probe=[IO.File]::Open($vendor,'Open','Write','ReadWrite'); $probe.Dispose()} catch [IO.IOException] {$denied=$true}
    Assert-WarmTest $denied 'an existing file lease denies a second writer'
    $extra=Join-Path $donor 'bin/new-name'
    [IO.File]::WriteAllText($extra,'synthetic')
    Assert-WarmRefusal {Test-NativeWarmTree $pkg} 'namespace differs'
    [IO.File]::Delete($extra)
    Test-NativeWarmTree $pkg
    $row=$pkg.Files['bin/java.exe']
    $options=[pscustomobject]@{Java=$pkg;Pg=$pkg}
    $file=[pscustomobject]@{Destination='java/jdk-25.0.5+8/bin/java.exe';File=$row}
    [void][IO.Directory]::CreateDirectory($runtime)
    $out=Write-NativeWarmProjection $options $runtime @($file) $row.Length
    Assert-WarmTest ($out.PrivateFiles -eq 1 -and $out.ProjectedBytes -eq $row.Length) 'private projection count'
    $created=Join-Path $out.JavaHome 'bin/java.exe'
    Assert-WarmTest ((Get-FileHash -LiteralPath $created).Hash -ceq (Get-FileHash -LiteralPath $vendor).Hash) 'new executable matches pinned bytes'
    [IO.File]::WriteAllText($created,'new private file')
    Assert-WarmTest ((Get-FileHash -LiteralPath $vendor).Hash.ToLowerInvariant() -ceq $row.Sha256) 'private output has an independent file identity'
    Assert-WarmTest ((Get-Item -LiteralPath (Join-Path $out.JavaHome 'bin/server')).LinkType -ceq 'Junction') 'Java server projection'
    Assert-WarmTest ((Get-Item -LiteralPath (Join-Path $runtime 'database/pgsql/share')).Target -ceq (Join-Path $donor 'share')) 'PostgreSQL share target'
    Assert-WarmRefusal {Write-NativeWarmProjection $options $runtime @($file) $row.Length} 'exist'
    Assert-WarmRefusal {Start-NativeWarmToolLease $donor} 'designated'
    Assert-WarmRefusal {Test-NativeWarmToolLease ([pscustomobject]@{LeaseId=[guid]::NewGuid()})} 'not active'
    foreach ($handle in $state.Handles) {$handle.Dispose()}
    $state.Handles.Clear()
    [IO.File]::WriteAllText($vendor,'changed bytes')
    Assert-WarmRefusal {Open-NativeWarmPackage $state $archive $pin $donor 'jdk-test' $false 1} 'content differs'
    if ($ArchiveRoot) {
        $lease=Start-NativeWarmToolLease ([IO.Path]::GetFullPath($ArchiveRoot))
        Assert-WarmTest ($lease.LeasedFiles -eq 2019 -and (Get-NativeWarmProjectionBytes $lease) -ge 21872640) 'actual pinned donor inventory and allocation'
        Assert-WarmTest (Test-NativeWarmToolLease $lease) 'both actual donor namespaces and bytes revalidated'
        Assert-WarmRefusal {Initialize-NativeWarmTools $lease $runtime} 'already has'
        $lease.ArchiveRoot=$scratch
        Assert-WarmRefusal {Test-NativeWarmToolLease $lease} 'binding changed'
        Close-NativeWarmToolLease $lease
        Close-NativeWarmToolLease $lease
        Assert-WarmRefusal {Test-NativeWarmToolLease $lease} 'not active'
    }
    Write-Output "PASS synthetic file sharing, exact namespaces, private copy and junction projection, invalid/closed leases and retry. Real donor readback selected: $([bool]$ArchiveRoot)"
} finally {
    if ($lease) {Close-NativeWarmToolLease $lease}
    foreach ($handle in $state.Handles) {$handle.Dispose()}
    if ([IO.Path]::GetDirectoryName($scratch) -cne $temp -or [IO.Path]::GetFileName($scratch) -notmatch '^polyloquy-warm-tests-[a-f0-9-]{36}$') {throw 'Unexpected test cleanup root.'}
    $folder=Get-Item -LiteralPath $scratch
    foreach ($entry in $folder.EnumerateFileSystemInfos()) {
        if ($entry.Attributes -band [IO.FileAttributes]::Directory) {Remove-TestTree $entry $scratch}
        else {$entry.Delete()}
    }
    $folder.Delete($false)
}
