# Combined agency, proxy and issuer rehearsal

Use an offline, disposable test machine. This exercise provisions synthetic secrets and initializes a **new blank test disk**. Never point it at a host device, user data, a previous test, an existing agency or an existing identity database. All four listeners bind guest IPv4 loopback. The guest has no network adapter, host shares or forwarded ports.

## Check the client separately on Windows

From the compiled checkout, use the same verified absolute nginx path as the [Windows loopback exercise](../../packaging/linux/README.md). Two signed grants from the synthetic issuer exercise the proxy, task activation, both restarts, retries, replay, revocation and refusal during issuer outage. This is a process test. It uses a disposable working directory and runs the unmodified compiled server. Include `--audit` for a second SQLite reader and six negative controls. This requires Python with SQLite support.

```powershell
node --max-old-space-size=72 --test scripts/linux-rehearsal/agency-launch.test.mjs
if ($LASTEXITCODE) { throw 'Launch failure handling failed' }
node --max-old-space-size=96 scripts/linux-rehearsal/check-stack-api.mjs $nginx --audit
if ($LASTEXITCODE) { throw 'Windows client checks failed' }
```

### Windows with Keycloak and PostgreSQL

Use the [stopped private identity fixture](../../docs/POSTGRES_IDENTITY_LAB.md#coordinated-postgresql-and-agency-recovery-rehearsal) with its detached hashes, directory access checks and the pinned Windows nginx executable. Build the server and use a dedicated PowerShell process. Keep ports 15432, 18181 and 18282 free. Clear inherited Node options and TLS overrides. This mode needs Python and the same vendor binaries as the recovery exercise. It does not launch the Flutter client.

```powershell
$os = Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory,FreePhysicalMemory
if ($os.FreeVirtualMemory -lt 1572864 -or $os.FreePhysicalMemory -lt 1048576 -or
    (Get-Item -LiteralPath $lab).PSDrive.Free -lt 420MB) { throw 'Insufficient headroom' }
$env:POLYLOQUY_TEST_NGINX = $nginx
node --max-old-space-size=128 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-stack (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check the protected report and confirm cleanup before retrying' }
```

Expect five successful checks, two issuer starts, two intentional stops, a zero realm count after cleanup and a stopped PostgreSQL cluster. The credential files and detailed report must stay local. The two logins use automated Keycloak forms. The server must accept the remaining grant after the issuer returns and refuse the revoked grant even after a refresh.

### Interruption and evidence

Both Windows modes and the guest run the same two tasks through nginx. The first finishes normally. A restart and repeated commands must return its original result. The second request uses the built-in streaming mock with a two-second latency and nonzero simulated prices in the disposable database. A separate reader waits for committed, nonempty partial output. The controller then stops only the test agency abruptly. Missing the streaming window fails the test. The Debian run requires one automatic systemd restart with a new PID. Windows replaces the owned child directly.

Retrying the second send and activation must leave the partial reply interrupted with one attempt, one usage estimate equal to the original reservation, no outstanding reservation and no result communication. Both clients compare the saved work again after the mock delay. The replay length can vary with streaming writes. The audit compares exact IDs and stream contents for that run. Windows checks a consistent SQLite snapshot and rejects changes to invocation count, accounting, partial text, task state, replay history and the recorded usage event on six separate copies.

## Prepare a fresh run

Use the [offline service procedure](README.md#make-the-test-media) for the pinned Debian image, verified QEMU tools, release archive hashes and `Invoke-PolyloquyGuest` function. Follow [Keycloak staging](KEYCLOAK.md#build-with-no-credentials) through the clean shutdown of `kcstage.qcow2`. Keep this disk and all of its parents immutable. The boot script stages missing releases on the fresh overlay from the verified medium before starting the exercise. A previously installed release is reused only after the guest verifies its payload. Run one guest at a time.

The extra [nginx input](nginx-packages.json) comes from the signed Debian 13.8 amd64 index. The lab extracts the executable with `dpkg-deb` and runs it under a dedicated unprivileged account. No vendor service or default network listener starts. Use the new directory in `$packages` for the pinned binary package. Verify a changed version against signed metadata before changing a pin.

```powershell
$ErrorActionPreference = 'Stop'
$tools = Join-Path $repo 'scripts/linux-rehearsal'
$pin = (Get-Content -LiteralPath "$tools/nginx-packages.json" -Raw | ConvertFrom-Json).nginx
$deb = Join-Path $packages 'nginx.deb'
if (!(Test-Path -LiteralPath $deb)) { Invoke-WebRequest -Uri $pin.url -OutFile $deb }
if ((Get-FileHash -LiteralPath $deb).Hash -ne $pin.sha256) { throw 'nginx digest mismatch' }
python -I -S -B "$tools/make-seed.py" @inputs --kc-stack $packages --output stack.iso
if ($LASTEXITCODE) { throw 'Media creation failed' }
```

Allow space for the growing overlay and a 64 MiB agency disk. This exercise reads the stopped volume directly, avoiding a second copy of the guest root partition. Check host headroom before starting. The Windows lab budgets at least 2,200 MiB of free disk, guest RAM plus 860 MiB of available commit and guest RAM plus 280 MiB of available physical memory. Keep the larger allowance for rehearsals that copy an entire root partition.

```powershell
$ram = 768
$mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
if (($mem.CommitLimit - $mem.CommittedBytes) -lt (($ram + 860) * 1MB) -or
    $mem.AvailableMBytes -lt ($ram + 280) -or (Get-PSDrive -Name (Get-Location).Drive.Name).Free -lt 2200MB) {
    throw 'Insufficient headroom'
}
if ((Test-Path stack.qcow2) -or (Test-Path agency.raw) -or (Test-Path stack.log)) { throw 'Use fresh disks and log' }
qemu-img create -f qcow2 -b kcstage.qcow2 -F qcow2 stack.qcow2 4G
if ($LASTEXITCODE) { throw 'Overlay creation failed' }
$blank = [IO.File]::Open((Join-Path $PWD 'agency.raw'), 'CreateNew', 'Write', 'None')
try { $blank.SetLength(64MB) } finally { $blank.Dispose() }
$volume = @('-drive','if=none,id=pqstate,format=raw,file=agency.raw',
            '-device','virtio-blk-pci,drive=pqstate,serial=PQ-EMPTY-STACK')
Invoke-PolyloquyGuest stack.qcow2 stack.iso stack.log $ram -fwInputs $volume -WindowsHypervisor
```

Disk enumeration can change when an extra device is attached. The boot hook requires one read-only `CIDATA` ISO. The guest requires an empty state directory and exactly one writable `PQ-EMPTY-STACK` disk. It checks the size, device type, mounts, holders and all 64 MiB for zero bytes before initializing that disk. The packaged systemd unit uses its usual state path. The packaged nginx server block runs unchanged inside a test-only HTTP configuration. The default single-boot exercise keeps the temporary keys and service credentials in guest tmpfs. The synthetic realm, sessions and agency history on the disks remain sensitive. Preserve failed runs separately.

## Measure service resources and disconnected work

Use one virtual CPU, the staged Debian 13 guest with cgroup v2, no swap and the fresh media, overlay and volume checks above. Keep all network interfaces except loopback absent. Set `$ram` before checking headroom and pass the same value at launch. For a comparison, run the same read-only medium once at 832 MiB and once at 1024 MiB. Give every boot a **new** overlay, evidence disk and serial log. This profile is single boot only. On the Windows test host both sizes used `clearcpuid=hypervisor` as described below.

Choose one of the following two exercises. Include `--measure-resources` in **both** the media command and its corresponding host audit. The host accepts only the selected profile.

- For a disconnected task, add the option to the regular `--kc-stack` command and to [audit-stack.py](#check-from-windows) with `--retry-node`. Keep the blank disk serial `PQ-EMPTY-STACK`.
- For [recovery with credential rotation](KEYCLOAK.md#rotate-the-test-service-credential), keep `--rotate-service-secret` on both commands and add the measurement option to `make-seed.py` and `audit-work.py`. Use the recovery disk serial `PQ-EMPTY-RECOVERY`.

The measured stack configures the same two-second mock and simulated price before the first activation. Both synthetic clients then wait without polling. The controller stops nginx and checks that no HTTPS listener or established agency or proxy connections remain. A separate read-only SQLite connection under the agency account must observe a running task with no result or charge, then one completed task with one of each. Before reopening HTTPS the controller repeats the connection and lock checks. The host checks the precise event interval, verifies the usage envelope and result, and requires service samples from the original agency while nginx was absent. The second task still exercises an intentional SIGKILL, a single automatic restart and interrupted accounting.

| Guest service | Memory maximum | Task maximum | CPU quota |
| --- | ---: | ---: | ---: |
| PostgreSQL | 128 MiB | 64 | 100% |
| Keycloak, each start | 512 MiB | 128 | 100% |
| Agency | 224 MiB | 64 | 90% |
| nginx | 48 MiB | 16 | 100% |

The limits apply to temporary units and a runtime-only agency override. The memory ceilings exceed the smaller guest’s RAM in aggregate. No memory is reserved. The packaged service stays unchanged. Establish production capacity with representative workloads.

[The sampler](guest-resources.py) collects numeric readings roughly every 250 ms from before database startup until after service shutdown. It records the kernel boot ID, free space available to unprivileged users, memory availability, CPU ticks, pressure totals, cgroup counters and process IDs. The state volume is counted only while mounted, before copying the samples. Keep the stopped disks and logs private. [The host audit](audit-resources.py) checks the sample file against its serial digest, the boot ID, process starts and effective limits. A gap over one second, an observed memory or task limit hit, swap or an OOM kill fails the profile.

CPU time and memory peaks use the last or highest sampled kernel counters for each cgroup lifetime. A final increment between samples can be missed. Busy CPU excludes idle and I/O wait. Pressure reports cumulative microseconds when at least one task was stalled for each resource. Categories can overlap. Whole-guest measurements include the test driver and sampler. The brief outage and deterministic workload do not establish long-running reliability or live-provider performance.

## Repeat queue drains with both clients closed

Use the fresh single-boot procedure above, with one CPU, the temporary service limits and a blank `PQ-EMPTY-STACK` disk. Build the ISO with the following command in place of the regular stack build. Use new filenames or a fresh working directory for each attempt.

```powershell
python -I -S -B "$tools/make-seed.py" @inputs --kc-stack $packages --measure-resources --queue-reconnect --output stack.iso
if ($LASTEXITCODE) { throw 'Queue media creation failed' }
```

The two separate installation registrations use the same synthetic owner. The initial client completes both MFA logins and exits. On each later start, a short-lived [client process](queue-client.mjs) exchanges its own saved refresh token, requires rotation and checks the agency, epoch and device session. Client state stays in a private directory on guest tmpfs. Never use a real grant.

1. Alternate the sender over four rounds. Address eight distinct agents using the priced streaming mock. Deliver a ninth request in the same lineage. Activate only the first eight concurrently. Allow 4.1 seconds before each submission and retry burst for the normal shared admission limit of 32 requests replenished at eight per second.
2. [Stop nginx](guest-queue.sh) after the sender exits. Check that no client process, HTTPS listener or established agency connection remains. A read-only SQLite observer must see four running and four queued tasks. Require eight completions in under 30 seconds and ten more seconds with unchanged event, task, result and usage counts.
3. Restart nginx each round and the agency after the second drain. Reopen both clients concurrently. Compare the ordered room events from the previous cursor in pages of 23, as well as run, message, usage and inbox data. Through the other registration, repeat the send and all eight activations. A version change and the ninth activation must both return HTTP 409.
4. After clean guest shutdown, run the [host audit](audit-queue.py) on the stopped volume. Use the same pins and verified reader as the ordinary stack audit. Preserve the original disks, serial output and report privately.

```powershell
python -I -S -B "$tools/audit-queue.py" kcstage.log stack.log agency.raw $sevenZip `
    --revision $candidateRevision --package-sha256 $newHash
if ($LASTEXITCODE) { throw 'Queue audit failed' }
```

The host reconstructs concurrency from every job transition, pairs command attempts with results and checks each charge and reply against the recorded outage. It independently reconstructs both clients’ replay and snapshot hashes from SQLite. It also requires four measured proxy gaps spanned by the expected agency process. The audit must reject all eleven alterations to in-memory copies.

For a separate Windows process check, use a compiled checkout with the pinned Windows nginx path, Node and Python as above.

```powershell
node --max-old-space-size=96 --v8-pool-size=1 scripts/linux-rehearsal/check-queue.mjs $nginx
if ($LASTEXITCODE) { throw 'Windows queue check failed' }
```

Windows exercises the same requests, restart and SQLite checks with a synthetic issuer and two in-process clients. It leaves the proxy running. Only the Debian exercise tests the absence of both client processes and the HTTPS listener. Neither exercise installs a native client, contacts a model provider or measures production capacity.

## Verify the shared Flutter client on Windows

Use a trusted isolated checkout with the compiled server in `dist`, locked server dependencies, the pinned Windows nginx executable above and the Flutter 3.47.8 Windows SDK. Set `$flutterRoot` to the directory containing Flutter's `bin`. From the repository root, prepare the client package configuration with that SDK. The following commands assume its dependencies are already cached.

```powershell
Push-Location clients/polyloquy
try {
    $env:FLUTTER_ROOT = $flutterRoot
    $dart = Join-Path $flutterRoot 'bin/cache/dart-sdk/bin/dart.exe'
    & $dart pub get --offline --enforce-lockfile
    if ($LASTEXITCODE) { throw 'Client package check failed' }
    & $dart analyze --fatal-infos integration_lab
    if ($LASTEXITCODE) { throw 'Client lab analysis failed' }
} finally { Pop-Location }
node --max-old-space-size=96 --v8-pool-size=1 scripts/linux-rehearsal/check-flutter-queue.mjs $nginx $flutterRoot
if ($LASTEXITCODE) { throw 'Flutter queue check failed' }
```

The [controller](check-flutter-queue.mjs) compiles the [engine entry point](../../clients/polyloquy/integration_lab/windows_queue.dart) and runs two separate `flutter_tester.exe` processes at a time. The two clients use the shipping model, inbox, API and encrypted discussion cache. Each gets its own test directory and random cache key. A synthetic HTTPS issuer signs the grants. Access tokens and keys enter through private pipes. The controller supplies temporary process-local certificate trust. It never pairs an installed client or changes the Windows trust store.

- Each sender addresses eight agents. A test relay between nginx and the local service drops the successful HTTP 201 response after the server commits. Both live clients must observe the same passive delivery without a manual refresh. The sender must preserve its original request key and refuse a retry while suspended.
- Both engines exit before the controller explicitly activates the deliveries. New engines reopen the encrypted files, verify their sessions and select the saved scope. The controller restarts the service after batch two. After batch three it stops the service with both clients open, waits for both offline edits, then checks automatic reconnect.
- Each client reads the complete paged inbox. The normal subscription starts at the fresh snapshot cursor. A separate stream replays the previous interval from a cursor the controller holds in memory. The host compares event IDs and selected snapshot and mailbox contents against SQLite.
- Confirm zero automatic writes before allowing the sender to retry. Compare the original payload and the restored payload. Two rounds leave a newer inbox draft that must survive retry. The peer then repeats the original request and activations. Expect 40 idempotent retries in all, 32 executions, 32 simulated charges and eight refusals.

This checks the Flutter engine and shared data model on Windows. It does not drive the installed UI, test a physical phone, exercise real browser authentication or store keys in the operating system. The temporary agency and test caches are removed by the existing fixture on exit.

## Revoke a connected Windows client

Use the same isolated release, SDK, nginx pin and offline package preparation as above. Run these commands separately under the test account. This exercise uses Windows Credential Manager. Each engine requires an empty, randomly named `Polyloquy.test.` target under an exclusive lock. The controller passes only synthetic grants through private pipes. It never opens the installed app's credential targets.

```powershell
node --max-old-space-size=96 --v8-pool-size=1 scripts/linux-rehearsal/check-live-revocation.mjs $nginx $flutterRoot
if ($LASTEXITCODE) { throw 'Automatic reconnect check failed' }
node --max-old-space-size=96 --v8-pool-size=1 scripts/linux-rehearsal/check-live-revocation.mjs $nginx $flutterRoot --resume
if ($LASTEXITCODE) { throw 'Foreground reconnect check failed' }
```

1. The [controller](check-live-revocation.mjs) starts two [Flutter engines](../../clients/polyloquy/integration_lab/windows_revocation.dart) with different registered devices. Both select the same thread. The relay discards the agency's two successful responses after commit. The peer verifies that its encrypted file contains both unconfirmed request keys and both newer drafts.
2. The peer suspends interactions and closes the mailbox, keeping the agency subscription. The owner uses the native device directory to revoke it. The relay must see the agency abort that stream before the downstream connection closes. The original owner stream must deliver a new discussion event with both grants still unexpired.
3. By default, the peer waits for automatic reconnect. With `--resume`, the client calls its foreground handler as soon as the subscription ends. The relay holds the real agency HTTP 401 until both retry attempts have been refused locally and the owner has made a new change. Neither case injects a 401.
4. The peer checks memory, credentials, cache key and files after the refusal. Both clients exit and separate fresh engines check the same targets for residual authority and offline readings. An emergency cleanup attempt only applies to test targets confirmed vacant before use. It cannot change a failed result into a pass.
5. The [read-only SQLite audit](audit-live-revocation.py) compares the event sequences, transcript and request-key digests. It requires eight authorized commands, one accounted mock invocation, one passive delivery, zero activations, one owner-only event, a denied peer read and two queued retirement records. It also rejects five altered traces. The exact count of shared events can vary with streaming.

Keep the aggregate JSON and exit status. Timings start when the controller tells the owner to revoke. They include scheduling, client work and transport. These observations do not establish a latency guarantee. The synthetic issuer leaves registration cleanup pending. Real MFA, issuer retirement, installed-client lifecycle and physical-device checks are separate.

For a memory-constrained test build, append `--split-kernel` to either synthetic command. This compiles the locked Win32 package first, imports it for the application build and appends it after the application entry point. Both temporary components are rebuilt from source. The Dart old-generation limits are 416 MiB and 500 MiB respectively. They do not bound total system memory. Run on a host with adequate headroom. A standalone compile and separate runs of that kernel passed on Windows. The default single-pass path and the [real Keycloak procedure](../../docs/POSTGRES_IDENTITY_LAB.md#retire-two-connected-windows-registrations) retain their original resource requirements.

## Race two Windows controls

Use the [connected Windows prerequisites](#revoke-a-connected-windows-client), including a server build from the current source, the pinned nginx executable and the locked Flutter packages. From the repository root in PowerShell run

```powershell
node --max-old-space-size=80 --v8-pool-size=1 scripts/linux-rehearsal/check-control-race.mjs $nginx $flutterRoot --split-kernel
```

Two separate Windows Flutter engines use synthetic device grants over loopback HTTPS. The bridge holds a peer's inbox resume and then, in a separate round, a direct cancel. In each round the owner resumes and pauses the same pending run before the bridge forwards the original peer request. Both requests must return 409. The approval must remain pending until a fresh owner cancellation. Setup is spaced to respect the agency rate limit. A 429 fails the test.

After both clients agree and the agency stops, the verifier reads SQLite in read-only mode. Require eight distinct control requests, two conflicts, matching run and task history for three pauses and the final cancellation, one mock invocation, one usage entry, a denied approval and zero artifacts. This exercises the client and server together. It does not test an installed app, a real issuer, iOS or a Linux guest.

## Reopen the same agency after a full reboot

Use the same checks and **new** overlay, agency disk and log from the fresh-run procedure above. Make this choice before building the medium or starting QEMU. This variant runs the first exercise, stops the services cleanly after the earlier process crash, then reboots Debian once and starts the stack again from the per-boot hook. It exercises continuity of the existing databases. Recovery from a backup must instead invalidate the old device grants.

1. Add `--stack-reboot` beside `--kc-stack $packages` in the media command. The option requires the combined service exercise.
2. On this Windows hypervisor, add `clearcpuid=hypervisor` to the **guest** kernel command line in the local copy of `Invoke-PolyloquyGuest`, immediately after `ro`. Keep the other arguments and resource checks. The default kernel configuration stalled at the second kernel startup on this host. Never resume an incomplete run using the stopped disk.
3. After preparing `$volume`, replace the launch line with the following block. Keep `snapshot=on` on the key drive only. Use a private scratch directory, including for QEMU temporary files. Do not log or export scratch contents.

```powershell
$keyPath = Join-Path $PWD 'scratch.raw'
$blank = [IO.File]::Open($keyPath, 'CreateNew', 'Write', 'None')
try { $blank.SetLength(1MB) } finally { $blank.Dispose() }
$zero = '30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58'
if ((Get-FileHash $keyPath).Hash -ne $zero) { throw 'Nonblank scratch volume' }
$volume += @('-drive','if=none,id=pqkey,format=raw,snapshot=on,file=scratch.raw',
             '-device','virtio-blk-pci,drive=pqkey,serial=PQ-REBOOT-KEY')
Invoke-PolyloquyGuest stack.qcow2 stack.iso stack.log $ram -fwInputs $volume -WindowsHypervisor
if ((Get-FileHash $keyPath).Hash -ne $zero) { throw 'Unexpected scratch write' }
```

The isolated driver saves synthetic refresh credentials and the service environment in an AES-256-GCM envelope. The binding includes the candidate revision and the SHA-256 of the unmounted agency volume. The key is generated in the guest and written only to the temporary QEMU snapshot of the extra 1 MiB disk. This keeps the key out of the retained overlay and agency disk. Temporary files, paging and crash dumps can still hold sensitive data. This mechanism is for disposable tests only.

The second boot must have a new kernel boot ID. It verifies the envelope before mounting the original volume and creates fresh loopback certificates. It skips account creation, device enrollment and disk formatting. Both clients must successfully rotate their original sessions. The active client must see the same session, scheduler, tasks, native state and replay events. A fresh issuer grant for the locally revoked installation must receive HTTP 401.

After QEMU exits, add `--reboot` to the host audit below. Include `--retry-node` with the absolute Node executable to repeat requests on copies. A valid run now requires a fifth post-revocation refusal, identical history digests and the first stopped volume hash at remount. Process IDs may repeat across boots. Any missing marker, a stalled guest or a failed audit leaves the test open.

## Check from Windows

Wait for clean guest shutdown and emulator exit. Use the verified 7-Zip executable, full Git revision and SHA-256 of the candidate release. Run the host audit from an isolated checkout with the candidate server compiled under `dist` and its locked dependencies installed. Compare the compiled files to the verified package before accepting the retry result. The static disk check can also run without Node. Omitting `--retry-node` leaves `coldRetries` null.

Two SQLite readers must agree on the original and interrupted tasks. The event log must match the device roles, the replay interval, all 13 successful commands, crash accounting and revocation. Expect one anonymous probe and four separate session refusals after revocation, each with its own request ID. Windows nginx adds a readiness probe. The synthetic issuer omits rotation and reconnection.

```powershell
python -I -S -B "$tools/audit-stack.py" kcstage.log stack.log agency.raw $sevenZip `
    --revision $candidateRevision --package-sha256 $newHash --retry-node (Get-Command node.exe).Source
if ($LASTEXITCODE) { throw 'Combined service audit failed' }
```

### Repeat requests after shutdown

The compiled [retry check](check-stack-retries.mjs) runs on a disposable copy in a new Node process. It reloads both tasks and repeats the original send, delivery activation and run creation for each. The six exact retries must return the saved objects. Changing the body, agent version or run prompt under an existing key must produce six conflicts. The scheduler runs with a provider adapter that always fails. Both provider attempts and SQLite changes during these checks must remain zero.

A second check changes the stored send, activation and run fingerprints on three separate copies. Each must now reject the unchanged request with a conflict. The input hashes must stay unchanged. The Windows `--audit` and Keycloak stack checks run the same test on a backup. These checks exercise server behavior on an offline copy. The earlier two-client HTTPS exercise covers authentication and transport.

This test keeps the revoked device's Keycloak registration enabled to check the agency's independent refusal while the token remains active. Provider cleanup stays pending. For the separate [supervised recovery exercise](KEYCLOAK.md#recover-through-the-supervised-https-service), use fresh disks. That exercise verifies a new epoch, two queued retirements and a replacement session through nginx and systemd. Both procedures use HTTP protocol drivers and temporary guest certificates. Installed browser login, trusted private routing, hardware testing and production secret custody each require separate evidence.
