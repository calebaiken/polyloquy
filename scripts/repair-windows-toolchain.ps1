#Requires -RunAsAdministrator
param([string]$InstallPath='C:\Program Files\Microsoft Visual Studio\18\Community')
$ErrorActionPreference='Stop'
$setup='C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe'
$vswhere='C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
$records=@(& $vswhere -all -products * -format json | ConvertFrom-Json)
if(-not ($records | Where-Object {$_.installationPath -eq $InstallPath})){throw 'The explicitly selected existing installation was not found.'}
$destination=Join-Path $PSScriptRoot '..\docs\local\windows-toolchain-repair'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$records | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $destination 'before.json') -Encoding utf8
$steps=@(
  ('repair --installPath "'+$InstallPath+'" --passive --norestart'),
  ('modify --installPath "'+$InstallPath+'" --channelId VisualStudio.18.Release --add Microsoft.VisualStudio.Workload.NativeDesktop --includeRecommended --passive --norestart')
)
$receipts=@()
foreach($arguments in $steps){
  $child=Start-Process -FilePath $setup -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
  $receipts+=@{arguments=$arguments;exitCode=$child.ExitCode;finishedAt=(Get-Date).ToUniversalTime().ToString('o')}
  $receipts | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $destination 'steps.json') -Encoding utf8
  if($child.ExitCode -eq 3010){Write-Output 'Installation needs a Windows restart. No restart was performed.';exit 3010}
  if($child.ExitCode -ne 0){throw ('Visual Studio installer returned '+$child.ExitCode)}
}
& $vswhere -all -products * -format json | Set-Content -LiteralPath (Join-Path $destination 'after.json') -Encoding utf8
& $vswhere -products * -requires Microsoft.VisualStudio.Workload.NativeDesktop Microsoft.VisualStudio.Component.VC.Tools.x86.x64 Microsoft.VisualStudio.Component.VC.CMake.Project -property installationPath
Write-Output 'Installer commands finished. Run flutter doctor and an actual Windows build before accepting the toolchain.'
