#Requires -Version 7.2
param([string]$ArchiveDirectory)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/native-keycloak-startup.ps1')
$passed = [Collections.Generic.List[string]]::new()
function Check([string]$Name, [bool]$Condition) {
    if (!$Condition) { throw "Extraction capacity case failed: $Name" }
    $passed.Add($Name)
}
function Refuses([scriptblock]$Action) {
    try { $null = & $Action; return $false } catch { return $true }
}

$projection = 650756096L
$minimum = 8GB + 96MB + $projection
$exact = Get-NativeExtractionBudget $minimum $projection
Check 'exact threshold admitted' ($exact.admitted -and $exact.requiredBytes -eq $minimum)
Check 'one byte short refused' (!(Get-NativeExtractionBudget ($minimum - 1) $projection).admitted)
Check 'space for only vendor files refused' (!(Get-NativeExtractionBudget (8GB + $projection) $projection).admitted)
Check 'post-extraction scratch preserved' ((Get-NativeExtractionBudget (8GB + 96MB) 0).admitted -and
    !(Get-NativeExtractionBudget (8GB + 96MB - 1) 0).admitted)
Check 'negative free space rejected' (Refuses { Get-NativeExtractionBudget -1 $projection })
Check 'negative remaining allocation rejected' (Refuses { Get-NativeExtractionBudget $minimum -1 })
Check 'bad allocation unit rejected' (Refuses { Measure-NativeVendorAllocation @() 3000 })
Check 'unexpected pinned projection rejected' (Refuses { Measure-NativeVendorAllocation @() 4096 })
$volume = Get-NativeFixtureVolume $PSScriptRoot
Check 'actual test directory volume measured' ($volume.Root -and $volume.AvailableBytes -gt 0 -and
    $volume.ClusterBytes -gt 0 -and !($volume.ClusterBytes -band ($volume.ClusterBytes - 1)))

$measured = $null
if ($ArchiveDirectory) {
    $packages = @(
        @{ Folder = 'java'; Name = 'jdk25.zip' },
        @{ Folder = 'identity'; Name = 'keycloak-26.8.2.zip' },
        @{ Folder = 'database'; Name = 'postgresql-18.6-5-windows-x64-binaries.zip' }
    )
    try {
        foreach ($package in $packages) { $package.Stream = [IO.File]::OpenRead((Join-Path $ArchiveDirectory $package.Name)) }
        $reference = Measure-NativeVendorAllocation $packages 4096
        Check 'pinned 4 KiB vendor projection includes retained licenses' ($reference.Bytes -eq $projection -and
            $reference.Packages.java -eq 305504256 -and $reference.Packages.identity -eq 192950272 -and
            $reference.Packages.database -eq 152301568)
        $larger = Measure-NativeVendorAllocation $packages 8192
        $smaller = Measure-NativeVendorAllocation $packages 512
        Check 'larger clusters increase allocation' ($larger.Bytes -gt $reference.Bytes)
        Check 'smaller clusters preserve reference floor' ($smaller.Bytes -eq $reference.Bytes)
        Check 'verified input streams rewound for extraction' (@($packages | Where-Object { $_.Stream.Position -ne 0 }).Count -eq 0)
        $projectionHere = Measure-NativeVendorAllocation $packages $volume.ClusterBytes
        $volume = Get-NativeFixtureVolume $PSScriptRoot
        $measured = Get-NativeExtractionBudget $volume.AvailableBytes $projectionHere.Bytes
    } finally {
        foreach ($package in $packages) { if ($package.ContainsKey('Stream')) { $package.Stream.Dispose() } }
    }
}
[ordered]@{ passed = $passed.Count; cases = $passed.ToArray(); clusterBytes = $volume.ClusterBytes
    measuredBudget = $measured; scope = 'Read-only archive projection and admission. No files extracted or providers started.' } |
    ConvertTo-Json -Depth 4
