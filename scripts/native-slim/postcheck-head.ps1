param([Parameter(Mandatory)][string]$ContextFile)
$ErrorActionPreference='Stop'
$stage=$PSScriptRoot
if((Resolve-Path -LiteralPath 'docs/local/native-bootstrap-v18').Path -cne $stage){throw 'Postcheck stage differs'}
$ctx=Get-Content -Raw -LiteralPath $ContextFile|ConvertFrom-Json -AsHashtable
$record=(Get-Item -LiteralPath $ContextFile)
if($record.DirectoryName -cne $stage -or $record.Name -cne ('post-'+[guid]::Parse($ctx.id).ToString()+'.json') -or
   ($record.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Postcheck context differs'}
$r=$ctx.run
$Execute=$r.mode -ceq 'execute'
$freeze=Get-Content -Raw -LiteralPath (Join-Path $stage 'source-freeze-v14.json')|ConvertFrom-Json
$operator=$freeze.recoveryOperator
$warmKeeper=@{Control=(Join-Path $stage ('warm-control-'+$ctx.id+'.json'))}
$marker=Get-Content -Raw -LiteralPath $warmKeeper.Control|ConvertFrom-Json
$me=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$me.ParentProcessId)
if(!$parent -or $parent.ProcessId -ne $marker.keeperPid -or $parent.ProcessId -ne $ctx.keeperPid -or
   $marker.keeperMode -cne $r.mode -or $marker.keeperCreation -cne $ctx.keeperCreation -or
   $parent.ExecutablePath -cne $freeze.slimTools.python.path -or
   (Get-FileHash -LiteralPath $parent.ExecutablePath).Hash.ToLowerInvariant() -cne $freeze.slimTools.python.sha256){throw 'Postcheck parent differs'}
& $parent.ExecutablePath -I -S (Join-Path $stage 'identity.py') $warmKeeper.Control ([string]$parent.ProcessId)
if($LASTEXITCODE -ne 0){throw 'Keeper image, command or creation differs'}
$script:ValidatedSlimKeeperPid=[int]$parent.ProcessId
