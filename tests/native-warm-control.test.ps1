# Test the outer receipt against positive and contradictory private run projections.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../scripts/native-warm-recovery-controller.ps1')
$scratch=[IO.Directory]::CreateTempSubdirectory('polyloquy-warm-evidence-').FullName
Push-Location $scratch
try {
    $local=[IO.Directory]::CreateDirectory((Join-Path $scratch 'docs/local')).FullName
    $rid=[guid]::NewGuid().ToString()
    $runtime=[IO.Directory]::CreateDirectory((Join-Path $local ('keycloak-postgres-runtime-'+[guid]::NewGuid().ToString()))).FullName
    $inner=[pscustomobject]@{runId=$rid;runtimeRoot=$runtime}
    $control=Join-Path $local 'test-only-control.json'
    $marker=@{schema=1;mode='TRUSTED_WORKSPACE_TOOLS';runId=$rid;control=$control;keeperPid=$PID}
    $original=@{nativeRunId=$rid;mode='TRUSTED_WORKSPACE_TOOLS';privateToolBytes=21872640;privateKeycloakBytes=192950272
        clusterBytes=4096;budget=@{requiredBytes=8905420800;availableBytes=8905420800;diskFloorBytes=8GB;runtimeScratchBytes=96MB;admitted=$true}}
    function Read-Case($projection,$binding,$reference) {
        $binding|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $runtime 'native-warm-tools.json')
        $projection|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $runtime 'native-extraction-space.json')
        return Test-NativeWarmRunEvidence $reference $control
    }
    if (!(Read-Case $original $marker $inner)) {throw 'Canonical readback refused'}
    foreach ($key in @('mode','nativeRunId','privateToolBytes','privateKeycloakBytes','clusterBytes')) {
        $copy=$original.Clone()
        $copy[$key]=0
        if (Read-Case $copy $marker $inner) {throw 'Contradictory private projection accepted'}
    }
    foreach ($key in @('requiredBytes','availableBytes','diskFloorBytes','runtimeScratchBytes','admitted')) {
        $copy=$original.Clone()
        $copy.budget=$original.budget.Clone()
        $copy.budget[$key]=0
        if (Read-Case $copy $marker $inner) {throw 'Wrong budget accepted'}
    }
    foreach ($key in @('schema','mode','runId','control','keeperPid')) {
        $copy=$marker.Clone()
        $copy[$key]=0
        if (Read-Case $original $copy $inner) {throw 'Wrong holder or run accepted'}
    }
    $external=[pscustomobject]@{runId=$rid;runtimeRoot=$scratch}
    if (Read-Case $original $marker $external) {throw 'Foreign runtime root accepted'}
    Write-Output 'Verified one warm projection and refused sixteen contradictory receipts.'
} finally {
    Pop-Location
    # This OS-issued temporary directory holds only this test's fabricated receipts.
    $selected=[IO.Path]::GetFullPath($scratch)
    $tmp=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
    if ([IO.Path]::GetDirectoryName($selected) -eq $tmp -and [IO.Path]::GetFileName($selected).StartsWith('polyloquy-warm-evidence-')) {
        [IO.Directory]::Delete($selected,$true)
    }
}
