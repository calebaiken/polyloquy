#Requires -Version 7.2
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/native-keycloak-startup.ps1')

function New-TestZip([string[]]$Names, [int]$Attributes = 0) {
    $bytes = [IO.MemoryStream]::new()
    $writer = [IO.Compression.ZipArchive]::new($bytes, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($name in $Names) {
            $entry = $writer.CreateEntry($name)
            $entry.ExternalAttributes = $Attributes
            if ($entry.Name) {
                $stream = $entry.Open()
                try {
                    $content = [Text.Encoding]::UTF8.GetBytes($name)
                    $stream.Write($content, 0, $content.Length)
                } finally { $stream.Dispose() }
            }
        }
    } finally { $writer.Dispose() }
    $bytes.Position = 0
    return [IO.Compression.ZipArchive]::new($bytes, [IO.Compression.ZipArchiveMode]::Read)
}

function Assert-Refusal([scriptblock]$Work) {
    try { & $Work } catch { return }
    throw 'Unexpected acceptance of invalid fixture input.'
}

function Assert-InvalidZip([string[]]$Names, [int]$Attributes = 0) {
    $archive = New-TestZip $Names $Attributes
    $badDest = Join-Path $root 'invalid'
    try {
        Assert-Refusal { Expand-NativePostgresRuntime $archive $badDest }
        if (Test-Path -LiteralPath $badDest) { throw 'Invalid input reached extraction.' }
    } finally { $archive.Dispose() }
}

$kept = @(
    'pgsql/bin/postgres.exe', 'pgsql/bin/support.dll', 'pgsql/lib/extension.dll',
    'pgsql/share/extension/config.sql', 'pgsql/share/empty/',
    'pgsql/commandlinetools_3rd_party_licenses.txt', 'pgsql/pgAdmin_3rd_party_licenses.txt',
    'pgsql/pgAdmin_license.txt', 'pgsql/server_license.txt', 'pgsql/StackBuilder_3rd_party_licenses.txt'
)
$omitted = @('pgsql/pgAdmin 4/run.exe', 'pgsql/StackBuilder/app.exe', 'pgsql/doc/guide',
    'pgsql/include/dev.h', 'pgsql/binary/foreign.exe', 'pgsql/extra_license.txt')
$parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$id = 'polyloquy-postgres-archive-test-' + [Guid]::NewGuid()
$root = Join-Path $parent $id
$dest = Join-Path $root 'database'
[IO.Directory]::CreateDirectory($root) | Out-Null
try {
    $archive = New-TestZip ($kept + $omitted)
    try {
        Expand-NativePostgresRuntime $archive $dest
        foreach ($name in $kept) {
            $path = Join-Path $dest $name
            if ($name.EndsWith('/')) {
                if (![IO.Directory]::Exists($path)) { throw 'Missing selected directory.' }
            } elseif ([IO.File]::ReadAllText($path) -cne $name) {
                throw 'Selected member did not match its archive content.'
            }
        }
        foreach ($name in $omitted) {
            if (Test-Path -LiteralPath (Join-Path $dest $name)) { throw 'Unexpected extracted member.' }
        }
        Assert-Refusal { Expand-NativePostgresRuntime $archive $dest }
        if ([IO.File]::ReadAllText((Join-Path $dest $kept[0])) -cne $kept[0]) {
            throw 'Existing extraction was modified.'
        }
    } finally { $archive.Dispose() }

    foreach ($badName in @('pgsql/bin/../escape', 'pgsql/share/a\b', 'pgsql/lib/file:ads',
        'pgsql/bin/NUL.txt', 'pgsql/bin/file.', 'pgsql/bin/File.exe')) {
        Assert-InvalidZip @('pgsql/bin/file.exe', $badName)
    }
    Assert-InvalidZip @('pgsql/lib/item', 'pgsql/lib/item/child')
    Assert-InvalidZip @('pgsql/lib/item/child', 'pgsql/lib/item')
    Assert-InvalidZip @('pgsql/lib/Prefix/a', 'pgsql/lib/prefix/b')
    Assert-InvalidZip @('pgsql/lib/link.dll') ([int][IO.FileAttributes]::ReparsePoint)
    Assert-InvalidZip @('pgsql/share/item') ([int][IO.FileAttributes]::Directory)
    Assert-InvalidZip @('pgsql/share/item/') ([int]::MinValue) # Unix regular-file mode.
} finally {
    $resolved = (Get-Item -LiteralPath $root).FullName
    if ($resolved -ne (Join-Path $parent $id)) { throw 'Unexpected synthetic fixture cleanup path.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
'Compact PostgreSQL selection, byte preservation, fresh-target isolation and invalid-member refusal passed.'
