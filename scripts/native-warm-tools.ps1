#Requires -Version 7.2
# A trusted-host Windows fixture. File leases deny writes/deletes to existing
# vendor file contents. Directory inventories detect persistent namespace changes.
# Junctions do not prevent another process under the same user adding a name.
. (Join-Path $PSScriptRoot 'native-keycloak-startup.ps1')

if (-not (Get-Variable NativeWarmLeases -Scope Script -ErrorAction SilentlyContinue)) {
    $script:NativeWarmLeases = [Collections.Generic.Dictionary[guid,object]]::new()
}

function Assert-NativeWarmPath([string]$Path, [bool]$Directory) {
    $full = [IO.Path]::GetFullPath($Path)
    if ($full -cne $Path -or [IO.Path]::GetPathRoot($full) -notmatch '^[a-z]:\\$') {throw 'Canonical local tool path required.'}
    $attr = [IO.File]::GetAttributes($full)
    if ([bool]($attr -band [IO.FileAttributes]::Directory) -ne $Directory) {throw 'Unexpected tool path type.'}
    for ($p=$full; $p; $p=[IO.Path]::GetDirectoryName($p)) {
        if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) {throw 'Reparse point in canonical tool path.'}
    }
}

function Get-NativeWarmHash([IO.Stream]$Stream) {
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToHexString($hasher.ComputeHash($Stream)).ToLowerInvariant() }
    finally { $hasher.Dispose() }
}

function Add-NativeWarmName($Expected, [string]$Name, [bool]$Directory) {
    if ($Expected.ContainsKey($Name)) {
        if ($Expected[$Name] -ne $Directory) {throw 'File and directory names conflict in the vendor package.'}
    } else { $Expected.Add($Name,$Directory) }
}

function Test-NativeWarmTree($Package) {
    # PostgreSQL's adjacent documentation and GUI distributions are never tool inputs.
    # Check their top-level names/types without entering their trees.
    Assert-NativeWarmPath $Package.Root $true
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($Package.Root)
    while ($pending.Count) {
        $parent = $pending.Pop()
        foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($parent)) {
            $relative = [IO.Path]::GetRelativePath($Package.Root,$path).Replace('\','/')
            $attributes = [IO.File]::GetAttributes($path)
            if ($attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Unexpected reparse point in vendor inventory.'}
            $directory = [bool]($attributes -band [IO.FileAttributes]::Directory)
            if (-not $Package.Expected.ContainsKey($relative) -or $Package.Expected[$relative] -ne $directory -or -not $seen.Add($relative)) {
                throw 'Vendor namespace differs from the pinned archive.'
            }
            if ($directory -and -not $Package.Excluded.Contains($relative)) { $pending.Push($path) }
        }
    }
    if ($seen.Count -ne $Package.Expected.Count) {throw 'Vendor inventory is incomplete.'}
}

function Open-NativeWarmPackage($State, [string]$Archive, [string]$Pin, [string]$Root, [string]$Prefix,
                                [bool]$Postgres, [int]$Count) {
    Assert-NativeWarmPath $Archive $false
    Assert-NativeWarmPath $Root $true
    $stream = [IO.File]::Open($Archive,'Open','Read','Read')
    $State.Handles.Add($stream)
    if ((Get-NativeWarmHash $stream) -cne $Pin) {throw 'Vendor ZIP digest differs.'}
    $stream.Position=0
    $zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
    $package = [pscustomobject]@{Root=$Root;ArchivePath=$Archive;ArchiveSha256=$Pin;ArchiveStream=$stream;
        Expected=[Collections.Generic.Dictionary[string,bool]]::new([StringComparer]::Ordinal);
        Excluded=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal);
        Files=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)}
    try {
        $entries = if ($Postgres) { @(Get-NativePostgresRuntimeEntries $zip) } else { @($zip.Entries) }
        foreach ($entry in $entries) {
            if (-not $entry.FullName.StartsWith($Prefix+'/',[StringComparison]::Ordinal)) {throw 'Unexpected vendor archive root.'}
            $name = $entry.FullName.Substring($Prefix.Length+1).TrimEnd('/')
            if (-not $name) {continue}
            if ($name.Contains('\') -or $name.Contains(':') -or ($name.Split('/') | Where-Object {$_ -in @('','.','..')})) {throw 'Unsafe vendor archive member.'}
            $parts = $name.Split('/')
            for ($i=1; $i -lt $parts.Length; $i++) {
                Add-NativeWarmName $package.Expected ([string]::Join('/',$parts,0,$i)) $true
            }
            Add-NativeWarmName $package.Expected $name (-not $entry.Name)
            if (-not $entry.Name) {continue}
            if ($package.Files.ContainsKey($name)) {throw 'Duplicate vendor archive file.'}
            $zin = $entry.Open()
            try { $expected = Get-NativeWarmHash $zin } finally { $zin.Dispose() }
            $package.Files.Add($name,[pscustomobject]@{Name=$name;Length=$entry.Length;Sha256=$expected;Stream=$null})
        }
        if ($Postgres) {
            foreach ($other in $zip.Entries) {
                if (-not $other.FullName.StartsWith($Prefix+'/',[StringComparison]::Ordinal)) {throw 'Unexpected PostgreSQL archive root.'}
                $tail=$other.FullName.Substring($Prefix.Length+1)
                if (-not $tail) {continue}
                $first=$tail.Split('/')[0]
                if (-not $package.Expected.ContainsKey($first)) {
                    Add-NativeWarmName $package.Expected $first ($tail.Contains('/'))
                    [void]$package.Excluded.Add($first)
                }
            }
        }
        if ($package.Files.Count -ne $Count) {throw 'Pinned vendor file count differs.'}
        Test-NativeWarmTree $package
        foreach ($row in $package.Files.Values) {
            $file = [IO.File]::Open((Join-Path $Root $row.Name),'Open','Read','Read')
            $State.Handles.Add($file)
            if ($file.Length -ne $row.Length -or (Get-NativeWarmHash $file) -cne $row.Sha256) {throw 'Vendor file content differs from the pinned ZIP.'}
            $row.Stream=$file
        }
        Test-NativeWarmTree $package
        return $package
    } finally { $zip.Dispose() }
}

function Get-NativeWarmState($Lease) {
    if (-not $Lease -or -not ($Lease.LeaseId -is [guid]) -or -not $script:NativeWarmLeases.ContainsKey($Lease.LeaseId)) {throw 'Warm tool lease is not active.'}
    $state=$script:NativeWarmLeases[$Lease.LeaseId]
    if (-not [object]::ReferenceEquals($Lease,$state.Descriptor) -or $Lease.ArchiveRoot -cne $state.Root -or $Lease.PostgresBin -cne (Join-Path $state.Pg.Root 'bin')) {
        throw 'Warm tool lease binding changed.'
    }
    return $state
}

function Start-NativeWarmToolLease([Parameter(Mandatory)][string]$ArchiveRoot) {
    if (-not $IsWindows) {throw 'Windows is required for vendor file leases.'}
    Assert-NativeWarmPath $ArchiveRoot $true
    if ([IO.Path]::GetFileName($ArchiveRoot) -cne 'identity-test' -or [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($ArchiveRoot)) -cne '.tooling') {
        throw 'The designated workspace identity tool cache is required.'
    }
    $state=[pscustomobject]@{Root=$ArchiveRoot;Handles=[Collections.Generic.List[IO.Stream]]::new();Java=$null;Pg=$null;Descriptor=$null}
    try {
        $state.Java=Open-NativeWarmPackage $state (Join-Path $ArchiveRoot 'jdk25.zip') '636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42' (Join-Path $ArchiveRoot 'java/jdk-25.0.5+8') 'jdk-25.0.5+8' $false 431
        $state.Pg=Open-NativeWarmPackage $state (Join-Path $ArchiveRoot 'postgresql-18.6-5-windows-x64-binaries.zip') 'e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2' (Join-Path $ArchiveRoot 'postgresql-18.6-5/pgsql') 'pgsql' $true 1588
        $lease = [pscustomobject]@{LeaseId=[guid]::NewGuid();ArchiveRoot=$ArchiveRoot;PostgresBin=Join-Path $state.Pg.Root 'bin';LeasedFiles=2019}
        $state.Descriptor=$lease
        $script:NativeWarmLeases.Add($lease.LeaseId,$state)
        return $lease
    } catch {
        foreach ($handle in $state.Handles) {$handle.Dispose()}
        throw
    }
}

function Test-NativeWarmToolLease([Parameter(Mandatory)]$Lease) {
    $state=Get-NativeWarmState $Lease
    foreach ($package in @($state.Java,$state.Pg)) {
        if (-not $package.ArchiveStream.CanRead) {throw 'A retained vendor ZIP lease was closed.'}
        Assert-NativeWarmPath $package.ArchivePath $false
        $archive=[IO.File]::OpenRead($package.ArchivePath)
        try {
            if ((Get-NativeWarmHash $archive) -cne $package.ArchiveSha256) {throw 'Vendor ZIP readback differs.'}
        } finally {$archive.Dispose()}
        Test-NativeWarmTree $package
        foreach ($row in $package.Files.Values) {
            if (-not $row.Stream.CanRead) {throw 'A retained vendor file lease was closed.'}
            $file=[IO.File]::Open((Join-Path $package.Root $row.Name),'Open','Read','Read')
            try {
                if ($file.Length -ne $row.Length -or (Get-NativeWarmHash $file) -cne $row.Sha256) {throw 'Vendor file readback differs.'}
            } finally { $file.Dispose() }
        }
        Test-NativeWarmTree $package
    }
    return $true
}

function Close-NativeWarmToolLease([Parameter(Mandatory)]$Lease) {
    # Unchanged bindings are mandatory for use. Cleanup also handles an accidentally
    # edited descriptor without releasing any other caller's lease.
    foreach ($id in @($script:NativeWarmLeases.Keys)) {
        $state=$script:NativeWarmLeases[$id]
        if ([object]::ReferenceEquals($Lease,$state.Descriptor)) {
            foreach ($handle in $state.Handles) {$handle.Dispose()}
            [void]$script:NativeWarmLeases.Remove($id)
            return
        }
    }
}

function Get-NativeWarmPrivateFiles($State) {
    $rows=[Collections.Generic.List[object]]::new()
    foreach ($entry in $State.Java.Files.Values) {
        if ($entry.Name -ceq 'bin/java.exe' -or $entry.Name -cmatch '^bin/[^/]+[.]dll$') {
            $rows.Add([pscustomobject]@{Destination='java/jdk-25.0.5+8/'+$entry.Name;File=$entry})
        }
    }
    if ($rows.Count -ne 90) {throw 'Pinned private Java entry set differs.'}
    foreach ($name in @('initdb.exe','pg_ctl.exe','postgres.exe','psql.exe')) {
        $file=$State.Pg.Files['bin/'+$name]
        if (-not $file) {throw 'Pinned PostgreSQL entry is missing.'}
        $rows.Add([pscustomobject]@{Destination='database/pgsql/bin/'+$name;File=$file})
    }
    return $rows.ToArray()
}

function Get-NativeWarmProjectionBytes([Parameter(Mandatory)]$Lease) {
    $state=Get-NativeWarmState $Lease
    $volume=Get-NativeFixtureVolume $state.Root
    $unit=[Math]::Max([long]4096,[long]$volume.ClusterBytes)
    if ($unit -le 0 -or ($unit -band ($unit-1))) {throw 'Unexpected tool allocation unit.'}
    [long]$bytes=0
    [long]$baseline=0
    foreach ($item in Get-NativeWarmPrivateFiles $state) {
        $bytes+=($item.File.Length+$unit-1) -band (-$unit)
        $baseline+=($item.File.Length+4095L) -band (-4096L)
    }
    if ($baseline -ne 21872640) {throw 'Pinned private tool allocation differs.'}
    return $bytes
}

function New-NativeWarmJunction([string]$Source,[string]$Destination) {
    Assert-NativeWarmPath $Source $true
    $link=New-Item -ItemType Junction -Path $Destination -Target $Source -ErrorAction Stop
    if ($link.LinkType -cne 'Junction' -or [IO.Path]::GetFullPath($link.Target) -cne $Source) {throw 'Vendor directory projection differs.'}
}

function Initialize-NativeWarmTools([Parameter(Mandatory)]$Lease,[Parameter(Mandatory)][string]$RuntimeRoot) {
    $state=Get-NativeWarmState $Lease
    Assert-NativeWarmPath $RuntimeRoot $true
    $id=[guid]::Empty
    $leaf=[IO.Path]::GetFileName($RuntimeRoot)
    if (-not $leaf.StartsWith('keycloak-postgres-runtime-',[StringComparison]::Ordinal) -or
        -not [guid]::TryParseExact($leaf.Substring('keycloak-postgres-runtime-'.Length),'D',[ref]$id) -or $id -eq [guid]::Empty -or
        $RuntimeRoot.StartsWith($state.Root+'\',[StringComparison]::OrdinalIgnoreCase) -or
        $state.Root.StartsWith($RuntimeRoot+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'New, separate fixture runtime root required.'}
    foreach ($name in @('java','database','pgdata')) {
        if (Test-Path -LiteralPath (Join-Path $RuntimeRoot $name)) {throw 'The runtime already has tool or database state.'}
    }
    $runtimeVolume=Get-NativeFixtureVolume $RuntimeRoot
    $sourceVolume=Get-NativeFixtureVolume $state.Root
    if ($runtimeVolume.Root -cne $sourceVolume.Root -or $runtimeVolume.ClusterBytes -ne $sourceVolume.ClusterBytes) {throw 'Tool and runtime volume differ.'}
    $required=Get-NativeWarmProjectionBytes $Lease
    if (-not (Get-NativeExtractionBudget $runtimeVolume.AvailableBytes $required).admitted) {throw 'RESOURCE_FLOOR_REFUSED: private tool projection would cross the disk reserve.'}
    [void](Test-NativeWarmToolLease $Lease)
    if (-not (Get-NativeExtractionBudget (Get-NativeFixtureVolume $RuntimeRoot).AvailableBytes $required).admitted) {throw 'RESOURCE_FLOOR_REFUSED: changed capacity before tool projection.'}
    $files=@(Get-NativeWarmPrivateFiles $state)
    Write-NativeWarmProjection $state $RuntimeRoot $files $required
}

function Write-NativeWarmProjection($State,[string]$RuntimeRoot,[object[]]$Files,[long]$Required) {
    $java=Join-Path $RuntimeRoot 'java/jdk-25.0.5+8'
    $pg=Join-Path $RuntimeRoot 'database/pgsql'
    # Create only private tool directories. Never remove or overwrite a failed staging attempt.
    foreach ($directory in @('java','java/jdk-25.0.5+8','java/jdk-25.0.5+8/bin','database','database/pgsql','database/pgsql/bin')) {
        [void](New-Item -ItemType Directory -Path (Join-Path $RuntimeRoot $directory) -ErrorAction Stop)
    }
    foreach ($item in $Files) {
        $path=Join-Path $RuntimeRoot $item.Destination
        $target=[IO.File]::Open($path,'CreateNew','Write','None')
        try {
            $item.File.Stream.Position=0
            $item.File.Stream.CopyTo($target)
            $target.Flush()
        } finally { $target.Dispose() }
        $check=[IO.File]::OpenRead($path)
        try {
            if ($check.Length -ne $item.File.Length -or (Get-NativeWarmHash $check) -cne $item.File.Sha256) {throw 'Private tool copy differs from the archive.'}
        } finally { $check.Dispose() }
    }
    foreach ($name in $state.Java.Expected.Keys) {
        if ($name -ceq 'bin/server' -or ($name -cne 'bin' -and -not $name.Contains('/') -and $state.Java.Expected[$name])) {
            New-NativeWarmJunction (Join-Path $state.Java.Root $name) (Join-Path $java $name)
        }
    }
    foreach ($name in @('lib','share')) { New-NativeWarmJunction (Join-Path $state.Pg.Root $name) (Join-Path $pg $name) }
    return [pscustomobject]@{JavaHome=$java;PostgresBin=Join-Path $pg 'bin';PrivateFiles=$Files.Count;ProjectedBytes=$Required}
}
