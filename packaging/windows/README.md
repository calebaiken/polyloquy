# Windows x64 alpha installer

Windows 0.1.25 build 26 keeps sign-in unavailable until [local sign-out](../../docs/NATIVE_AUTH.md#refusal-while-resuming) finishes. A second refusal joins the first cleanup. Deletion failures still produce a warning.

The client supports [Activity search and cross-discussion review](../../clients/polyloquy/README.md#finding-run-details). It includes [owner invitations](../../docs/NATIVE_AUTH.md#from-an-enrolled-owner-client) for an agency with the enrollment adapters enabled. A discussion selected during an existing refresh waits for the new discussion to load. The client protects Inbox drafts and unconfirmed deliveries across restarts. After a verified reconnect, **Retry delivery** uses the original request key. A delivered work request requires separate activation. Resolve outstanding submissions before downgrading because older clients cannot read an entry with Inbox data. The client rechecks delayed actions after authorization and before transmission. Leaving a discussion or losing the connection retires outstanding permission to send. A deliberate retry recovers interrupted mock submissions with their original request keys. It reads discussions up to 16 MiB in parts of at most 4 MiB. Update the agency and its HTTPS proxy first. The client verifies a complete discussion before showing its reports or pending actions. The client reserves space for an encrypted draft before filling the local cache with history. When the cache is full, older messages can be fetched again from the agency. The client supports panel, roundtable, debate and one-level delegation for two to eight selected mock profiles. Conversation history retains the original names and versions. Inbox opens on the latest 25 entries when supported. The [client guide](../../clients/polyloquy/README.md#starting-a-discussion) describes the call caps, version checks and retry behavior. Starting a discussion requires the server's `mockRunPreconditions` capability.

Open `Polyloquy-Alpha-0.1.25-x64.msi` from a standard Windows account and choose **Polyloquy Alpha** in Start. The package installs to `%LOCALAPPDATA%\Polyloquy Alpha`. An existing unrelated folder or Start shortcut with that name must be moved before a first installation. Close the application before uninstalling **Polyloquy Alpha** in Windows Settings. Windows Installer also accepts `msiexec /x {B4EC53B8-7C5B-4FE0-A257-939303421D8E}`.

This private alpha MSI is unsigned. Compare its SHA-256 with the digest accompanying the release. The package contains the Flutter client only. Configure an agency separately using the approved enrollment process. Device access and session retirement remain server operations. Uninstall handles the installed binaries, shortcut and installer registration.

## Building

Use a fresh archive of `clients/polyloquy` at the full `appRevision` from `release.json`, with Git line-ending conversion off. Resolve the locked dependencies and run `flutter build windows --release --no-pub` there. From this directory run the commands below with fresh output paths. The first command compares tracked sources to Git, checks all 14 copied files against their build inputs, validates the x64 images and reads back the ZIP. For a new build, review the printed digest before pinning it in `release.json`. An existing pin only accepts the original bytes.

```powershell
python .\portable.py C:\builds\client 5b4811002911259610f480019db66c35ca9c396c C:\inputs\Polyloquy-Windows-x64-0.1.25-5b48110.zip
.\build.ps1 -ReleaseZip C:\inputs\Polyloquy-Windows-x64-0.1.25-5b48110.zip -WixZip C:\inputs\wix314-binaries.zip -RuntimeDirectory 'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Redist\MSVC\14.52.37025\x64\Microsoft.VC145.CRT' -OutputDirectory C:\builds\polyloquy-msi
```

The builder pins the application ZIP, WiX 3.14.1 portable tool ZIP and three x64 release-runtime DLLs by SHA-256. The runtime DLLs must also pass Windows Authenticode verification as Microsoft binaries. The WiX archive digest matches the one Tauri uses for this release. WiX is a build dependency under the Microsoft Reciprocal License. [WiX release](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm) · [Tauri WiX pin](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/msi/mod.rs)

The executable and Flutter plugins import `msvcp140.dll`, `vcruntime140.dll` and `vcruntime140_1.dll`. Packaging those unmodified x64 release DLLs beside the executable supports standard-user installation. Local servicing requires a rebuilt package when the runtime changes. Redistribution is subject to the Visual Studio license terms for the licensed development installation. [Visual Studio 2026 distributable files](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution) · [Microsoft local deployment guidance](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)

The build runs the Windows Installer validation suite. Inspect `validation.log` for the per-user directory reports (ICE91) and the private Flutter icon-font language report (ICE60). Other validation warnings fail the build. The manifest records the resulting MSI digest and the hashes of all 18 installed files. Windows Installer packages carry unique build metadata, so compare hashes against the manifest for the specific build.

## Checking the package without installing

Run this from the packaging directory on Windows with the 0.1.25 release artifacts. The final argument is the independently recorded MSI digest. A local rebuild can have a different digest. Verify its provenance before supplying a different value.

```powershell
python -I -S -B .\verify-package.py C:\builds\polyloquy-msi C:\inputs\Polyloquy-Windows-x64-0.1.25-5b48110.zip 337b1c2256b79206d40b0844461452143835e69bc408ba48adb92c760f730814
if ($LASTEXITCODE) { throw 'Package readback failed' }
```

The verifier opens the Windows Installer database read-only. It checks the upgrade family, both version bounds, the per-user root and the destination of each file through the component and directory tables. It unpacks the embedded cabinet into a temporary directory, checks each length and hash and compares the application ZIP against the release pin and manifest. It does not install the package or run its application.

## Checking the installation

```powershell
.\verify-install.ps1 -BuildDirectory C:\builds\polyloquy-msi -EvidenceDirectory C:\builds\polyloquy-install-check
.\verify-install.ps1 -BuildDirectory C:\builds\polyloquy-msi -EvidenceDirectory C:\builds\polyloquy-upgrade-check -PriorMsi C:\inputs\Polyloquy-Alpha-0.1.24-x64.msi
```

Add `-PackageLifecycleOnly` to check current-user registration, all 18 installed files, the Start shortcut target, upgrade data retention and uninstall. This produces `PASS_PACKAGE_LIFECYCLE` when all package checks succeed. The client stays closed and window checks remain `NOT_RUN`.

Use `-StartLaunchOnly` to include Start launch, a responsive main window, the loaded app-local runtime DLLs and clean exit. This mode produces `PASS_START_LAUNCH` when the launch and uninstall checks pass. It leaves sign-in, saved-discussion, enrollment and Inbox controls untouched.

For a separate operator exercise, add `-ObservationSeconds 300` to `-StartLaunchOnly`. The verifier writes the test process ID, window handle and deadline to `observation-ready.json` and waits for the window to close or the timer to expire (up to 900 seconds). It checks exit and uninstalls the test copy in either case. Record functional outcomes separately. A launch receipt establishes no sign-in or discussion result.

Use a non-elevated account with no existing Polyloquy Alpha installation, matching folder, or shortcut. The verifier checks for existing registrations of versions 0.1.0 through 0.1.25 and any other product sharing the upgrade code. For the upgrade test, it installs its own copy of the verified 0.1.24 MSI after checking its SHA-256 against `4219aa1220bbb26b099b803fc8dbbf456aba2d07daa9372d80d7ee3641e71b22`.

The default verification installs the candidate, checks its Windows Installer registration, opens the Start menu shortcut and inspects the responsive process and loaded runtime paths. It then closes the app and removes the test installation. Logs and a JSON result are written to the new evidence directory. A test-owned marker exercises retention of an unregistered file. For versions 0.1.5 through 0.1.25, the `enrollmentWindow` check requires a calibrated Windows password control in the installed application. It uses generated test characters to exercise entry, replacement and cancellation while leaving the public setup and enrollment ID empty. The separate inbox check opens the installed Inbox tab, looks for its empty-workspace instruction and returns to Conversation. Both checks run without credentials and must pass for a full 0.1.25 receipt. Installed browser sign-in, authenticated installation management and cross-device acceptance require separate tests.

At the start of the ticket test the verifier writes `foreground-ready.json`. If Windows leaves the Flutter view without keyboard focus, click once inside the blank **Private agency setup** field before the deadline and leave the window in front. The verifier supplies all synthetic input. A timeout fails the ticket check and the verifier removes the test copy.

For the next major upgrade, advance one of the first three MSI product version fields and generate a new product code. Preserve the upgrade code and stable component ownership. Exercise upgrade, rollback and data retention with both released packages.

## 0.1.25 Windows package verification

The unsigned 13,307,904-byte MSI from client `5b48110` has SHA-256 `337b1c2256b79206d40b0844461452143835e69bc408ba48adb92c760f730814`. The release folder is `windows-025` beside the checkout. Package validation reported only the expected icon font and per-user directory warnings. Independent readback matched both upgrade bounds, 18 installed paths and payloads and 15 application ZIP entries.

A standalone signed-out process exercised Agents, Activity, Inbox and Conversation and loaded the three app-local runtimes. It exited normally. The separate installed 0.1.20 executable hash stayed unchanged. A clean account is still needed for fresh installation, upgrade from 0.1.24, Start launch, protected entry and removal. See the [alpha ledger](../../docs/ALPHA_PROGRESS.md#windows-0125-2026-12-18).

## 0.1.24 Windows package verification

The unsigned 13,307,904-byte MSI from client `fd11170` has SHA-256 `4219aa1220bbb26b099b803fc8dbbf456aba2d07daa9372d80d7ee3641e71b22`. The local output folder is `windows-024` beside the checkout. The first WiX validation attempt could not reach Windows Installer. The retry with service access succeeded with 18 per-user ICE91 warnings and one ICE60 for the private icon font. Independent MSI table and cabinet checks verified both upgrade bounds, all 18 payload hashes and all 15 application ZIP entries.

The first inspection found the root window before the Flutter view was available. A second check waited for the view and exercised Agents, Activity, Inbox and Conversation in a hidden standalone window. All three app-local runtimes loaded, and the client exited with code zero. The existing 0.1.20 installation retained its original executable hash. Fresh installation, upgrade from 0.1.23, Start launch, protected ticket entry, installed browser login and uninstall require a clean Windows account or test machine. See the [alpha ledger](../../docs/ALPHA_PROGRESS.md#windows-0124-2026-12-17).

## 0.1.23 Windows package verification

The unsigned MSI from client `76398d5` has SHA-256 `5b80d432017dbd2f91cb508f4671a90a02b19748e7a64b768dd7a8beeaa878db`. The local output folder is `windows-023` beside the checkout. Readback verified both upgrade bounds and all 18 files. The packaged executable loaded all three app-local runtimes and switched between four native destinations in a hidden, disconnected window. The process exited with code zero. A separate 0.1.20 installation was already present. It remains untouched. Fresh installation, upgrade, foreground ticket entry, Start menu launch and uninstall are still open for 0.1.23. See the [alpha ledger](../../docs/ALPHA_PROGRESS.md#windows-0123-2026-12-17).

## 0.1.22 Windows package verification

The unsigned MSI from client `8953f7f` has SHA-256 `f50b3ed90f0714c6e787e516d03ef851c41fae34b8416ba33aad5a5161a5b212`. See the [alpha ledger](../../docs/ALPHA_PROGRESS.md#windows-0122-2026-12-17) for installation, upgrade and acceptance boundaries. Local build artifacts are in `windows-022` beside the checkout. The issuer requires an enrolled owner with recent MFA. The test ticket dialog on an unconfigured installation exercises the receiving side only.

## 0.1.21 Windows package verification

The unsigned MSI from client `b8cc797` has SHA-256 `8bd716ca5a64a744433a26923a57543f2a13abccbc3999713c1a8a6c42d122fa`. Fresh installation and upgrade from 0.1.20 passed in a standard Windows account. The first fresh attempt lost keyboard focus before protected input and was removed. The successful runs used a click in the blank setup field. The verifier checked synthetic protected input, replacement and cancellation, Inbox navigation, app-local runtimes, process exit and uninstall. The upgrade retired 0.1.20. The unowned test file survived.

A separate read of the installer tables and embedded cabinet checked the product and upgrade codes, both version bounds, 15 application files and three Microsoft runtimes. Windows Installer validation reported 18 ICE91 and one ICE60 warning. Offline setup needed directory junctions to the three locked Flutter plugins after metadata generation. The local release and receipts are in the sibling `windows-021` and `docs/local/native-mail-1217` folders. The installed checks used no account credentials. The separate [Inbox rehearsal](../../docs/ALPHA_PROGRESS.md#inbox-recovery-2026-12-17) used Flutter test processes.

## 0.1.20 Windows package verification

The unsigned x64 MSI from client `4d5cd1e` has SHA-256 `4dbcb6580fb83451d3185756751ff08b83a51b264d7b85fd9cfa82b528fb296d`. Fresh installation and upgrade from the pinned 0.1.19 package passed under a standard account. Both tests launched via Start, verified the runtime files, checked protected ticket entry and cancellation, opened Inbox, exited cleanly and uninstalled while preserving an unowned file. The upgrade retained that file and removed the previous product registration.

A separate read of the MSI tables and embedded cabinet verified the upper and lower upgrade bounds, all 18 payload hashes, the 15 ZIP files and three app-local C++ runtimes. Windows Installer validation reported 18 ICE91 and one ICE60 warning. The first offline dependency setup could not create symbolic links. The build used directory junctions to the three locked Windows plugin directories in the Flutter package cache. No Windows developer settings changed. Local evidence is in the sibling `windows-020` folder and `docs/local/native-guard-1217`. Installed authentication remains a separate gate.

## 0.1.19 Windows package verification

The local x64 build from `4811ebf` produced the MSI with SHA-256 `955bb8e24252ceacab6ea8d5511d9bb682f4a17e60733c3a05ccf5d118eb5e87`. The first fresh test could not verify the Inbox window. The fresh retry and the upgrade from 0.1.18 both verified 18 files, enrollment entry and cancellation, the Inbox round trip, uninstall and retention of an unrelated file. All three results are retained locally in the sibling `windows-019` evidence folder. These checks exercise the installed Flutter client. They do not exercise a real authenticated account or the mobile web interface.

## 0.1.18 Windows package verification

On 2026-12-15 the Windows x64 client passed standard-user fresh installation and upgrade from the verified 0.1.17 MSI. The new product retained the upgrade code, removed the old registration and preserved an unrelated file. Both checks validated all 18 installed files, Start launch, local C++ runtime modules, protected synthetic ticket input and replacement, cancellation, empty Inbox, return to Conversation, clean exit and uninstall. UI Automation missed the Conversation tab on both runs. Microsoft Active Accessibility verified the navigation.

| Output at client revision `125fbd86f32e621550f4c70860203f235084079a` | Bytes | SHA-256 |
| --- | ---: | --- |
| Unsigned x64 MSI | 13,271,040 | `73fa81d3227a836e188c519e5f431a5b6589a6fb4e351be5a5fccad53d31c806` |
| Application ZIP | 13,083,792 | `c8272c7ed13e0406b40f6fa2a675a6e8f2266769b244bd8f70d5de6f6e72324c` |

The release build used the locked Flutter packages and local plugin junctions. Independent inspection of the MSI tables and cabinet checked the upgrade rules and all 18 hashes. The 15 application files matched the verified ZIP. The other three were the app-local C++ runtime libraries. WiX reported 18 ICE91 warnings and one ICE60 warning.

### Installed large discussion

Repeat the [installed large-room exercise](#installed-large-room-exercise) with the 0.1.18 build and its matching agency. Use a fresh directory and append `--multipart` to both the Node command and the independent Python check. Supply the 0.1.18 MSI path to the Python check. The flag uses multibyte report contents and requires two consecutive ranges with a matching SHA-256 ETag.

The installed client read a 6,664-byte discussion, opened a 6,633,314-byte archive in two responses and returned to the same saved reply. Activity showed 23 report controls in order, one unresolved action and no calls on the paused run. The independent read-only database check matched both displayed run IDs and validated every report, one pending request, one mock invocation and an unchanged event cursor. The temporary installation was removed. This used a Windows development server on loopback. The authenticated HTTPS test used separate Dart processes.

## 0.1.17 Windows package verification

On 2026-12-15 the standard-user fresh install and upgrade from 0.1.16 both passed. Each run verified 18 files, registration, Start launch, local runtime DLLs, protected synthetic ticket entry and replacement, cancellation, empty Inbox, return to Conversation, clean exit, uninstall and retention of an unrelated file. Microsoft Active Accessibility confirmed the navigation after UI Automation missed the Conversation tab. The upgrade removed the old registration.

| Output at client revision `ae4867ec3415cbf3ca42068c669654eb98fdf1a9` | Bytes | SHA-256 |
| --- | ---: | --- |
| Unsigned x64 MSI | 13,266,944 | `2948e5d8541db2964dfd007dd730169a84e9654ee45d942a5350a0eb78124827` |
| Application ZIP | 13,082,378 | `020e69a5b35f5e40ea2ea5f8710d2323f42eb7d2a56d387a5b6a80b2f57426bd` |

An interrupted final copy left eight empty files and a partial Flutter DLL despite a successful compiler exit. The full set of build inputs reproduced the expected ZIP hash in memory. CMake recopied only the nine incomplete files from that build. The portable verifier then checked all 15 files and reproduced the expected ZIP on disk. Independent MSI table and cabinet inspection verified the upgrade rules, all 15 application files and three app-local C++ runtime DLLs. WiX reported 18 ICE91 warnings and one ICE60 warning.

### Installed large-room exercise

Use the built checkout with Node 24 and the matching MSI. Keep port 4317 free. Run the first command from the repository root in one terminal. Wait for `ready.json` and run the second command in a separate standard-user PowerShell at the same root. Choose a fresh evidence directory for each run.

```powershell
node --max-old-space-size=320 scripts/verify-installed-snapshot.mjs docs/local/installed-snapshot
.\packaging\windows\verify-install.ps1 -BuildDirectory C:\builds\polyloquy-msi -EvidenceDirectory docs/local/installed-snapshot/installation -StartLaunchOnly -ObservationSeconds 480
```

1. Use **Connect** at the loopback development address, select **Snapshot lab** and open **Orbit notes**. Confirm the orbital-period prompt and the saved mock response.
2. Switch to **Report archive**. Under **Activity**, record the completed and paused run IDs. Open **Actions and artifacts** on the paused run. Check for one review control and reports 1 through 23. Leave the action pending.
3. Return to **Orbit notes** and **Conversation**. Check the same saved response and close the app. The installer verifier removes the test installation. Wait for the agency to finish and write `verified.json`.
4. Check the stopped database and launcher evidence with Python 3.12 or later. Substitute the two run IDs from Activity in the order shown.

```powershell
python -I -S -B scripts/inspect-installed-snapshot.py docs/local/installed-snapshot C:\builds\polyloquy-msi\Polyloquy-Alpha-0.1.17-x64.msi COMPLETED_ID PAUSED_ID
```

The read-only HTTP exercise uses mock data on Windows loopback. The receipts correlate requests with the launch window. Record what was visible separately. This exercise leaves installed browser authentication, private HTTPS and physical device convergence open.

## 0.1.16 Windows package verification

The 2026-12-15 build used Flutter 3.47.8 and Dart 3.13.7 at client revision `ceed2405509c70a47f47202d36b97294b1dbc0dd`. The unsigned MSI is 13,262,848 bytes with SHA-256 `4bac7e884cb7dae4b4bcad402766c6fb4e569068e53a6d2ffceb5a28f0aeac96`. The 15-file application ZIP is 13,080,536 bytes with SHA-256 `75884e0a642f1599bbb9503b5d2d15ca2a254768a022e23b0ad04917eadce198`. WiX extraction now keeps the 68 root files needed for the build and licensing, saving 105,415,813 bytes of unpacked tools. The only validation warnings were 18 ICE91 reports and one ICE60 report.

A full disk left a partial runtime copy even though Flutter reported success. The portable check rejected it. After recovering space and verifying the build inputs, a forced CMake Runtime install restored the copied files. Independent MSI table and cabinet inspection matched all 18 hashes. Run `python -I -B tests/windows_portable_test.py -v` from the repository root for the five archive, source and copy regression tests.

Fresh installation and upgrade from the pinned 0.1.15 MSI both passed under a standard account. The verifier waited for the Flutter view itself to receive keyboard focus. Earlier attempts that checked only the foreground frame failed to open the ticket dialog or read the Inbox. UI Automation and MSAA verified the password flags. MSAA verified the empty Inbox and restored Conversation after UI Automation missed that tab. Both runs preserved the unrelated marker through removal. No browser sign-in or live enrollment was attempted.

## 0.1.15 Windows package verification

Application revision `f382d390e5d06f76aa41a248371c13167d6d810b` was built with Flutter 3.47.8 and Dart 3.13.7. The unsigned MSI is 13,266,944 bytes with SHA-256 `7531d26cde43c3e411a59454ceafa81e7813a6ff5a6d4355594a86ae9a175180`. The 15-file portable ZIP is 13,080,138 bytes with SHA-256 `2c7b4494e9c0a79471bab990b7f42894328e63ead2ddd177e7e698823861dce7`.

Independent readback of the MSI database and embedded cabinet matched all 18 files, including the three Microsoft-signed runtime DLLs. The upgrade table preserves the prior upgrade family and separates earlier and later versions at 0.1.15. The original 0.1.14 MSI was unavailable for a live upgrade.

A standard-user test refused directory and shortcut collisions, installed the client, checked all 18 files and launched the Start shortcut with three app-local runtime DLLs. Generated ticket entry, replacement, cancellation, focus return and fresh reopening passed. UI Automation and MSAA both identified the protected ticket. MSAA verified the empty Inbox and return to Conversation after UI Automation missed the Conversation tab. The window exited normally. Uninstall removed the registration and preserved a test-owned unrelated file. No browser enrollment or authenticated account was used.

### Installed roundtable across a full client exit

Run this disposable exercise with the original 0.1.15 MSI and its build manifest. Check the MSI digest against the pinned release above. Use a standard Windows account without an existing Polyloquy installation. The two processes use the development connection, synthetic profiles and no authentication. Leave port 4317 free. Use a fresh directory for each attempt. Keep the detailed receipts private.

In the first terminal at the repository root, use Node 24 with the locked dependencies. Start the [test agency](../../scripts/verify-installed-discussion.mjs) and wait for `ready.json` in the new directory. The test uses the compiled scheduler, two distinct profiles on the same mock model and an isolated SQLite database. It allows only the specified group submission, its exact retries, a prescribed profile change and relevant reads.

```powershell
npm.cmd run build
node --max-old-space-size=128 scripts/verify-installed-discussion.mjs docs/local/installed-roundtable
```

From the same root in a second PowerShell terminal, run the following with the actual build directory.

```powershell
.\packaging\windows\verify-install.ps1 -BuildDirectory C:\builds\polyloquy-msi -EvidenceDirectory docs/local/installed-roundtable/installation -StartLaunchOnly -ObservationSeconds 660 -RelaunchAfterSeconds 14
```

1. In the installed app, choose **Connect** under Local development. Select **Windows lab** and **Field notes**. Enter exactly `Review the orbital period` in Message draft.
2. Expand **Group discussion**, select **Roundtable**, then check **Reviewer** first and **Analyst** second. Confirm four mock calls with no retries. Choose **Start mock roundtable** once. The server writes `end-observation` on an accepted submission. The installer verifier closes the window, checks exit, waits 14 seconds, rechecks all files and the shortcut, and launches again.
3. In the new process, connect and select the same workspace and discussion. Check the prompt and both agents' two completed replies. In **Agents**, edit **Analyst**, changing only the name to `Analyst prime`. Save. Confirm version 2 with the same ID and verify that Conversation still credits Analyst v1. In **Activity**, record the completed run ID and check four invocations and all four original artifact labels. Close the app. Wait for both terminal commands to finish.
4. Check `installation/result.json`, `observed.json` and `verified.json`. The launcher records time and process evidence. The server records submission attempts and reads. Neither establishes what the window displayed. Run the [independent check](../../scripts/inspect-installed-discussion.py) using the ID you read in Activity. It compares the stopped database to the two process lifetimes, original profile versions, renamed agent, stored answers and usage. Use Python 3.12 or later.

```powershell
python -I -S -B scripts/inspect-installed-discussion.py docs/local/installed-roundtable RUN_ID_FROM_ACTIVITY
```

The observation period applies to each launch. In relaunch mode, an empty `end-observation` or `end-relaunch` file inside the installation evidence directory requests normal closure of the corresponding test process. If installation cannot start, creating an empty `stop` file at the evidence root ends the server with an incomplete result. It also times out after 35 minutes. Preserve failed attempts separately.

On 2026-12-15 two independent installations passed the loopback roundtable check. The second also passed the edit and historical attribution checks. Its four usage records and matching artifacts were created while the client was closed. The historical run finished 4.709 seconds after exit and 9.421 seconds before relaunch. The installer and app are unchanged. This exercise leaves browser MFA, protected drafts across a full client restart, physical iPhone and remote Linux acceptance open.

## Protected draft recovery in Flutter processes

Run from the repository root with a trusted Windows x64 Flutter SDK, the project's locked Node dependencies and the client's existing Flutter package configuration. Use the SDK that prepared the client. The Windows test uses the SDK compiler and test engine directly. Set `FLUTTER_ROOT` to the Flutter SDK directory.

```powershell
node --max-old-space-size=128 --import tsx scripts/verify-windows-drafts.mjs "$env:FLUTTER_ROOT"
```

The lab starts an isolated loopback agency and a synthetic issuer. It creates a disposable installation and uses only a random `Polyloquy.test.` credential name, a separate cache key and a temporary lock file. The test engine has the VM service disabled. Synthetic tokens travel through private pipes. Keep the parent running until it reports the result so it can clear the test records.

The first process holds the vault while a contender verifies exclusion. The server commits a mock request and substitutes a 503 for its receipt. After the first process saves a distinct edit, the parent terminates that writer during execution. A fresh process must recover the draft without authority or network requests, reconnect and read the matching completed reply. The parent requires zero automatic retries before authorizing one explicit retry. Both submissions must have identical bodies, status 201 and the same run ID before receipt suppression. The owner revokes the test installation. A further process must lose the key and ciphertext when the agency refuses its session, before signing out. A final process checks for residual data.

A successful run exits zero and prints JSON with session responses `[200,200,401]`, two offline request counts of zero, two identical client writes and one row each for the run, request, job, usage and artifact. The separate read-only SQLite check requires one accounted attempt and completion strictly between process lifetimes. If completion happens too early the timing check fails. Preserve that result and repeat under lower host load.

This tests shared client source on Windows with a synthetic authentication driver. MSI installation, Keycloak browser MFA, trusted HTTPS and iPhone operation require separate tests.

### Two registrations and two agency restarts

Use the same SDK and checkout for the extended check.

```powershell
node --max-old-space-size=184 --import tsx scripts/verify-windows-drafts.mjs "$env:FLUTTER_ROOT" --restart-agency
```

This variant enrolls two distinct client IDs through the test provider. Each Windows client uses its own random Credential Manager target, lease and encrypted draft. Before the task, both processes edit the same mock agent at version 1. The server accepts one update and returns 409 for the other. The peer loses its event stream and a snapshot request while the writer saves version 3. The peer must reconnect on its own, preserve its draft and publish version 4. The writer must observe that version on its uninterrupted stream. The peer then closes after saving a draft in the empty discussion. The writer exits during the admitted task. The first agency finishes the task before either Windows client starts again. Its database is then closed before a different Node process binds the same loopback origin. The test issuer stays up throughout.

The writer must find its pending request and its newer draft without sending anything. Only an explicit retry can recover its receipt. Both clients must read the same run ID, prompt ID, reply ID and text, while retaining different unsent drafts. The operator reads the same history through HTTP and revokes the writer. A second fresh Node process opens the same database. The writer must receive 401 and clear its local records. The peer must restore, read the same completed task and then clear only its own disposable local records.

Expect session statuses `[200,200,200,200,401,200]`, three distinct agency process IDs, zero requests during both offline checks per client, two identical run submissions, two operator reads and one completed invocation. A final independent SQLite connection checks the stopped agency. The first process also hosts the test issuer and stays alive after closing its agency. No process crash of the database or issuer is simulated.

## 0.1.14 Windows package verification

The unsigned MSI is 13,258,752 bytes with SHA-256 `73fc5eead61821c1ed8ab373abf17708312698cfaff291f117f02119063b906e`. The 15-file portable ZIP is 13,072,462 bytes with SHA-256 `593e1e859146b31b18797fa72dfce981af745ef757fe6484d3164c7584c8fbbe`.

The release compiled from application revision `cb4806ffa02a137db3fef6c0d53501c181a5245b` (packaging revision `c4291f564a66548266710e98f977331037a7e61b`). Independent MSI and cabinet readback matched all 18 embedded files (15 application files and three Authenticode-valid Microsoft CRT DLLs) and verified the upgrade rule against the pinned 0.1.13 MSI (`671d9e3bb412e5ef6b675f5d76b25d57ab8fd303ddd0fa1c2ce76efc0f48b5a6`).

Standard-user fresh installation (`PASS_PACKAGE_LIFECYCLE`), upgrade from 0.1.13 (`PASS_PACKAGE_LIFECYCLE`, retiring the 0.1.13 registration and preserving an unrelated test file), Start-menu launch (`PASS_START_LAUNCH`, responsive `polyloquy` window loading all three app-local CRT DLLs and exiting with code 0), directory and shortcut collision refusal (`1603`), and clean uninstall (`finalProductState: -1`) passed. Installed agent-profile editing and draft-preservation loopback checks, attended foreground ticket entry, authenticated private HTTPS browser sign-in, physical iPhone acceptance, and isolated Linux operations remain open.

## 0.1.13 Windows package verification

The unsigned MSI is 13,189,120 bytes with SHA-256 `671d9e3bb412e5ef6b675f5d76b25d57ab8fd303ddd0fa1c2ce76efc0f48b5a6`. The 15-file portable ZIP is 13,000,720 bytes with SHA-256 `1bb252059dd9cbde62eae0cd913044988c1d9a06002022721f40d3771bf456d4`.

The release compiled from 287 pinned files at application revision `5a938df771c1949a464ad3045cdf81ace054d0a5`. The source readback matched all 223 tested paths after accounting for the version edit. Independent MSI inspection matched 18 payload files, verified all three Microsoft runtime signatures and tested the upgrade rule against the exact 0.1.12 package.

Fresh installation, upgrade from 0.1.12, Start-menu launch, clean exit and uninstall passed. In a separate installed loopback test, all seven read requests advertised sync version 1. The app recovered from HTTP 422, displayed the refreshed reading and resumed at cursor 2. Independent readback confirmed zero writes, zero runs and clean uninstall.

The same MSI also passed the installed task-continuation test against a disposable loopback agency. Forwarding one saved response created a passive work request with zero new runs. After explicit activation, the first app process exited and all client connections closed before the agency completed the task. The second installed app launch displayed the exact persisted result. Independent readback confirmed one mock invocation, one artifact, one result delivery to the source agent, version 1 reads before and after reopening, and clean uninstall.

The native ticket component passed modeled focus and reply ordering checks. The installed 0.1.13 trial calibrated both Windows accessibility APIs, then reached its 120-second foreground timeout before opening the ticket form. The test copy uninstalled cleanly. Installed ticket entry remains open.

An additional upgrade trial canceled through Windows Installer after the prior executable disappeared and the exact 0.1.13 executable appeared. Windows restored all 18 prior files and the original Start shortcut. It failed to restore the 0.1.12 installed registration after access-denied errors while writing rollback metadata. The product remained in the advertised state. Automatic rollback remains open.

Separate recovery quarantined the exact test files, cleared the advertised state with the pinned 0.1.12 MSI, then reinstalled and uninstalled 0.1.12 to clear the remaining test key. Independent readback confirmed that both registrations and all live test paths were absent.

A local comparison MSI used the same 18 payload files and scheduled predecessor removal after `InstallExecute`. A normal upgrade replaced all 18 files, including the unversioned Flutter application, and preserved the synthetic marker. Canceling before predecessor removal returned Windows Installer code 1602 and restored the full 0.1.12 registration, payload, and exact shortcut. When cancellation was requested after predecessor removal during finalization, Windows completed the upgrade with exit code 0. [WiX upgrade scheduling](https://docs.firegiant.com/wix3/xsd/wix/majorupgrade/)

A separate explicit Windows Installer rollback request after confirmed predecessor removal returned 0. The prior files and shortcut returned. Windows logged 237 registry access denials during rollback. The predecessor remained advertised and the comparison package retained an installed registration. [Windows Installer transaction rollback](https://learn.microsoft.com/en-us/windows/win32/api/msi/nf-msi-msiendtransaction)

Recovery quarantined the verified test payload and cleared both test registrations through their exact MSI packages. A controlled reinstall and uninstall of 0.1.12 removed the remaining test key. Final readback confirmed all live test paths and all three checked product registrations were absent. Successful automatic rollback after predecessor removal remains open.

## 0.1.12 Windows package verification

The unsigned MSI is 13,185,024 bytes with SHA-256 `eff9107d923d12cb14131fe048f0e9bd29829196e21827c5f05da52a4798045e`. The 15-file portable ZIP is 13,000,272 bytes with SHA-256 `d0565d3a4b3220844ef9b6531024e5d216710ee0318b5fab6bc10a70fab787a7`.

The release compiled from 287 pinned files at application revision `f2e4bfbf6f1a533c1561c34e7128753512c29bac`. The 223 previously tested source files matched after accounting for the shared version edit. Independent inspection matched all 18 MSI payload files, validated the three Microsoft runtime signatures and verified the upgrade rule against the exact 0.1.11 package.

Fresh installation, upgrade from 0.1.11, Start-menu launch, clean exit and uninstall passed. In the installed loopback test, all four snapshot and three live requests advertised sync protocol version 1. After the server rejected cursor 1001 with HTTP 422, the client marked the old reading stale, displayed the exact refreshed reading and reopened events at cursor 2. Independent readback confirmed zero writes, zero runs and clean uninstall.

The attended protected-ticket trial opened the native dialog, focused the empty edit and confirmed its password state through MSAA and UI Automation. Native Cancel returned to the Flutter form. The verifier stopped during the first synthetic staging attempt. A second run with more detailed stage observations timed out waiting for foreground focus. Both trials uninstalled cleanly. Complete keyboard staging, replacement and cancellation, and trusted HTTPS sign-in remain open.

## 0.1.11 Windows package verification

The unsigned MSI is 13,180,928 bytes with SHA-256 `1fc8f6b063d8bf3549d607e0a42bfeb3321686145f99e33d860c3f745cfa6fb9`. The 15-file portable ZIP is 12,998,199 bytes with SHA-256 `7b7e03b7060ada250c265c673b791b0993be14a19e36e0d1e03274b65cb2bd1c`.

The exact release compiled from 286 pinned files at application revision `32729486bff61bdd977aad4fe0e0e0ebd8c47c21`. Only application version metadata changed from `6cc98c4`, which passed strict analysis and all 144 Flutter tests. Independent inspection checked all 18 MSI payload files, three signed Microsoft runtime DLLs, and the exact predecessor upgrade rule.

Fresh installation, upgrade from the pinned 0.1.10 MSI, Start-menu launch, clean exit and uninstall passed under a standard Windows account. The lifecycle checks verified installed files and shortcut targets and preserved the test's unrelated marker.

The installed app also passed the silent-stream test against a disposable loopback agency. It closed the server-held connection 45.021 seconds after the final heartbeat, visibly marked the old reading stale, displayed the exact updated reading from a fresh snapshot and resumed events at that snapshot's cursor. The run recorded zero app writes and zero executions and removed the test installation. Draft replay is covered by the separate Flutter regression.

## 0.1.10 Windows package verification

The unsigned MSI is 13,180,928 bytes with SHA-256 `a7d424a76213c0f822c14ff2453edd133e23a99a31c0c7b19fb1b29ec50b8677`. The 15-file portable ZIP is 12,997,076 bytes with SHA-256 `c76c0d63c66550281b8688e1b2174cf011bb3feb6de2055730ba607347c0a7de`.

Application revision `6851039a0f2490834849952ad114616d5491649c` passed strict analysis and all 143 Flutter tests. The independent MSI check matched all 18 payload files, validated all three Microsoft CRT signatures and verified the upgrade rule against the exact 0.1.9 predecessor.

Fresh installation, upgrade from 0.1.9 and uninstall passed under the standard Windows account. Both lifecycle trials matched the installed files and Start shortcut and preserved the test's unrelated file. The Start-menu trial opened a responsive app window, loaded all three bundled runtime DLLs, exited with code 0 and removed the test installation.

The same MSI passed saved-response forwarding against a disposable loopback agency. The installed app displayed the exact excerpt, and one passive delivery created zero new runs and tasks. Explicit recipient activation produced one mock invocation and one linked artifact. The installed app displayed the exact returned result in the source agent's Inbox, then exited and uninstalled cleanly. Authenticated private HTTPS acceptance remains open.

## 0.1.9 Windows package verification on November 19, 2026

The unsigned MSI is 13,172,736 bytes with SHA-256 `f35f96b855304f71c44f15dade81cab3428f9482e87da2193716882549cb011e`. The 15-file portable ZIP is 12,986,183 bytes with SHA-256 `343b9c70a1d80755a779d6e4caeff5ef8ccafaa48d36cf949ad96a33623db123`.

Application revision `21cdd53ceae88da8861526829a10834fbc0aee0e` passed strict Dart analysis and all 140 Flutter tests. Independent inspection checked executable version 0.1.9.10, all 18 installer payload files, three Microsoft-signed runtime DLLs and the related-product rules including the pinned 0.1.8 upgrade.

Fresh installation, upgrade from 0.1.8 and uninstall passed in the standard Windows account. Both package lifecycle trials verified all 18 installed files, the Start shortcut and retention of an unrelated file during uninstall. The Start launch trial opened a responsive `polyloquy` window from that shortcut, loaded all three bundled runtime DLLs, exited with code 0 and unregistered the package on uninstall. Installed browser sign-in and authenticated tool review remain open.

A separate installed trial used a disposable deterministic loopback agency. It exercised Inbox navigation, discussion selection, exact tool-argument review, explicit approval and opening the resulting artifact. The server recorded one digest-bound approval and two expected mock invocations. The installed app and fixture closed cleanly, and uninstall removed the application.

## 0.1.8 Windows package verification on November 19, 2026

The unsigned MSI is 13,152,256 bytes with SHA-256 `17813e3514cccfe2087c7cd4316c2a35995c6012e6781ce2d03211f75a48bd0f`. The 15-file portable ZIP is 12,968,583 bytes with SHA-256 `999be1e9f8f66a9abbc32277a0eb2a3a524e8518f60613e7d80f2c327819e06e`.

Application revision `15861c3c97fad752b75cb98385daa5075f00893f` passed strict Dart analysis and all 133 Flutter tests. Independent inspection of the MSI verified executable version 0.1.8.9, all 15 application files, three Microsoft-signed runtime DLLs and the upgrade rules for versions 0.1.0 through 0.1.7.

Fresh standard-user installation and upgrade from the pinned 0.1.7 MSI verified all 18 installed files and the Start shortcut target. The upgrade retired the prior registration. Both trials retained an unrelated test file on uninstall and returned the product to the absent state. The app stayed closed throughout these trials. Installed private HTTPS sign-in and authenticated offline reopen remain open.

## 0.1.7 Windows package verification on November 19, 2026

The unsigned MSI is 13,119,488 bytes with SHA-256 `330061fad4f5418eaddff31ee208b755fba109174ddde44256af3bb836c29a3e`. The 15-file portable ZIP is 12,936,676 bytes with SHA-256 `cd9c7b57993109e5e04297eeab91cef0f8b3eb84c7419cd765c775163ebe233c`.

Application revision `35d1afdde11008ee7641244e9eb0f205548a9284` passed strict Dart analysis and all 114 Flutter tests. Independent inspection of the MSI verified the executable version 0.1.7.8, all 15 application files, three Microsoft-signed runtime DLLs and the upgrade rules for versions 0.1.0 through 0.1.6.

Fresh installation and upgrade from 0.1.6 each verified all 18 installed files and the Start shortcut target under a standard Windows account. The upgrade retired the old registration. Both uninstalls removed the candidate registration and preserved an unrelated test file. These package trials kept the client closed. Installed sign-in, authenticated cross-device recovery, physical iPhone acceptance and isolated Linux deployment remain open.

## 0.1.6 Windows package verification on November 19, 2026

The unsigned MSI is 13,115,392 bytes. Its SHA-256 is `2009583265c693b1f51fb258c6642d76d1d65247a0b2c535e28d47853d25bc30`. The 15-file portable ZIP has SHA-256 `97c52d376b471d4cc5ccdd43013bf63563883999af293fc3085a305fcc09374b`.

The clean Windows x64 release used app revision `f03aba61ae389af22d3fe05e4a955ebd27448ed8`. CMake installs the root native asset index from Flutter's production manifest. The executable reports version 0.1.6.7. Strict Dart analysis passed, as did all 15 focused tests and all 104 tests in the full suite.

Independent inspection matched all 18 files in the MSI cabinet to the verified release and three Microsoft-signed runtime DLLs. Standard-user trials verified fresh installation, upgrade from the pinned 0.1.5 MSI, the Start shortcut target and uninstall. Both trials retained an unrelated test file and left the client closed. Installed launch, enrollment, browser sign-in, iPhone and Linux acceptance remain open.

## 0.1.5 Windows verification on November 19, 2026

The unsigned MSI is 13,139,968 bytes with SHA-256 `ba2054d2b1f28f2e46d9c0690eb7e81c8391e8cb232773217237808557af2652`. The release ZIP has SHA-256 `c9d3f85dbcdc85e84f6f5590096bd17609531a65e9e2b1f3d9380e51668d84c4`. Application revision `78ea5b570efb2346407953729fcca2fc1b6d7c2a` passed 97 Flutter tests. Strict Dart analysis found no issues on the same source files.

| Check | Observed result |
| --- | --- |
| Installer contents | Independent cabinet readback matched all 15 application files and three Microsoft-signed runtime DLLs. Repeating CMake’s Release install added the generated native-assets entry to its manifest. All 15 release files retained their SHA-256 digests. |
| Packaged password dialog | A Windows verifier loaded the exact packaged executable as resource data, checked dialog 102 and instantiated its blank control template. Windows UI Automation reported `IsPassword=true` and MSAA reported `STATE_SYSTEM_PROTECTED`. The verifier also checked the field’s accessible label and compared blank ordinary and password reference controls. |
| Fresh installation and upgrade from 0.1.4 | Both verified 18 installed files, launched the app from Start, opened Inbox, returned to Conversation and uninstalled successfully. The upgrade retired the 0.1.4 registration. The unrelated test file survived the upgrade and uninstall. |
| Installed ticket workflow | Both acceptance runs ended with the foreground check unverified. During each 120-second supervised wait, the installed application never opened its ticket dialog. Password semantics in the running app, keyboard entry, replacement and cancellation still require a passing foreground run. |

## 0.1.4 Windows verification on November 19, 2026

The unsigned MSI is 13,074,432 bytes and has SHA-256 `dd16ea84403ca3ec836a778527477898a0e1d4d56e5171979193dc550ff4ea28`. The release ZIP has SHA-256 `cb4c2911df96824b3ceb61d5bd19d00539d8ee116cee95af19a7a56534887bbe`. The packaged application revision `e0e96faf551752872bf8eeab33af1d3f224a12ac` passed strict Dart analysis and all 94 Flutter tests.

| Check | Observed result |
| --- | --- |
| Fresh standard-user installation and upgrade from 0.1.3 | Both launched a responsive app from Start, loaded the three packaged runtime DLLs and uninstalled successfully. The upgrade removed the prior registration. An unrelated file survived the upgrade and both uninstall checks. |
| Release and installer payload | Independent cabinet readback matched all 15 release files and three Microsoft-signed runtime DLLs. The build now installs the generated root-level `native_assets.json` listed in the CMake runtime manifest. |
| Installed Inbox | Windows accessibility opened Inbox, observed the instruction to select a workspace, and returned to Conversation in both installations. |
| Installed enrollment form | Fresh install and upgrade opened the form, found both fields and canceled. A subsequent fresh install calibrated the probe against blank native plain and password edits. Both Windows accessibility APIs distinguished those reference controls. On Polyloquy, MSAA reported the ticket and enrollment ID as ordinary edit fields. Native UI Automation could not find both named edits under the Flutter view. The ticket's password semantics remain an open accessibility defect. The check entered and read no field values. |
| Authenticated communication | Two signed, isolated Windows client connections to Fastify/SQLite observed passive delivery, one explicit mock invocation, one result after both connections closed and a read receipt visible to the peer. This was a separate interoperability test. |

Installed sign-in against a trusted private HTTPS agency, a physical iPhone and an isolated Linux host remain open. The unsigned MSI stays available for private Windows testing.

## 0.1.3 Windows verification on November 19, 2026

The unsigned MSI is 12,996,608 bytes. Its SHA-256 is `a14ceda4655531a3c16c22fe6497835e07be8e16e4fcd57899590bfd19aa3ae2`. The 14-file release ZIP has SHA-256 `150a8167fd9ad9ead3a5e4e72c2e743be0488f2cdd239c330fcb49567cc52283`. All 80 Flutter tests passed at application revision `59e8d5a6147571758755139aeeb097f76991828b`. Strict Dart analysis passed on the same application source.

Both a fresh standard-user installation and an upgrade from the pinned 0.1.2 MSI opened a responsive window from Start, loaded the three packaged runtime DLLs, and uninstalled successfully. All 17 installed payload files matched. The upgrade removed the prior registration and preserved an unrelated file through upgrade and uninstall. Independent inspection of the embedded cabinet matched each destination, size and digest to the release ZIP or the Microsoft runtime inputs. All three extracted runtime DLLs had valid Microsoft signatures.

On both installed copies, Windows accessibility opened the enrollment form, identified its two editable fields and canceled the form. MSAA did not confirm the ticket field's protected-state flag. The installed sessions stopped before enrollment. Authenticated use with a trusted private HTTPS agency, installed screen-reader behavior on a revoked device row, and interrupted-upgrade rollback remain open.

## 0.1.2 Windows verification on November 19, 2026

The MSI is 12,996,608 bytes and has SHA-256 `803254a17a38d7a559649729d809675bc1bf8182e797b42640dcff3c48cd209f`. Its release ZIP was built from `8f3f0c130fd214951feaf2b0310050f4547f5d9c` and has SHA-256 `6084ce3665a22af854e3d5f36f8a96791f28c9fd67fba0e2fa1b3109e05bff0e`. The full 79-test Flutter suite passed on that revision. Strict Dart analysis found no issues in the release source.

| Windows check | Observed result |
| --- | --- |
| Fresh install | Windows Installer registered 0.1.2 for the standard user. All 17 installed files matched their pins. Pre-existing directory and shortcut collision checks returned 1603. |
| Upgrade from 0.1.1 | Windows Installer retired the prior product and registered 0.1.2. The unrelated marker file survived the upgrade. |
| Independent MSI readback | A separate inspection opened the Installer database, verified its upgrade range, extracted the embedded cabinet and matched all 17 file names, destination paths, sizes and hashes. All three runtime signatures verified as Microsoft. The MSI itself is unsigned. |
| Launch and removal | Both checks launched the installed native window from Start, observed the three bundled Microsoft runtime DLLs, closed the app normally and uninstalled it. The unrelated file survived removal. |
| Accessibility | MSAA opened and cancelled the enrollment form and found the two edit controls. It did not expose the ticket field's protected-state flag. The installed check entered no credentials. |

The fresh and upgrade receipt SHA-256 values are `402ed7984ae960f9a9495efba13bf4192bfdbd5c64fb2ee09854dad487b83106` and `3cd510c03d4136c572e310083489d70aa237c5fd1fae7c4bf1f58e82a6b776fa`. Trusted-HTTPS sign-in and authenticated peer revocation through the installed app still need an end-to-end test. The [native authentication guide](../../docs/NATIVE_AUTH.md) records the separate Flutter and signed HTTP verification.

## 0.1.1 Windows verification on November 18, 2026

The tested unsigned MSI is 12,980,224 bytes with SHA-256 `a67d74a56799a875f79e80e9a7259934b2b12fec10187d88bf59fed12af22650`. Its application payload came from revision `defb457a0ee09be19f2293efd3a1c9b39f1e038f`. The verified release ZIP has SHA-256 `16f1c038a161e7ba7d9149be617e532f0464f5b68e11636b05dfc661d37b48c9`.

| Windows x64 check | Observed result |
|---|---|
| Fresh per-user install | Both collision checks preserved the existing test content. Installation registered 0.1.1, matched all 17 file hashes and launched a responsive Start menu window with the three app-local runtime DLLs. |
| Upgrade from 0.1.0 | Installed the verified prior MSI, added an unregistered test file, and upgraded using the 0.1.1 MSI. Windows unregistered 0.1.0 and registered 0.1.1. The test file survived. |
| Installed enrollment form | Microsoft Active Accessibility opened **Use enrollment invitation**, identified the enrollment ID and ticket as distinct editable fields, and invoked **Cancel enrollment**. Both inputs disappeared. The ticket edit lacked the MSAA protected-state flag. The managed UI Automation provider did not expose the invitation button. The test entered and read no ticket values, so ticket-value visibility through accessibility remains unverified. |
| Cleanup | On fresh install and upgrade, the app closed with exit 0. Uninstall exited 0, Windows removed the product registration and the unregistered file survived. |

Local evidence is in `outputs/polyloquy-windows-installer-011`. The build produced 17 ICE91 messages and one ICE60 for the private icon font.

| Receipt | SHA-256 |
|---|---|
| `build1/installer-manifest.json` | `32ebb807b02f2c0559106496b0f41e8ee653b4fbf0703f6cf808d0db48b22f6a` |
| `fresh2/result.json` | `00abc03266767c39e57bb08168e064d46119109c1e1db9be2f551f589be80002` |
| `upgrade1/result.json` | `d242f34971aa37b3158c2dc420367dabf89096a32d269e27a9644aa81b4119b6` |

An independent reviewer read the Windows Installer database and extracted its embedded cabinet. The 14 app files matched the verified ZIP, and the other three files matched the Microsoft runtime pins, in length and SHA-256. The MSI identified product version 0.1.1 and scheduled prior-product removal inside the installation transaction. The resulting receipt is `docs/local/native-claim-validation/msi-independent-v1/result.json`, SHA-256 `f9fdcea055bf2673860b2278aa09a87de91784acb135c7fef0e9a88daf011fea`.

The earlier `fresh1` installed successfully and retained the initial MSAA helper compilation failure. A Windows PowerShell 5.1 invocation then stopped at its existing script execution policy before installation. The upgrade and final fresh run used PowerShell 7. Installed browser authentication, rollback after an interrupted upgrade, publisher signing and additional platforms remain open.

## 0.1.0 Windows verification on November 18, 2026

The tested unsigned MSI is 12,967,936 bytes. Its SHA-256 is `8ddf81cce131e7da76205e93f9b236f1c07452e7877bde12b6c136874f2ff2c2`. On this Windows x64 host, the complete validation run recorded 17 ICE91 messages and one ICE60 for the private icon font.

| Check | Observed result |
| --- | --- |
| Existing target directory, existing Start shortcut | Two separate first installs refused with code 1603 and the collision message. Both pre-existing contents survived. |
| Installation and product registration | Non-elevated install exited 0. Windows Installer reported product state 5, per-user assignment 0 and registered name **Polyloquy Alpha**. |
| Payload and launch | All 14 application files and three Microsoft runtime files matched their hashes. The Start menu shortcut opened a responsive native window. All three runtime DLLs loaded from the installed application directory. |
| Closure and removal | The window closed normally with exit 0. Uninstall returned 0 and Windows Installer reported unknown product state (−1). The test's extra file survived. |

The SHA-256 of the resulting install receipt is `f4c4d6ffed5d483378ca6786ad6b66eb752a06959bb1832fa48b09414ccef8d9`. The payload manifest SHA-256 is `2e2cd56a15b2da7d626b3e4bcc27f9c20f8935b3c96b026433255543315552c8`. Earlier verifier attempts retained successful install/remove evidence and exposed incorrect assumptions about the registry, COM collection and shortcut path formatting. The corrected run above exercised the installed process and cleanup.

The 0.1.0 test account had an existing system Visual C++ runtime. The process inspection established that this executable loaded the three distributed copies.
