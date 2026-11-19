# Windows x64 alpha installer

Open `Polyloquy-Alpha-0.1.0-x64.msi` from a standard Windows account, then choose **Polyloquy Alpha** in Start. The package installs to `%LOCALAPPDATA%\Polyloquy Alpha`. An existing unrelated folder or Start shortcut with that name must be moved before a first installation. Close the application before uninstalling **Polyloquy Alpha** in Windows Settings. Windows Installer also accepts `msiexec /x {7F80A8DB-C6AF-4A0F-9C5B-76074BC63E03}`.

This private alpha MSI is unsigned. Compare its SHA-256 with the digest accompanying the release. The package contains the Flutter client only. Configure an agency separately using the approved enrollment process. Device access and session retirement remain server operations. Uninstall handles the installed binaries, shortcut and installer registration.

## Building

Run the following PowerShell command from this directory on Windows. Choose a new output directory each time.

```powershell
.\build.ps1 -ReleaseZip C:\inputs\Polyloquy-Windows-x64-e1c4e34.zip -WixZip C:\inputs\wix314-binaries.zip -RuntimeDirectory 'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Redist\MSVC\14.52.37025\x64\Microsoft.VC145.CRT' -OutputDirectory C:\builds\polyloquy-msi
```

The builder pins the application ZIP, WiX 3.14.1 portable tool ZIP and three x64 release-runtime DLLs by SHA-256. The runtime DLLs must also pass Windows Authenticode verification as Microsoft binaries. The WiX archive digest matches the one Tauri uses for this release. WiX is a build dependency under the Microsoft Reciprocal License. [WiX release](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm) · [Tauri WiX pin](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/msi/mod.rs)

The executable and Flutter plugins import `msvcp140.dll`, `vcruntime140.dll` and `vcruntime140_1.dll`. Packaging those unmodified x64 release DLLs beside the executable supports standard-user installation. Local servicing requires a rebuilt package when the runtime changes. Redistribution is subject to the Visual Studio license terms for the licensed development installation. [Visual Studio 2026 distributable files](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution) · [Microsoft local deployment guidance](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)

The build runs the Windows Installer validation suite. Inspect `validation.log` for the per-user directory reports (ICE91) and the private Flutter icon-font language report (ICE60). Other validation warnings fail the build. The manifest records the resulting MSI digest and the hashes of all 17 installed files. Windows Installer packages carry unique build metadata, so compare hashes against the manifest for the specific build.

## Checking the installation

```powershell
.\verify-install.ps1 -BuildDirectory C:\builds\polyloquy-msi -EvidenceDirectory C:\builds\polyloquy-install-check
```

Use a non-elevated account with no existing Polyloquy Alpha installation, matching folder, or shortcut. Verification installs the actual MSI, checks its Windows Installer registration, opens the Start menu shortcut and inspects the responsive process and loaded runtime paths. It then closes the app and removes this test installation. Logs and a JSON result are written to the new evidence directory. A test-owned marker exercises retention of an unregistered file. Installer verification leaves authentication and cross-device acceptance open.

For the next major upgrade, advance one of the first three MSI product version fields and generate a new product code. Preserve the upgrade code and stable component ownership. Exercise upgrade, rollback and data retention with both released packages.

## Windows verification on November 18, 2026

The tested unsigned MSI is 12,967,936 bytes. Its SHA-256 is `8ddf81cce131e7da76205e93f9b236f1c07452e7877bde12b6c136874f2ff2c2`. On this Windows x64 host, the complete validation run recorded 17 ICE91 messages and one ICE60 for the private icon font.

| Check | Observed result |
| --- | --- |
| Existing target directory, existing Start shortcut | Two separate first installs refused with code 1603 and the collision message. Both pre-existing contents survived. |
| Installation and product registration | Non-elevated install exited 0. Windows Installer reported product state 5, per-user assignment 0 and registered name **Polyloquy Alpha**. |
| Payload and launch | All 14 application files and three Microsoft runtime files matched their hashes. The Start menu shortcut opened a responsive native window. All three runtime DLLs loaded from the installed application directory. |
| Closure and removal | The window closed normally with exit 0. Uninstall returned 0 and Windows Installer reported unknown product state (−1). The test's extra file survived. |

The SHA-256 of the resulting install receipt is `f4c4d6ffed5d483378ca6786ad6b66eb752a06959bb1832fa48b09414ccef8d9`. The payload manifest SHA-256 is `2e2cd56a15b2da7d626b3e4bcc27f9c20f8935b3c96b026433255543315552c8`. Earlier verifier attempts retained successful install/remove evidence and exposed incorrect assumptions about the registry, COM collection and shortcut path formatting. The corrected run above exercised the installed process and cleanup.

Installed browser sign-in, recovery, device-to-device workflows, publisher signing, additional Windows hosts, upgrades and rollback remain open. The test account had an existing system Visual C++ runtime. The process inspection establishes that this executable loaded the three distributed copies.
