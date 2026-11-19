# Local startup helpers for the isolated Windows native identity fixture.
function Get-NativeFixtureVolume([string]$Directory) {
    if (-not ('PolyloquyLab.ExtractionVolume' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace PolyloquyLab {
    public sealed class ExtractionVolume {
        public string Root;
        public long ClusterBytes, AvailableBytes;
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetVolumePathName(string path, StringBuilder root, uint size);
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetDiskFreeSpace(string root, out uint sectors, out uint bytes, out uint free, out uint total);
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool GetDiskFreeSpaceEx(string path, out ulong available, out ulong size, out ulong totalFree);
        public static ExtractionVolume Read(string path) {
            var root = new StringBuilder(32768);
            uint sectors, bytes, free, total;
            ulong available, size, totalFree;
            if (!GetVolumePathName(path, root, (uint)root.Capacity) ||
                !GetDiskFreeSpace(root.ToString(), out sectors, out bytes, out free, out total) ||
                !GetDiskFreeSpaceEx(path, out available, out size, out totalFree))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            return new ExtractionVolume { Root = root.ToString(), ClusterBytes = checked((long)sectors * bytes),
                AvailableBytes = checked((long)available) };
        }
    }
}
'@
    }
    return [PolyloquyLab.ExtractionVolume]::Read([IO.Path]::GetFullPath($Directory))
}

function Measure-NativeVendorAllocation($Packages, [long]$ClusterBytes) {
    if ($ClusterBytes -lt 512 -or $ClusterBytes -gt 64MB -or ($ClusterBytes -band ($ClusterBytes - 1))) {
        throw 'Invalid extraction volume allocation unit.'
    }
    # Keep the measured 4 KiB projection as a lower bound on smaller-cluster volumes.
    $unit = [Math]::Max([long]4096, $ClusterBytes)
    $parts = [ordered]@{}
    [long]$total = 0
    [long]$reference = 0
    foreach ($package in $Packages) {
        $zip = [IO.Compression.ZipArchive]::new($package.Stream, [IO.Compression.ZipArchiveMode]::Read, $true)
        try {
            $entries = if ($package.Folder -ceq 'database') { Get-NativePostgresRuntimeEntries $zip } else { $zip.Entries }
            [long]$bytes = 0
            foreach ($entry in $entries) {
                if (!$entry.Name) { continue }
                $bytes += ($entry.Length + $unit - 1) -band (-$unit)
                $reference += ($entry.Length + 4095L) -band (-4096L)
            }
            $parts.Add($package.Folder, $bytes)
            $total += $bytes
        } finally {
            $zip.Dispose()
            $package.Stream.Position = 0
        }
    }
    # The pinned full JDK, full Keycloak and selected PostgreSQL files include
    # the PostgreSQL vendor licenses. A changed selection needs a new measurement.
    if ($reference -ne 650756096) { throw 'Pinned vendor allocation projection changed.' }
    return [pscustomobject]@{ Bytes = $total; Packages = $parts }
}

function Get-NativeExtractionBudget([long]$AvailableBytes, [long]$RemainingVendorBytes) {
    if ($AvailableBytes -lt 0 -or $RemainingVendorBytes -lt 0) { throw 'Invalid extraction capacity measurement.' }
    [long]$required = 8GB + 96MB + $RemainingVendorBytes
    return [pscustomobject]@{
        availableBytes = $AvailableBytes; remainingVendorBytes = $RemainingVendorBytes
        diskFloorBytes = 8GB; runtimeScratchBytes = 96MB; requiredBytes = $required
        admitted = ($AvailableBytes -ge $required)
    }
}

function Get-NativePostgresRuntimeEntries([IO.Compression.ZipArchive]$Archive) {
    $licenses = @(
        'pgsql/commandlinetools_3rd_party_licenses.txt',
        'pgsql/pgAdmin_3rd_party_licenses.txt',
        'pgsql/pgAdmin_license.txt',
        'pgsql/server_license.txt',
        'pgsql/StackBuilder_3rd_party_licenses.txt'
    )
    $members = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $layout = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $Archive.Entries) {
        $name = $entry.FullName
        if ($name -cnotmatch '^pgsql/(bin|lib|share)/' -and $name -cnotin $licenses) { continue }

        # The pinned Windows ZIP uses ordinary files and simple relative names.
        # Reject alternate streams, Windows aliases and links before creating any files.
        $path = $name -creplace '/$', ''
        $directory = $name.EndsWith('/')
        $unixType = ($entry.ExternalAttributes -shr 16) -band 0xF000
        if (($entry.ExternalAttributes -band [IO.FileAttributes]::ReparsePoint) -or
            $unixType -notin @(0, 0x4000, 0x8000) -or
            ($directory -and ($unixType -eq 0x8000 -or $entry.Length -ne 0)) -or
            (!$directory -and ($unixType -eq 0x4000 -or ($entry.ExternalAttributes -band [IO.FileAttributes]::Directory))) -or
            !$members.Add($path)) {
            throw 'Unexpected link, file type or duplicate in the PostgreSQL runtime archive.'
        }
        $prefix = ''
        foreach ($part in $path.Split('/')) {
            if ($part -cnotmatch '\A[A-Za-z0-9_+@-][A-Za-z0-9._+@-]*\z' -or $part.EndsWith('.') -or
                $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') {
                throw 'Unexpected path in the PostgreSQL runtime archive.'
            }
            $prefix = if ($prefix) { "$prefix/$part" } else { $part }
            # A trailing slash distinguishes directories, including implicit parents.
            $spelling = if ($directory -or $prefix -cne $path) { "$prefix/" } else { $prefix }
            if (!$layout.TryAdd($prefix, $spelling) -and $layout[$prefix] -cne $spelling) {
                throw 'Conflicting directory layout in the PostgreSQL runtime archive.'
            }
        }
        $entry
    }
}

function Expand-NativePostgresRuntime([IO.Compression.ZipArchive]$Archive, [string]$Destination) {
    if (Test-Path -LiteralPath $Destination) { throw 'Fresh PostgreSQL extraction target already exists.' }
    $entries = @(Get-NativePostgresRuntimeEntries $Archive)
    if (!$entries.Count) { throw 'Empty PostgreSQL runtime selection.' }
    [IO.Directory]::CreateDirectory($Destination) | Out-Null
    foreach ($entry in $entries) {
        $target = [IO.Path]::Combine($Destination, $entry.FullName)
        if (!$entry.Name) {
            [IO.Directory]::CreateDirectory($target) | Out-Null
        } else {
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
        }
    }
}

function Wait-NativeStartupPermit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory=$true)][string]$CancellationFile,
        [Parameter(Mandatory=$true)][Guid]$NativeRunId,
        [Parameter(Mandatory=$true)][int]$WrapperPid,
        [Parameter(Mandatory=$true)][ValidateSet(2,3)][int]$Sequence,
        [Parameter(Mandatory=$true)][object]$Clock,
        [Parameter(Mandatory=$true)][string]$JournalFile
    )
    $control=[IO.Path]::GetFullPath($CancellationFile)
    $runDirectory=Split-Path -Parent $control
    if($WrapperPid -le 0 -or [IO.Path]::GetFileName($control) -cne 'stop-requested' -or [IO.Path]::GetFileName($runDirectory) -cne ('native-keycloak-run-'+$NativeRunId.ToString())){throw 'Owned startup control binding mismatch.'}
    $permit=Join-Path $runDirectory ('startup-permit-'+$Sequence+'.json')
    $consumed=Join-Path $runDirectory ('startup-permit-'+$Sequence+'.consumed.json')
    if(Test-Path -LiteralPath $consumed){throw 'Owned startup permit already consumed.'}
    if((Get-Item -LiteralPath $JournalFile).Length -gt 4096){throw 'Owned startup journal size invalid.'}
    try{$journal=Get-Content -LiteralPath $JournalFile -Raw | ConvertFrom-Json}catch{throw 'Owned startup journal JSON invalid.'}
    $journalHash=(Get-FileHash -LiteralPath $JournalFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if(@($journal.PSObject.Properties.Name).Count -ne 4 -or ($journal.version -isnot [long] -and $journal.version -isnot [int]) -or $journal.version -ne 1 -or $journal.nativeRunId -cne $NativeRunId.ToString() -or ($journal.wrapperPid -isnot [int] -and $journal.wrapperPid -isnot [long]) -or $journal.wrapperPid -ne $WrapperPid -or $journal.phases -isnot [array] -or $journal.phases.Count -ne $Sequence){throw 'Owned startup journal binding mismatch.'}
    $names=@('prepare','postgres','identity')
    $previous=[long]0
    for($i=0;$i -lt $Sequence;$i++){
        $row=$journal.phases[$i]
        if(@($row.PSObject.Properties.Name).Count -ne 3 -or ($row.sequence -isnot [int] -and $row.sequence -isnot [long]) -or $row.sequence -ne ($i+1) -or $row.phase -cne $names[$i] -or ($row.elapsedMs -isnot [int] -and $row.elapsedMs -isnot [long]) -or $row.elapsedMs -lt $previous -or ($i -eq 0 -and $row.elapsedMs -ne 0)){throw 'Owned startup journal entry invalid.'}
        $previous=[long]$row.elapsedMs
    }
    $phaseStart=[long]$journal.phases[-1].elapsedMs
    $lastTick=$phaseStart
    function Assert-CurrentPermitRequest {
        if(Test-Path -LiteralPath $control){throw 'Owned native fixture startup cancelled.'}
        $tick=$Clock.ElapsedMilliseconds
        if($tick -lt $lastTick){throw 'Owned startup clock moved backwards.'}
        if($tick-$phaseStart -ge 10000){throw 'Owned startup permit deadline exceeded.'}
        if((Get-FileHash -LiteralPath $JournalFile -Algorithm SHA256).Hash.ToLowerInvariant() -cne $journalHash){throw 'Owned startup journal changed while waiting.'}
        Set-Variable -Name lastTick -Value $tick -Scope 1
    }
    Assert-CurrentPermitRequest
    while(-not (Test-Path -LiteralPath $permit)){
        Assert-CurrentPermitRequest
        Start-Sleep -Milliseconds 100
    }
    if((Get-Item -LiteralPath $permit).Length -gt 4096){throw 'Owned startup permit size invalid.'}
    try{$binding=Get-Content -LiteralPath $permit -Raw | ConvertFrom-Json}catch{throw 'Owned startup permit JSON invalid.'}
    $integerTypes=($binding.version -is [int] -or $binding.version -is [long]) -and ($binding.wrapperPid -is [int] -or $binding.wrapperPid -is [long]) -and ($binding.sequence -is [int] -or $binding.sequence -is [long]) -and ($binding.phaseStartedMs -is [int] -or $binding.phaseStartedMs -is [long]) -and ($binding.maxAgeMs -is [int] -or $binding.maxAgeMs -is [long])
    if(@($binding.PSObject.Properties.Name).Count -ne 7 -or -not $integerTypes -or $binding.version -ne 2 -or $binding.nativeRunId -cne $NativeRunId.ToString() -or $binding.wrapperPid -ne $WrapperPid -or $binding.sequence -ne $Sequence -or $binding.phaseStartedMs -ne $phaseStart -or $binding.maxAgeMs -ne 10000 -or $binding.journalSha256 -isnot [string] -or $binding.journalSha256 -cne $journalHash){throw 'Owned startup permit binding mismatch.'}
    Assert-CurrentPermitRequest
    # Atomic, non-overwriting consumption also refuses two simultaneous readers.
    [IO.File]::Move($permit,$consumed,$false)
}
