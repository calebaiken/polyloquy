# A separate parent process keeps the accepted donor handles open through child cleanup.
function Open-NativeWarmControl([string]$Stage,[string]$ArchiveRoot) {
    if ($Stage -cne (Resolve-Path -LiteralPath 'docs/local/native-bootstrap-v17').Path) {
        throw 'Use the canonical local warm stage.'
    }
    $lease=Start-NativeWarmToolLease -ArchiveRoot $ArchiveRoot
    $stream=$null
    try {
        if ((Test-NativeWarmToolLease $lease) -ne $true) {throw 'Donor inventory refused.'}
        $projected=Get-NativeWarmProjectionBytes $lease
        $volume=Get-NativeFixtureVolume $Stage
        if ($volume.ClusterBytes -ne 4096 -or $projected -ne 21872640) {throw 'Unmeasured volume projection.'}
        $id=[guid]::NewGuid().ToString()
        $file=Join-Path $Stage ('warm-control-'+$id+'.json')
        $text=@{schema=1;mode='TRUSTED_WORKSPACE_TOOLS';id=$id;keeperPid=$PID;
            archiveRoot=$lease.ArchiveRoot;javaFiles=431;postgresFiles=1588}|ConvertTo-Json -Compress
        $writer=[IO.File]::Open($file,'CreateNew','Write','None')
        try {
            $bytes=[Text.Encoding]::UTF8.GetBytes($text)
            $writer.Write($bytes,0,$bytes.Length)
            $writer.Flush()
        } finally {$writer.Dispose()}
        $stream=[IO.File]::Open($file,'Open','Read','Read')
        $reader=[IO.StreamReader]::new($stream,[Text.Encoding]::UTF8,$false,4096,$true)
        try {if ($reader.ReadToEnd() -cne $text) {throw 'The warm controller record changed.'}}
        finally {$reader.Dispose()}
        return [pscustomobject]@{Lease=$lease;Control=$file;Stream=$stream;ProjectionBytes=$projected}
    } catch {
        if ($stream) {$stream.Dispose()}
        Close-NativeWarmToolLease $lease
        throw
    }
}

function Close-NativeWarmControl($Keeper) {
    if (!$Keeper) {return}
    try {$Keeper.Stream.Dispose()} finally {Close-NativeWarmToolLease $Keeper.Lease}
}

function Test-NativeWarmRunEvidence($Inner, [string]$Control) {
    $local=(Resolve-Path -LiteralPath 'docs/local').Path
    $item=Get-Item -LiteralPath $Inner.runtimeRoot
    if ($item.Parent.FullName -cne $local -or $item.Name -cnotmatch '^keycloak-postgres-runtime-[a-f0-9-]{36}$' -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {return $false}
    $projection=Get-Content -Raw -LiteralPath (Join-Path $item.FullName 'native-extraction-space.json')|ConvertFrom-Json
    $marker=Get-Content -Raw -LiteralPath (Join-Path $item.FullName 'native-warm-tools.json')|ConvertFrom-Json
    return $marker.schema -eq 1 -and $marker.mode -ceq 'TRUSTED_WORKSPACE_TOOLS' -and
        $marker.runId -ceq $Inner.runId -and $marker.control -ceq $Control -and $marker.keeperPid -eq $PID -and
        $projection.nativeRunId -ceq $Inner.runId -and $projection.mode -ceq 'TRUSTED_WORKSPACE_TOOLS' -and
        $projection.privateToolBytes -eq 21872640 -and $projection.privateKeycloakBytes -eq 192950272 -and
        $projection.clusterBytes -eq 4096 -and $projection.budget.admitted -is [bool] -and $projection.budget.admitted -and
        $projection.budget.requiredBytes -eq (8GB+96MB+21872640+192950272) -and
        $projection.budget.availableBytes -ge $projection.budget.requiredBytes -and
        $projection.budget.diskFloorBytes -eq 8GB -and $projection.budget.runtimeScratchBytes -eq 96MB
}
