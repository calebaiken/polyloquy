#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BuildDirectory,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$PriorMsi,
    [switch]$PackageLifecycleOnly,
    [switch]$StartLaunchOnly,
    [ValidateRange(0,900)][int]$ObservationSeconds = 0,
    [ValidateRange(0,120)][int]$RelaunchAfterSeconds = 0
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($PackageLifecycleOnly -and $StartLaunchOnly) {
    throw 'Choose either package lifecycle or Start launch verification.'
}
if ($RelaunchAfterSeconds -and (!$StartLaunchOnly -or !$ObservationSeconds)) {
    throw 'A relaunch requires -StartLaunchOnly and a nonzero observation period.'
}
if ($ObservationSeconds -and !$StartLaunchOnly) {
    throw 'An observation window requires -StartLaunchOnly.'
}

# Recheck the complete installed payload and shortcut after any observation window.
function Confirm-InstalledPayload {
    $actualFiles = @(Get-ChildItem -LiteralPath $installPath -Recurse -File | Where-Object { $_.FullName -ne $sentinel })
    if ($actualFiles.Count -ne $manifest.files.Count) { throw 'Installed file count differs from build manifest.' }
    foreach ($file in $actualFiles) {
        $relative = $file.FullName.Substring($installPath.Length + 1).Replace('\', '/')
        $row = @($manifest.files | Where-Object { $_.path -ceq $relative })
        if ($row.Count -ne 1 -or (Get-FileHash -LiteralPath $file.FullName).Hash -ne $row[0].sha256) { throw "Unexpected installed bytes: $relative" }
    }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($shortcut)
    if (!(Test-Path -LiteralPath $shortcut) -or $link.TargetPath -ne $exe -or $link.Arguments -or
        $link.WorkingDirectory.TrimEnd('\') -ne $installPath) {
        throw 'Unexpected Start menu shortcut.'
    }
    $report.shortcutTarget = $link.TargetPath
    $report.shortcutWorkingDirectory = $link.WorkingDirectory
    return $actualFiles.Count
}

function Invoke-WindowsInstaller([string]$Operation, [string]$Target, [string]$Log) {
    $arguments = "$Operation `"$Target`" /qn /norestart /l*v `"$Log`""
    $process = Start-Process -FilePath "$env:WINDIR\System32\msiexec.exe" -ArgumentList $arguments -PassThru -WindowStyle Hidden
    $process.WaitForExit()
    return $process.ExitCode
}

function Import-FlutterAccessibility {
    if ('PolyloquyInstaller.EnrollmentWindow' -as [type]) { return }
    $helper = Join-Path $PSScriptRoot 'verify-enrollment-window.cs'
    if ($PSVersionTable.PSEdition -eq 'Core') {
        Add-Type -AssemblyName Accessibility
        $refs = @((Get-ChildItem -LiteralPath (Join-Path $PSHOME 'ref') -Filter '*.dll').FullName) +
            @([Accessibility.IAccessible].Assembly.Location)
        Add-Type -Path $helper -ReferencedAssemblies $refs -CompilerOptions '/nowarn:1701'
    } else {
        Add-Type -Path $helper -ReferencedAssemblies Accessibility
    }
}

function Read-UiaPasswordFlag($Element, [int]$OwnerPid) {
    if ($null -eq $Element -or $Element.Current.ProcessId -ne $OwnerPid -or
        $Element.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) {
        throw 'Could not identify an edit control belonging to the inspected window.'
    }
    # Suppress the UIA default value. An unsupported property must not be
    # recorded as an observed false password flag.
    $flag = $Element.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsPasswordProperty, $true)
    if ($flag -isnot [bool]) { throw 'The UIA edit does not expose IsPassword.' }
    return $flag
}

function Test-PasswordControls {
    $control = [ordered]@{ uia = 'UNVERIFIED'; msaa = 'UNVERIFIED' }
    try {
        Import-FlutterAccessibility
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        [PolyloquyInstaller.EnrollmentWindow]::WithPasswordControls({
            param([IntPtr]$Plain, [IntPtr]$Password)
            try {
                $control.msaaPlain = [PolyloquyInstaller.EnrollmentWindow]::NativeEditIsProtected($Plain)
                $control.msaaPassword = [PolyloquyInstaller.EnrollmentWindow]::NativeEditIsProtected($Password)
                $control.msaa = $(if (!$control.msaaPlain -and $control.msaaPassword) { 'PASS' } else { 'FAIL' })
            } catch { $control.msaaFailure = $_.Exception.Message }
            try {
                $control.uiaPlain = [PolyloquyInstaller.EnrollmentWindow]::NativeUiaEditIsPassword($Plain)
                $control.uiaPassword = [PolyloquyInstaller.EnrollmentWindow]::NativeUiaEditIsPassword($Password)
                $control.uia = $(if (!$control.uiaPlain -and $control.uiaPassword) { 'PASS' } else { 'FAIL' })
            } catch { $control.uiaFailure = $_.Exception.Message }
        })
    } catch {
        $control.uia = 'UNVERIFIED'; $control.msaa = 'UNVERIFIED'
        $control.failure = $_.Exception.Message
    }
    return $control
}

function Read-FlutterUiaFields([IntPtr]$Handle, [int]$OwnerPid) {
    $result = [ordered]@{ status = 'UNAVAILABLE'; root = 'FLUTTERVIEW'; client = 'Native IUIAutomation' }
    try {
        $fields = [PolyloquyInstaller.EnrollmentWindow]::ReadNativeUiaFields($Handle, $OwnerPid)
        $result.enrollmentIdIsPassword = $fields[0]; $result.ticketIsPassword = $fields[1]
        $result.status = 'OBSERVED'
    } catch { $result.reason = $_.Exception.Message }
    return $result
}

function Test-InstalledWindow([Diagnostics.Process]$App, [switch]$Inbox) {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $window = [Windows.Automation.AutomationElement]::FromHandle($App.MainWindowHandle)
    if ($window.Current.ProcessId -ne $App.Id) { throw 'The accessibility root belongs to another process.' }
    function Find-Control([string]$Name, [string[]]$Alternatives = @()) {
        for ($attempt = 0; $attempt -lt 15; $attempt++) {
            foreach ($candidate in @($Name) + $Alternatives) {
                $condition = [Windows.Automation.PropertyCondition]::new(
                    [Windows.Automation.AutomationElement]::NameProperty, $candidate)
                $element = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
                if ($null -ne $element -and $element.Current.ProcessId -eq $App.Id) { return $element }
            }
            Start-Sleep -Milliseconds 200
        }
        throw "Windows accessibility did not expose '$Name' in the installed window."
    }
    function Invoke-Control($Element) {
        if ($App.HasExited -or $Element.Current.ProcessId -ne $App.Id -or !$Element.Current.IsEnabled) {
            throw 'The installed accessibility control changed.'
        }
        $pattern = $null
        if ($Element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
        } else {
            throw 'The installed control did not expose an accessibility action.'
        }
    }
    if ($Inbox) {
        function Select-Destination([string]$Label, [string]$Ordinal, [string]$Marker) {
            $target = Find-Control $Label @("$Label`n$Ordinal", "$Ordinal`n$Label", "$Label, $Ordinal", "$Ordinal, $Label", "$Label $Ordinal", "$Ordinal $Label")
            if ($target.Current.ControlType -notin @([Windows.Automation.ControlType]::Button,
                    [Windows.Automation.ControlType]::TabItem, [Windows.Automation.ControlType]::RadioButton)) {
                throw 'The installed navigation control did not expose an actionable role.'
            }
            if ($App.HasExited -or $target.Current.ProcessId -ne $App.Id -or !$target.Current.IsEnabled) {
                throw 'The installed navigation control changed.'
            }
            $selection = $null
            if ($target.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
                $selection.Select()
            } else { Invoke-Control $target }
            $null = Find-Control $Marker
        }
        try { Select-Destination 'Inbox' 'Tab 4 of 4' 'Select a workspace to open its mailboxes.' }
        finally { Select-Destination 'Conversation' 'Tab 1 of 4' 'Select or create a workspace and discussion to begin.' }
        return
    }
    Invoke-Control (Find-Control 'Use enrollment invitation')
    $idField = Find-Control 'Enrollment ID'
    $ticketField = Find-Control 'Single-use ticket'
    $cancel = Find-Control 'Cancel enrollment'
    if ($idField.Current.ControlType -ne [Windows.Automation.ControlType]::Edit -or
        $ticketField.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) {
        throw 'Windows accessibility exposed the enrollment labels without their editable controls.'
    }
    $plain = Read-UiaPasswordFlag $idField $App.Id
    $protected = Read-UiaPasswordFlag $ticketField $App.Id
    Import-FlutterAccessibility
    $view = [PolyloquyInstaller.EnrollmentWindow]::FlutterView($App.MainWindowHandle, $App.Id)
    $nativeFields = Read-FlutterUiaFields $view $App.Id
    $observed = [ordered]@{
        result = $(if (!$plain -and $protected -and $nativeFields.status -eq 'OBSERVED' -and
            !$nativeFields.enrollmentIdIsPassword -and $nativeFields.ticketIsPassword) { 'PASS' } else { 'PARTIAL' })
        formOpened = $true
        enrollmentIdControl = $idField.Current.ControlType.ProgrammaticName
        ticketControl = $ticketField.Current.ControlType.ProgrammaticName
        enrollmentIdIsPassword = $plain
        ticketIsPassword = $protected
        flutterUia = $nativeFields
    }
    Invoke-Control $cancel
    $null = Find-Control 'Use enrollment invitation'
    $observed.cancelVerified = $true
    return $observed
}

function Test-SecureTicketVersion([string]$Version) {
    # The release table rejects unknown versions before any installation.
    [version]$Version -ge [version]'0.1.5'
}

function Test-EnrollmentWindow([Diagnostics.Process]$App, $Calibration, [string]$Version, [string]$EvidenceRoot) {
    if (Test-SecureTicketVersion $Version) {
        $observed = [ordered]@{
            result = 'UNVERIFIED'; provider = 'Flutter MSAA and native Windows IUIAutomation/MSAA'
            scope = 'Owned ticket dialog and form using generated keyboard input; browser enrollment action never invoked'
        }
        try {
            if ($Calibration.msaa -ne 'PASS' -or $Calibration.uia -ne 'PASS') {
                throw 'Both providers must distinguish the blank protected and plain reference edits.'
            }
            $receipt = [PolyloquyInstaller.TicketReceipt]::new()
            $observed.observations = $receipt
            [PolyloquyInstaller.EnrollmentWindow]::VerifySecureTicket($App.MainWindowHandle, $App.Id, $receipt, {
                param([IntPtr]$Window, [int]$OwnerPid)
                $now = [DateTime]::UtcNow
                $ready = [ordered]@{
                    pid = $OwnerPid; hwnd = $Window.ToInt64(); title = $App.MainWindowTitle
                    readyUtc = $now.ToString('o'); deadlineUtc = $now.AddSeconds(120).ToString('o')
                }
                $ready | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $EvidenceRoot 'foreground-ready.json') -Encoding UTF8
            })
            $observed.result = 'PASS'
        } catch { $observed.failure = $_.Exception.Message }
        return $observed
    }
    try {
        $observed = Test-InstalledWindow $App
        $observed.provider = 'UI Automation'
        if ($Calibration.uia -ne 'PASS') { $observed.result = 'PARTIAL' }
        return $observed
    } catch {
        $uiaFailure = $_.Exception.Message
        try {
            Import-FlutterAccessibility
            $uiaResult = [ordered]@{ fields = $null }
            $flags = [PolyloquyInstaller.EnrollmentWindow]::VerifyFields($App.MainWindowHandle, $App.Id, {
                param([IntPtr]$View)
                $uiaResult.fields = Read-FlutterUiaFields $View $App.Id
            })
            $msaaConfirmed = $Calibration.msaa -eq 'PASS' -and !$flags[0] -and $flags[1]
            $uia = $uiaResult.fields
            $uiaObserved = $null -ne $uia -and $uia.status -eq 'OBSERVED' -and $Calibration.uia -eq 'PASS'
            $uiaConfirmed = $uiaObserved -and !$uia.enrollmentIdIsPassword -and $uia.ticketIsPassword
            $confirmed = ($msaaConfirmed -or $uiaConfirmed) -and
                ($Calibration.msaa -ne 'PASS' -or $msaaConfirmed) -and (!$uiaObserved -or $uiaConfirmed)
            return [ordered]@{
                result = $(if ($confirmed) { 'PASS' } else { 'PARTIAL' })
                provider = 'MSAA'; formOpened = $true; enrollmentIdControl = 'ROLE_SYSTEM_TEXT'
                ticketControl = 'ROLE_SYSTEM_TEXT'; enrollmentIdIsPassword = $flags[0]; ticketIsPassword = $flags[1]
                flutterUia = $uia
                cancelVerified = $true; uiaFailure = $uiaFailure
            }
        } catch {
            return [ordered]@{
                result = 'UNVERIFIED'; uiaFailure = $uiaFailure; msaaFailure = $_.Exception.Message
            }
        }
    }
}

$identity = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this current-user acceptance check from a non-elevated session.'
}
$build = (Get-Item -LiteralPath $BuildDirectory).FullName
$manifest = Get-Content -LiteralPath (Join-Path $build 'installer-manifest.json') -Raw | ConvertFrom-Json
$productVersion = $manifest.productVersion
# Each released MSI supplies the upgrade pin for its successor. The current
# candidate is validated against the build manifest before installation.
$releases = [ordered]@{
    '0.1.3' = @{ code = '{5A12C895-C3DD-45C2-94EC-0F1088068D25}'; sha256 = 'a14ceda4655531a3c16c22fe6497835e07be8e16e4fcd57899590bfd19aa3ae2' }
    '0.1.4' = @{ code = '{CABEC886-C7B7-499F-BF2F-89A2011EE41A}'; sha256 = 'dd16ea84403ca3ec836a778527477898a0e1d4d56e5171979193dc550ff4ea28' }
    '0.1.5' = @{ code = '{627FA0EB-2916-4961-BFBA-BA6A1C88FD88}'; sha256 = 'ba2054d2b1f28f2e46d9c0690eb7e81c8391e8cb232773217237808557af2652' }
    '0.1.6' = @{ code = '{2568E466-116F-4937-8608-2E65A611D4A7}'; sha256 = '2009583265c693b1f51fb258c6642d76d1d65247a0b2c535e28d47853d25bc30' }
    '0.1.7' = @{ code = '{880A765C-A681-4DFA-8BCC-876169787E6E}'; sha256 = '330061fad4f5418eaddff31ee208b755fba109174ddde44256af3bb836c29a3e' }
    '0.1.8' = @{ code = '{1B0B85A4-EAFB-4D4A-8BA9-9E9A9315A38B}'; sha256 = '17813e3514cccfe2087c7cd4316c2a35995c6012e6781ce2d03211f75a48bd0f' }
    '0.1.9' = @{ code = '{0F59D20B-F9C5-49A6-90BF-A7F6CFD7148A}'; sha256 = 'f35f96b855304f71c44f15dade81cab3428f9482e87da2193716882549cb011e' }
    '0.1.10' = @{ code = '{B0A99E8F-7BFC-45C7-B821-17C27A4B50A2}'; sha256 = 'a7d424a76213c0f822c14ff2453edd133e23a99a31c0c7b19fb1b29ec50b8677' }
    '0.1.11' = @{ code = '{1A841DF2-66B1-4085-A838-227B869D8DFE}'; sha256 = '1fc8f6b063d8bf3549d607e0a42bfeb3321686145f99e33d860c3f745cfa6fb9' }
    '0.1.12' = @{ code = '{472B2A29-60DB-45C3-9F5F-39746F89EF82}'; sha256 = 'eff9107d923d12cb14131fe048f0e9bd29829196e21827c5f05da52a4798045e' }
    '0.1.13' = @{ code = '{0EAAFE04-9BEB-40AB-B3AA-5C3A592ED68D}'; sha256 = '671d9e3bb412e5ef6b675f5d76b25d57ab8fd303ddd0fa1c2ce76efc0f48b5a6' }
    '0.1.14' = @{ code = '{AD8856D5-53D9-45A2-ABDE-68DF06508DB7}'; sha256 = '73fc5eead61821c1ed8ab373abf17708312698cfaff291f117f02119063b906e' }
    '0.1.15' = @{ code = '{B601DE34-CEC5-4545-A20A-3BC2036705EE}'; sha256 = '7531d26cde43c3e411a59454ceafa81e7813a6ff5a6d4355594a86ae9a175180' }
    '0.1.16' = @{ code = '{2FC7AD79-CAE4-46CA-83DB-B9C2802F6469}'; sha256 = '4bac7e884cb7dae4b4bcad402766c6fb4e569068e53a6d2ffceb5a28f0aeac96' }
    '0.1.17' = @{ code = '{01A27B45-AD8D-7A66-8056-17D25F938497}'; sha256 = '2948e5d8541db2964dfd007dd730169a84e9654ee45d942a5350a0eb78124827' }
    '0.1.18' = @{ code = '{01A27CF5-3BDD-7A67-88B0-EAB9E42BFAE5}'; sha256 = '73fa81d3227a836e188c519e5f431a5b6589a6fb4e351be5a5fccad53d31c806' }
    '0.1.19' = @{ code = '{FE2B82DD-F6CA-45AA-8EDD-9D88F49CC70A}'; sha256 = '955bb8e24252ceacab6ea8d5511d9bb682f4a17e60733c3a05ccf5d118eb5e87' }
    '0.1.20' = @{ code = '{01A282A8-8136-7019-91C0-5AED2C2DAE4C}'; sha256 = '4dbcb6580fb83451d3185756751ff08b83a51b264d7b85fd9cfa82b528fb296d' }
    '0.1.21' = @{ code = '{743FB8D0-CADD-4A41-9C76-94AB84B252EF}'; sha256 = '8bd716ca5a64a744433a26923a57543f2a13abccbc3999713c1a8a6c42d122fa' }
    '0.1.22' = @{ code = '{92813134-C4DB-4ADA-B2A0-9360C4B97F3C}'; sha256 = 'f50b3ed90f0714c6e787e516d03ef851c41fae34b8416ba33aad5a5161a5b212' }
    '0.1.23' = @{ code = '{01A2839B-A1A9-71CB-A0CE-B7E1F7DE8C80}'; sha256 = '5b80d432017dbd2f91cb508f4671a90a02b19748e7a64b768dd7a8beeaa878db' }
    '0.1.24' = @{ code = '{D9ED076B-E1E6-4198-B4B8-4E7CED872B76}'; sha256 = '4219aa1220bbb26b099b803fc8dbbf456aba2d07daa9372d80d7ee3641e71b22' }
    '0.1.25' = @{ code = '{B4EC53B8-7C5B-4FE0-A257-939303421D8E}' }
}
$versions = @($releases.Keys)
$index = [Array]::IndexOf($versions, $productVersion)
if ($index -lt 1 -or ($productVersion -cin @('0.1.4', '0.1.5') -and $manifest.msiSha256 -ne $releases[$productVersion].sha256)) {
    throw 'The verifier does not recognize this Windows release.'
}
$product = $releases[$productVersion].code
$priorVersion = $versions[$index - 1]
$priorProduct = $releases[$priorVersion].code
$priorSha256 = $releases[$priorVersion].sha256
$olderProducts = @('{A3C624CD-69D6-4282-ADAF-21504910238D}', '{09242DDB-C75C-48B0-BC72-6678EA0869A6}', '{7F80A8DB-C6AF-4A0F-9C5B-76074BC63E03}')
for ($i = 0; $i -lt $index - 1; $i++) {
    $olderProducts += $releases[$versions[$i]].code
}
$upgradeCode = '{224AB2D2-47CA-4E84-B310-FBC08BEE2F7A}'
if ($PriorMsi) {
    $PriorMsi = (Get-Item -LiteralPath $PriorMsi).FullName
    if ((Get-FileHash -LiteralPath $PriorMsi).Hash -ne $priorSha256) { throw "Previous MSI does not match the verified $priorVersion release." }
}
$msi = Join-Path $build "Polyloquy-Alpha-$productVersion-x64.msi"
if ($manifest.productCode -ne $product -or $manifest.productVersion -ne $productVersion -or $manifest.files.Count -ne 18 -or
    $manifest.msiSha256 -ne (Get-FileHash -LiteralPath $msi).Hash) { throw 'The MSI and build manifest differ.' }
$localData = [Environment]::GetFolderPath('LocalApplicationData')
$installPath = Join-Path $localData 'Polyloquy Alpha'
$exe = Join-Path $installPath 'polyloquy.exe'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Polyloquy Alpha.lnk'
$installerKey = 'HKCU:\Software\Polyloquy\Installer\Alpha'
$uninstallRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$uninstallKey = Join-Path $uninstallRoot $product
$engine = New-Object -ComObject WindowsInstaller.Installer
function Get-ProductState([string]$Code = $product) {
    $engine.GetType().InvokeMember('ProductState', 'GetProperty', $null, $engine, @($Code))
}
$registeredMessage = 'Refusing to test over an existing Polyloquy Windows Installer registration.'
foreach ($knownProduct in (@($product, $priorProduct) + $olderProducts)) {
    if ((Get-ProductState $knownProduct) -ne -1 -or (Test-Path -LiteralPath (Join-Path $uninstallRoot $knownProduct))) {
        throw $registeredMessage
    }
}
# MajorUpgrade can also find versions whose product codes this verifier has never seen.
$relatedProducts = $engine.GetType().InvokeMember('RelatedProducts', 'GetProperty', $null, $engine, @($upgradeCode))
foreach ($relatedProduct in $relatedProducts) { throw $registeredMessage }
foreach ($path in @($installPath, $shortcut, $installerKey, $EvidenceDirectory)) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to touch an existing installation or evidence path: $path" }
}
$output = (New-Item -ItemType Directory -Path $EvidenceDirectory).FullName
$report = [ordered]@{ scope = 'Current-user MSI installation, Start menu launch, payload identity and uninstall'; result = 'INCOMPLETE'; msiSha256 = $manifest.msiSha256; elevated = $false }
if ($PackageLifecycleOnly) {
    $report.scope = 'Current-user MSI registration, shortcut target, installed files, data retention and uninstall'
    $report.clientLaunch = 'NOT_RUN'
    $report.enrollmentWindow = [ordered]@{ result = 'NOT_RUN' }
    $report.inboxWindow = [ordered]@{ result = 'NOT_RUN' }
}
if ($StartLaunchOnly) {
    $report.scope = 'Current-user MSI lifecycle and Start launch, responsive window, loaded runtime and clean exit'
    $report.clientLaunch = 'UNVERIFIED'
    $report.enrollmentWindow = [ordered]@{ result = 'NOT_RUN' }
    $report.inboxWindow = [ordered]@{ result = 'NOT_RUN' }
}
$installedByTest = $false
$priorInstalledByTest = $false
$process = $null
$sentinel = Join-Path $installPath ("polyloquy-qa-" + [guid]::NewGuid().ToString() + '.txt')
$sentinelText = [guid]::NewGuid().ToString()
try {
    # Exercise both collision guards through the unmodified product entry point.
    foreach ($collision in @($exe, $shortcut)) {
        if ($collision -eq $exe) { [IO.Directory]::CreateDirectory($installPath) | Out-Null }
        [IO.File]::WriteAllText($collision, $sentinelText)
        $label = if ($collision -eq $exe) { 'directory' } else { 'shortcut' }
        $collisionLog = Join-Path $output "collision-$label.log"
        try {
            $exitCode = Invoke-WindowsInstaller '/i' $msi $collisionLog
            if ($exitCode -eq 0) { $installedByTest = $true; throw "MSI accepted existing $label." }
            $refusal = Select-String -LiteralPath $collisionLog -SimpleMatch 'An existing Polyloquy Alpha folder or Start menu shortcut uses this location.' -Quiet
            if ($exitCode -ne 1603 -or !$refusal -or (Get-ProductState) -ne -1 -or [IO.File]::ReadAllText($collision) -cne $sentinelText) {
                throw "Existing $label collision did not fail closed."
            }
            $report["${label}CollisionExitCode"] = $exitCode
        } finally {
            if ([IO.File]::Exists($collision) -and [IO.File]::ReadAllText($collision) -ceq $sentinelText) {
                Remove-Item -LiteralPath $collision
                if ($collision -eq $exe) { [IO.Directory]::Delete($installPath, $false) }
            }
        }
    }
    if ($PriorMsi) {
        $report.priorMsiSha256 = $priorSha256
        $report.priorInstallExitCode = Invoke-WindowsInstaller '/i' $PriorMsi (Join-Path $output "install-$priorVersion.log")
        if ($report.priorInstallExitCode -ne 0) { throw "The $priorVersion prerequisite installation failed." }
        $priorInstalledByTest = $true
        $report.priorVersion = $engine.GetType().InvokeMember('ProductInfo', 'GetProperty', $null, $engine, @($priorProduct, 'VersionString'))
        if ((Get-ProductState $priorProduct) -ne 5 -or $report.priorVersion -ne $priorVersion) { throw 'The prerequisite version did not register.' }
        [IO.File]::WriteAllText($sentinel, $sentinelText)
    }
    $report.installExitCode = Invoke-WindowsInstaller '/i' $msi (Join-Path $output 'install.log')
    if ($report.installExitCode -ne 0) { throw "Install exit code $($report.installExitCode)" }
    $installedByTest = $true
    if ($PriorMsi) {
        $report.priorStateAfterUpgrade = Get-ProductState $priorProduct
        if ($report.priorStateAfterUpgrade -ne -1 -or [IO.File]::ReadAllText($sentinel) -cne $sentinelText) { throw "The upgrade did not retire $priorVersion and preserve the unowned file." }
        $report.upgradePreservedUnownedFile = $true
    }
    $report.installedProductState = Get-ProductState
    $report.assignmentType = $engine.GetType().InvokeMember('ProductInfo', 'GetProperty', $null, $engine, @($product, 'AssignmentType'))
    $report.registeredName = $engine.GetType().InvokeMember('ProductInfo', 'GetProperty', $null, $engine, @($product, 'InstalledProductName'))
    if ($report.installedProductState -ne 5 -or $report.assignmentType -ne '0' -or $report.registeredName -ne 'Polyloquy Alpha' -or !(Test-Path -LiteralPath $installerKey)) {
        throw 'Missing per-user product registration.'
    }
    $report.registeredVersion = $engine.GetType().InvokeMember('ProductInfo', 'GetProperty', $null, $engine, @($product, 'VersionString'))
    if ($report.registeredVersion -ne $manifest.productVersion) { throw 'Wrong product version is registered.' }
    $report.verifiedFiles = Confirm-InstalledPayload
    $report.shortcut = $shortcut
    $report.executable = $exe
    # A separate file exercises Windows Installer's exact component ownership during uninstall.
    if (!$PriorMsi) { [IO.File]::WriteAllText($sentinel, $sentinelText) }
    if ($PackageLifecycleOnly) {
        $report.result = 'PASS_PACKAGE_LIFECYCLE'
    } else {
        $launch = $report
        $readyFile = 'observation-ready.json'
        $launchCount = if ($RelaunchAfterSeconds) { 2 } else { 1 }
        for ($attempt = 1; $attempt -le $launchCount; $attempt++) {
            if ($attempt -eq 2) {
                $process = $null
                Start-Sleep -Seconds $RelaunchAfterSeconds
                $report.relaunch = [ordered]@{
                    delaySeconds = $RelaunchAfterSeconds
                    verifiedFiles = Confirm-InstalledPayload
                }
                $launch = $report.relaunch
                $readyFile = 'relaunch-ready.json'
            }
            if ($StartLaunchOnly -and @(Get-Process -Name 'polyloquy' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }).Count -ne 0) {
                throw 'An existing process already owns the exact installed executable.'
            }
            $launchedAt = [DateTime]::Now
            Start-Process -FilePath $shortcut
            $ready = $false
            for ($try = 0; $try -lt 100; $try++) {
                $matches = @(Get-Process -Name 'polyloquy' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -and $_.StartTime -ge $launchedAt.AddSeconds(-1) })
                if ($matches.Count -gt 1) { throw 'More than one exact installed process appeared.' }
                if ($matches.Count -eq 1) {
                    $process = $matches[0]
                    if ($process.MainWindowHandle -ne 0 -and $process.Responding) { $ready = $true; break }
                }
                Start-Sleep -Milliseconds 250
            }
            if (!$ready) { throw 'The installed window did not become responsive.' }
            $null = $process.Handle
            $launch.windowTitle = $process.MainWindowTitle
            if ($StartLaunchOnly -and $launch.windowTitle -cne 'polyloquy') {
                throw 'Unexpected primary window title for the installed executable.'
            }
            $launch.pid = $process.Id
            $launch.startedUtc = $process.StartTime.ToUniversalTime().ToString('o')
            $launch.localCrtModules = @(
                foreach ($name in @('msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll')) {
                    $module = @($process.Modules | Where-Object { $_.ModuleName -eq $name })
                    if ($module.Count -ne 1 -or $module[0].FileName -ne (Join-Path $installPath $name)) { throw "App-local runtime was not loaded: $name" }
                    $module[0].FileName
                }
            )
            if (!$StartLaunchOnly) {
                $report.passwordControls = Test-PasswordControls
                $report.enrollmentWindow = Test-EnrollmentWindow $process $report.passwordControls $productVersion $output
                try {
                    Test-InstalledWindow $process -Inbox
                    $report.inboxWindow = [ordered]@{ result = 'PASS'; provider = 'UI Automation'; emptyMailboxObserved = $true; conversationRestored = $true }
                } catch {
                    $uiaFailure = $_.Exception.Message
                    try {
                        Import-FlutterAccessibility
                        [PolyloquyInstaller.EnrollmentWindow]::VerifyInbox($process.MainWindowHandle, $process.Id)
                        $report.inboxWindow = [ordered]@{ result = 'PASS'; provider = 'MSAA'; emptyMailboxObserved = $true; conversationRestored = $true; uiaFailure = $uiaFailure }
                    } catch {
                        $report.inboxWindow = [ordered]@{ result = 'UNVERIFIED'; uiaFailure = $uiaFailure; msaaFailure = $_.Exception.Message }
                    }
                }
            }
            if ($ObservationSeconds) {
                # The operator checks the app separately. A launch receipt never attests to those actions.
                $launch.observation = [ordered]@{
                    pid = $process.Id
                    windowHandle = $process.MainWindowHandle.ToInt64()
                    deadlineUtc = [DateTime]::UtcNow.AddSeconds($ObservationSeconds).ToString('o')
                }
                $launch.observation | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output $readyFile) -Encoding UTF8
                $timer = [Diagnostics.Stopwatch]::StartNew()
                $finish = if ($attempt -eq 1) { 'end-observation' } else { 'end-relaunch' }
                while (!$process.WaitForExit(100) -and $timer.Elapsed.TotalSeconds -lt $ObservationSeconds) {
                    if ($RelaunchAfterSeconds -and (Test-Path -LiteralPath (Join-Path $output $finish) -PathType Leaf)) {
                        $launch.observation.endRequested = $true
                        break
                    }
                }
                $launch.observation.closedDuringObservation = $process.HasExited
            }
            if (!$launch.Contains('observation') -or !$launch.observation.closedDuringObservation) {
                if (!$process.CloseMainWindow() -or !$process.WaitForExit(15000)) { throw 'Installed window did not close normally.' }
            }
            $launch.exitedUtc = $process.ExitTime.ToUniversalTime().ToString('o')
            $launch.windowExitCode = $process.ExitCode
            if ($process.ExitCode -ne 0) { throw "Unexpected app exit code $($process.ExitCode)" }
        }
        if (!$StartLaunchOnly -and (Test-SecureTicketVersion $productVersion) -and $report.enrollmentWindow.result -ne 'PASS') {
            throw 'The installed native ticket acceptance check failed. See enrollmentWindow.'
        }
        if (!$StartLaunchOnly -and [version]$productVersion -ge [version]'0.1.15' -and $report.inboxWindow.result -ne 'PASS') {
            throw 'The installed inbox acceptance check failed. See inboxWindow.'
        }
        if ($StartLaunchOnly) {
            $report.clientLaunch = 'PASS'
            $report.result = 'PASS_START_LAUNCH'
        } else {
            $report.result = 'PASS'
        }
    }
} catch {
    $report.failure = $_.Exception.Message
} finally {
    try {
        if ($null -ne $process -and !$process.HasExited) {
            if (!$process.CloseMainWindow() -or !$process.WaitForExit(10000)) { throw 'Installed test process is still running.' }
        }
        if ($installedByTest) {
            $report.uninstallExitCode = Invoke-WindowsInstaller '/x' $product (Join-Path $output 'uninstall.log')
            $report.finalProductState = Get-ProductState
            if ($report.uninstallExitCode -ne 0 -or $report.finalProductState -ne -1) { throw 'Test MSI was not fully unregistered.' }
        }
        if ($priorInstalledByTest -and (Get-ProductState $priorProduct) -ne -1) {
            $report.priorCleanupExitCode = Invoke-WindowsInstaller '/x' $priorProduct (Join-Path $output "uninstall-$priorVersion.log")
            if ($report.priorCleanupExitCode -ne 0 -or (Get-ProductState $priorProduct) -ne -1) { throw 'The prerequisite test MSI remains registered.' }
        }
        if ($installedByTest -or $priorInstalledByTest) {
            foreach ($path in @($shortcut, $installerKey, $uninstallKey)) {
                if (Test-Path -LiteralPath $path) { throw "Uninstall left a registered item: $path" }
            }
            if (Test-Path -LiteralPath $sentinel) {
                $remaining = @(Get-ChildItem -LiteralPath $installPath -Force -Recurse)
                if ($remaining.Count -ne 1 -or $remaining[0].FullName -ne $sentinel -or [IO.File]::ReadAllText($sentinel) -cne $sentinelText) {
                    throw 'Unexpected files remain after uninstall.'
                }
                $report.preservedUnownedFile = $true
                Remove-Item -LiteralPath $sentinel
                [IO.Directory]::Delete($installPath, $false)
            } elseif ($report.result -in @('PASS','PASS_PACKAGE_LIFECYCLE','PASS_START_LAUNCH')) { throw 'Uninstall removed the unowned file.' }
        }
    } catch {
        $report.cleanupFailure = $_.Exception.Message
        $report.result = 'FAIL'
    }
    if ($report.Contains('failure')) { $report.result = 'FAIL' }
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'result.json') -Encoding UTF8
}
$expectedResult = if ($PackageLifecycleOnly) { 'PASS_PACKAGE_LIFECYCLE' } elseif ($StartLaunchOnly) { 'PASS_START_LAUNCH' } else { 'PASS' }
if ($report.result -ne $expectedResult) { throw "MSI verification failed. See $output\result.json" }
$report | ConvertTo-Json -Depth 5
