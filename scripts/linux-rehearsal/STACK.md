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
