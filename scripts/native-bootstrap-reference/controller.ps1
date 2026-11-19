param([switch]$Execute)
$Version='v13'
$FreezeVersion='v9'
$ErrorActionPreference='Stop'
$folder=$PSScriptRoot
if((Resolve-Path -LiteralPath 'docs/local/native-bootstrap-v13').Path -ne $folder){throw 'Use the original forum-harness checkout'}
$mode=if($Execute){'execute'}else{'admission'}
$path=Join-Path $folder ($mode+'-'+$Version+'.json')
if(Test-Path -LiteralPath $path){throw 'Existing native attempt preserved'}
$freezePath=Join-Path $folder ('source-freeze-'+$FreezeVersion+'.json')
$freeze=Get-Content -LiteralPath $freezePath -Raw | ConvertFrom-Json
$drift=@($freeze.inputs | Where-Object {$_.sha256 -ne (Get-FileHash -LiteralPath $_.path).Hash.ToLowerInvariant()} | ForEach-Object path)
if($drift.Count){throw 'Native source/evidence changed before launch'}
$external=@($freeze.externalToolsAndArchives.PSObject.Properties)
if($external.Count -lt 8){throw 'Missing binary/archive pins'}
foreach($row in $external){if((Get-FileHash -LiteralPath $row.Name).Hash.ToLowerInvariant() -ne $row.Value){throw 'External binary/archive changed'}}
if($Execute){
 $prior=Get-Content -LiteralPath (Join-Path $folder 'admission-v13.json') -Raw | ConvertFrom-Json
 if($prior.result -ne 'PASS' -or $prior.timedOut -or $prior.exitCode -ne 0 -or @($prior.sourceDrift).Count -or $prior.sourceFreezeSha256 -ne (Get-FileHash -LiteralPath $freezePath).Hash.ToLowerInvariant()){throw 'Completed admission on these inputs required'}
}
$workspace=Split-Path -Parent (Split-Path -Parent $PWD)
$heap=if($Execute){192}else{128}
$arguments=@(('--max-old-space-size='+$heap),'docs/local/native-bootstrap-v13/scripts/verify-native-keycloak.mjs','--flutter-root',(Join-Path $workspace '.tooling/flutter'),'--compiled-run',(Join-Path $PWD 'docs/local/native-keycloak-run-80f10a06-ebb1-4fce-9f2f-df33b7a7a140'),'--compiled-report-sha256','abea9664820541b29e9d7dcacd9c9ee22749303c54e2e5caf19d5b5524ce1779','--backend-receipt',(Join-Path $PWD 'docs/local/enrollment-adapter-build-c0d5eb1b-9ba9-4d17-a0ac-1eae27c9a9f9/backend-correspondence-v3.json'),'--backend-receipt-sha256','a53c94efb44becc6cec0c9899bf09c29f5d3453b9275b96f040f137c8e66f1a2')
if($Execute){$arguments+=@('--identity-archives',(Join-Path $workspace '.tooling/identity-test'),'--execute')}
$arguments+=@('--bootstrap-retirement')
if($arguments.Count -ne $(if($Execute){16}else{13}) -or $arguments[0] -ne ('--max-old-space-size='+$heap) -or $arguments[1] -ne 'docs/local/native-bootstrap-v13/scripts/verify-native-keycloak.mjs'){throw 'Bounded literal argument construction failed'}
$node=(Get-Command node).Source;$nodeHash=(Get-FileHash -LiteralPath $node).Hash.ToLowerInvariant()
if($nodeHash -ne $freeze.externalToolsAndArchives.$node){throw 'Node location/hash mismatch'}
$memory=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
$minimumPhysical=if($Execute){768}else{256};$minimumCommit=if($Execute){1536}else{768};$seconds=if($Execute){1800}else{120}
$r=@{atUtc=[DateTime]::UtcNow.ToString('o');mode=$mode;arguments=$arguments;nodeExecutable=$node;nodeExeSha256=$nodeHash;heapMiB=$(if($Execute){192}else{128});minimumPhysicalMiB=$minimumPhysical;minimumCommitMiB=$minimumCommit;physicalMiB=$memory.AvailableMBytes;commitMiB=[Math]::Floor(($memory.CommitLimit-$memory.CommittedBytes)/1MB);diskGiB=(Get-PSDrive -Name C).Free/1GB;seconds=$seconds;inputs=$freeze.inputs;sourceFreezeSha256=(Get-FileHash -LiteralPath $freezePath).Hash.ToLowerInvariant();controllerSha256=(Get-FileHash -LiteralPath $PSCommandPath).Hash.ToLowerInvariant();childStarted=$false}
# Reserve this version atomically so two callers cannot launch the same attempt.
$claim=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
try{
 $initial=[Text.Encoding]::UTF8.GetBytes((@{result='CLAIMED';mode=$mode;atUtc=$r.atUtc;sourceFreezeSha256=$r.sourceFreezeSha256} | ConvertTo-Json -Compress))
 $claim.Write($initial,0,$initial.Length);$claim.Flush()
}finally{$claim.Dispose()}
if($r.physicalMiB -lt $minimumPhysical -or $r.commitMiB -lt $minimumCommit -or ($Execute -and $r.diskGiB -lt 8)){$r.result='NOT_STARTED_RESOURCE_FLOOR'}else{
 $before=@(Get-ChildItem -LiteralPath 'docs/local' -Directory -Filter 'native-keycloak-run-*' | ForEach-Object Name)
 $info=[Diagnostics.ProcessStartInfo]::new($node);$info.WorkingDirectory=$PWD.Path;$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 foreach($argument in $arguments){$info.ArgumentList.Add($argument)}
 foreach($option in @('NODE_OPTIONS','NODE_PATH','JAVA_TOOL_OPTIONS','_JAVA_OPTIONS')){$info.Environment.Remove($option) | Out-Null}
 $timer=[Diagnostics.Stopwatch]::StartNew();$child=[Diagnostics.Process]::Start($info)
 $r.childStarted=$true;$r.pid=$child.Id;$r.createdAtUtc=$child.StartTime.ToUniversalTime().ToString('o');$r.result='RUNNING';$r | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $path
 $stdout=$child.StandardOutput.ReadToEndAsync();$stderr=$child.StandardError.ReadToEndAsync();$r.timedOut=(-not $child.WaitForExit($seconds*1000))
 if($r.timedOut){$child.Kill($true);$child.WaitForExit()}
 $r.exitCode=$child.ExitCode;$r.terminal=$child.HasExited;$r.closedAtUtc=[DateTime]::UtcNow.ToString('o');$timer.Stop();$r.durationMs=$timer.Elapsed.TotalMilliseconds
 # Persist a bounded count of captured output, never unknown text from an identity fixture.
 $rawOut=$stdout.GetAwaiter().GetResult();$rawErr=$stderr.GetAwaiter().GetResult()
 $r.stdoutBytes=[Text.Encoding]::UTF8.GetByteCount($rawOut);$r.stderrBytes=[Text.Encoding]::UTF8.GetByteCount($rawErr)
 $r.outputDisposition='Captured streams omitted; run status is independently read from the structured inner receipt.'
 $rawOut=$null;$rawErr=$null
 $r.result=if($r.exitCode -eq 0 -and -not $r.timedOut){'PASS'}else{'FAIL'};$child.Dispose()
 $r.createdRunDirectories=@(Get-ChildItem -LiteralPath 'docs/local' -Directory -Filter 'native-keycloak-run-*' | Where-Object {$_.Name -notin $before} | ForEach-Object Name)
}
if($r.childStarted -and $r.result -eq 'PASS'){
 if(@($r.createdRunDirectories).Count -ne 1 -or $r.createdRunDirectories[0] -notmatch '^native-keycloak-run-[a-f0-9-]{36}$'){throw 'Ambiguous inner run'}
 $innerPath=Join-Path $PWD ('docs/local/'+$r.createdRunDirectories[0]+'/report.json')
 $inner=Get-Content -LiteralPath $innerPath -Raw | ConvertFrom-Json
 $r.innerReportSha256=(Get-FileHash -LiteralPath $innerPath).Hash.ToLowerInvariant();$r.innerStatus=$inner.status;$r.innerCleanup=$inner.cleanup
 if(@($inner.sourceDrift).Count -or @($inner.sourceUnavailable).Count -or @($inner.compiledDrift).Count -or @($inner.compiledUnavailable).Count -or @($inner.binaryDrift).Count -or @($inner.binaryUnavailable).Count){$r.result='FAIL_INNER_DRIFT'}
 if($Execute) {
  $expected='BOOTSTRAP-OWNER-BEFORE,BOOTSTRAP-ADMIN-RETIRED,BOOTSTRAP-OWNER-AFTER'
  $observed=@($inner.cases | ForEach-Object id) -join ','
  $failed=@($inner.cases|Where-Object result -ne 'PASS')
  $credentials=@($inner.credentialCleanup|Where-Object absent -ne $true)
  $binding=$inner.bootstrapCleanup.binding
  $fields=@('runNameMatches','singleNamedLookup','lookupIdMatches','detailNameMatches','enabledHuman','distinctOwner','issuerMatches','clientMatches','userInfoAccepted','userInfoSubjectMatches')
  $bound=$binding -and @($fields|Where-Object {$binding.$_ -isnot [bool] -or $binding.$_ -ne $true}).Count -eq 0 -and $binding.accessSubjectPresent -is [bool] -and $binding.accessSubjectMatches -is [bool] -and (-not $binding.accessSubjectPresent -or $binding.accessSubjectMatches)
  if(-not $bound -or $inner.scenario -ne 'BOOTSTRAP_RETIREMENT' -or $inner.status -ne 'PARTIAL_COMPONENT_CHECKS_COMPLETE' -or
     $observed -ne $expected -or $failed.Count -ne 0 -or $inner.cleanup -ne 'OWNED_FIXTURE_CLOSED' -or
     $inner.bootstrapCleanup.status -ne 'API_BRIDGE_SQL_CLOSED_DISPOSABLE_REALM_RETAINED' -or
     $inner.bootstrapCleanup.realmDisposition -ne 'FRESH_DISPOSABLE_REALM_RETAINED_IN_ACL_PROTECTED_DATABASE' -or
     $inner.ownedProcessesClosed -ne $true -or $inner.nativeClientsQuiescent -ne $true -or
     @($inner.credentialCleanup).Count -ne 6 -or $credentials.Count -ne 0){$r.result='FAIL_BOOTSTRAP_RECEIPT'}
 }
 if(-not $Execute -and ($inner.scenario -ne 'BOOTSTRAP_RETIREMENT' -or $inner.status -ne 'COMPILED_NOT_EXECUTED' -or $inner.cleanup -ne 'NO_PROVIDER_SPAWNED' -or @($inner.spawns).Count -ne 0 -or $inner.dillSha256 -ne $freeze.freshKernelSha256)){$r.result='FAIL_ADMISSION'}
}
$r.sourceDrift=@($freeze.inputs | Where-Object {$_.sha256 -ne (Get-FileHash -LiteralPath $_.path).Hash.ToLowerInvariant()} | ForEach-Object path)
$r | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $path
$r | Select-Object mode,result,childStarted,terminal,exitCode,physicalMiB,commitMiB,createdRunDirectories,sourceDrift | ConvertTo-Json -Depth 5
if($r.result -ne 'PASS' -or $r.sourceDrift.Count){exit 1}
