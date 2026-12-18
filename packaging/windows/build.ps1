#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ReleaseZip,
    [Parameter(Mandatory)][string]$WixZip,
    [Parameter(Mandatory)][string]$RuntimeDirectory,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Resolve-PinnedFile([string]$Path, [string]$Digest) {
    $item = Get-Item -LiteralPath $Path
    if ($item.PSIsContainer -or (Get-FileHash -LiteralPath $item.FullName).Hash -ne $Digest) {
        throw "File does not match the release pin: $Path"
    }
    $item.FullName
}

$release = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'release.json') | ConvertFrom-Json
$product = ([xml](Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'Polyloquy.wxs'))).Wix.Product
if ($product.Version -cne $release.productVersion) { throw 'Application release and MSI versions differ.' }
$productId = [guid]::Empty
if (![guid]::TryParseExact($product.Id, 'D', [ref]$productId) -or $productId -eq [guid]::Empty) {
    throw 'A valid MSI product GUID is required before extracting the payload.'
}
$bundleZip = Resolve-PinnedFile $ReleaseZip $release.zipSha256
$toolZip = Resolve-PinnedFile $WixZip '6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31'
$crt = (Get-Item -LiteralPath $RuntimeDirectory).FullName
$runtimes = [ordered]@{
    'msvcp140.dll' = '59d325227321d52b9a523ea401ce6787a5d59f78229a0ff3a6f124e5d3445685'
    'vcruntime140.dll' = 'eb1ee979bf02324712346e5bdbfc59c785388bc50d18cc2688aae4b0734915a0'
    'vcruntime140_1.dll' = 'a14b4a42a2c6df04d6d53a8340816023d953406f7f3d94996c7cab30c414ff63'
}
foreach ($name in $runtimes.Keys) {
    $dll = Resolve-PinnedFile (Join-Path $crt $name) $runtimes[$name]
    $signature = Get-AuthenticodeSignature -FilePath $dll
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(,|$)') {
        throw "Microsoft runtime signature validation failed for $name"
    }
}

if (Test-Path -LiteralPath $OutputDirectory) { throw 'Choose a new output directory.' }
$output = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$bundle = Join-Path $output 'bundle'
$wix = Join-Path $output 'wix'
[IO.Compression.ZipFile]::ExtractToDirectory($bundleZip, $bundle)
# Candle, Light, their assemblies and validation databases are at the ZIP
# root. Avoid materializing another copy of the SDK, documentation and Burn.
$null = New-Item -ItemType Directory -Path $wix
$archive = [IO.Compression.ZipFile]::OpenRead($toolZip)
try {
    foreach ($entry in $archive.Entries) {
        if ($entry.Name -and $entry.FullName -ceq $entry.Name) {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $wix $entry.Name))
        }
    }
} finally {
    $archive.Dispose()
}
$object = Join-Path $output 'Polyloquy.wixobj'
$exeVersion = (Get-Item -LiteralPath (Join-Path $bundle 'polyloquy.exe')).VersionInfo
if ("$($exeVersion.FileMajorPart).$($exeVersion.FileMinorPart).$($exeVersion.FileBuildPart)" -cne $product.Version -or
    $exeVersion.FilePrivatePart -ne $release.buildNumber) { throw 'The installed executable version does not match the release.' }
$msi = Join-Path $output "Polyloquy-Alpha-$($product.Version)-x64.msi"
& (Join-Path $wix 'candle.exe') -nologo -wx -arch x64 "-dBundle=$bundle" "-dCrt=$crt" -out $object (Join-Path $PSScriptRoot 'Polyloquy.wxs')
if ($LASTEXITCODE -ne 0) { throw "WiX compiler returned $LASTEXITCODE" }
$linkerOutput = & (Join-Path $wix 'light.exe') -nologo -out $msi $object 2>&1
$linkerOutput | Set-Content -LiteralPath (Join-Path $output 'validation.log') -Encoding UTF8
if ($LASTEXITCODE -ne 0) { throw "WiX linker returned $LASTEXITCODE" }
# ICE91 describes our intentional per-user scope. ICE60 sees the Flutter-bundled
# icon font as versioned data. Windows does not install or register it as a font.
$unexpectedWarnings = @($linkerOutput | Where-Object {
    $_ -match 'warning ' -and $_ -notmatch 'LGHT1076 : ICE91:' -and
    $_ -notmatch 'LGHT1076 : ICE60: The file MaterialIcons_Regular\.otf is not a Font,'
})
if ($unexpectedWarnings.Count) { throw ($unexpectedWarnings -join [Environment]::NewLine) }

$files = @(
    foreach ($file in Get-ChildItem -LiteralPath $bundle -Recurse -File) {
        [pscustomobject]@{
            path = $file.FullName.Substring($bundle.Length + 1).Replace('\', '/')
            sha256 = (Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()
        }
    }
    foreach ($name in $runtimes.Keys) {
        [pscustomobject]@{ path = $name; sha256 = $runtimes[$name] }
    }
)
if ($files.Count -ne 18) { throw "Unexpected payload count: $($files.Count)" }
[ordered]@{
    appRevision = $release.appRevision
    applicationZipSha256 = $release.zipSha256
    productCode = "{$($product.Id)}"
    productVersion = $product.Version
    msiSha256 = (Get-FileHash -LiteralPath $msi).Hash.ToLowerInvariant()
    files = $files
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $output 'installer-manifest.json') -Encoding UTF8
Get-Item -LiteralPath $msi
