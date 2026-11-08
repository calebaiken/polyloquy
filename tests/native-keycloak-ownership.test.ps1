# Actual benign Windows process component tests, not a provider lifecycle test.
# Uses a fresh copy of Node so no unrelated process can match its executable.
# No credentials, database, browser, Java or native credential store is used.
$ErrorActionPreference='Stop'
$appRoot=Split-Path -Parent $PSScriptRoot
$folder=Join-Path $appRoot ('docs/local/native-ownership-component-'+[Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $folder | Out-Null
$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
$report=@{atUtc=[DateTime]::UtcNow.ToString('o');scope='Actual Windows benign owned-process helper only; no Keycloak/PostgreSQL/SDK/credentials';physicalMiB=$m.AvailableMBytes;commitMiB=[Math]::Floor(($m.CommitLimit-$m.CommittedBytes)/1MB);minimumPhysicalMiB=256;minimumCommitMiB=512;cases=@();cleanup='NOT_STARTED';status='IN_PROGRESS';inputs=@()}
foreach($file in @('scripts/native-keycloak-ownership.ps1','tests/native-keycloak-ownership.test.ps1')){$report.inputs+=@{path=$file;sha256=(Get-FileHash -LiteralPath (Join-Path $appRoot $file) -Algorithm SHA256).Hash.ToLowerInvariant()}}
function Save-Report { $report | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $folder 'report.json') }
Save-Report
if($report.physicalMiB -lt 256 -or $report.commitMiB -lt 512){$report.status='NOT_STARTED_RESOURCE_FLOOR';Save-Report;Write-Output $folder;exit 2}
. (Join-Path $appRoot 'scripts/native-keycloak-ownership.ps1')
$originalNode=(Get-Command node).Source
$ownedNode=Join-Path $folder 'node.exe'
Copy-Item -LiteralPath $originalNode -Destination $ownedNode
$report.nodeSha256=(Get-FileHash -LiteralPath $ownedNode -Algorithm SHA256).Hash.ToLowerInvariant()
if($report.nodeSha256 -ne (Get-FileHash -LiteralPath $originalNode -Algorithm SHA256).Hash.ToLowerInvariant()){throw 'Copied fixture executable mismatch'}
$children=[Collections.Generic.List[Diagnostics.Process]]::new()
function New-OwnedChild {
 $info=[Diagnostics.ProcessStartInfo]::new($ownedNode);$info.UseShellExecute=$false;$info.CreateNoWindow=$true
 foreach($argument in @('--max-old-space-size=32','-e','setTimeout(()=>{},30000)')){$info.ArgumentList.Add($argument)}
 $child=[Diagnostics.Process]::Start($info);$children.Add($child);return $child
}
function Observe-Case([string]$Name,$Value,[bool]$Passed){
 $report.cases+=@{name=$Name;result=if($Passed){'PASS'}else{'FAIL'};observation=$Value};Save-Report
 if(-not $Passed){throw ('Owned-process component failed: '+$Name)}
}
try {
 $child=New-OwnedChild
 $row=Get-CimInstance Win32_Process -Filter ('ProcessId='+$child.Id)
 $value=Close-NativeLabProcess -Row $row -ExpectedExecutable (Join-Path $folder 'foreign.exe')
 Observe-Case 'wrong_executable_preserves_owned_child' $value (-not $value.closed -and -not $child.HasExited)
 $altered=[pscustomobject]@{ProcessId=$row.ProcessId;ExecutablePath=$row.ExecutablePath;CreationDate=$row.CreationDate.AddSeconds(-10)}
 $value=Close-NativeLabProcess -Row $altered -ExpectedExecutable $ownedNode
 Observe-Case 'creation_mismatch_preserves_owned_child' $value ($value.outcome -eq 'ownership_refused' -and -not $value.closed -and -not $child.HasExited)
 $value=Close-NativeLabProcess -Row $row -ExpectedExecutable $ownedNode
 Observe-Case 'verified_owned_child_exit_observed' $value ($value.closed -and $value.ownershipVerified -and $child.WaitForExit(15000))
 $gone=New-OwnedChild
 $goneRow=Get-CimInstance Win32_Process -Filter ('ProcessId='+$gone.Id)
 $gone.Kill();if(-not $gone.WaitForExit(15000)){throw 'Fixture precondition exit unconfirmed'}
 $value=Close-NativeLabProcess -Row $goneRow -ExpectedExecutable $ownedNode
 Observe-Case 'exit_before_handle_is_tolerated' $value ($value.closed -and -not $value.ownershipVerified -and $value.outcome -in @('gone_before_handle','gone_before_recheck'))
 $value=Close-NativeLabProcess -Row ([pscustomobject]@{ProcessId=0;ExecutablePath=$ownedNode;CreationDate=[DateTime]::UtcNow}) -ExpectedExecutable $ownedNode
 Observe-Case 'invalid_binding_refuses_without_process_selection' $value (-not $value.closed -and $value.outcome -eq 'invalid_binding')
 $report.status='PASS'
} catch { $report.status='FAIL';$report.failure='OWNED_PROCESS_COMPONENT_FAILURE';$failure=$_ }
finally {
 foreach($child in $children){try{if(-not $child.HasExited){$child.Kill();$null=$child.WaitForExit(15000)}}finally{$child.Dispose()}}
 $remaining=@(Get-CimInstance Win32_Process | Where-Object ExecutablePath -eq $ownedNode).Count
 $report.remainingExactFixtureProcesses=$remaining;$report.cleanup=if($remaining -eq 0){'OWNED_CHILDREN_CLOSED'}else{'UNCONFIRMED'}
 if($remaining -ne 0){$report.status='FAIL'}
 Save-Report
}
@{folder=$folder;status=$report.status;cases=$report.cases.Count;cleanup=$report.cleanup} | ConvertTo-Json -Compress
if($report.status -ne 'PASS'){exit 1}
