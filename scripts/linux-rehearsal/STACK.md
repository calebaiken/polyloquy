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

Disk enumeration can change when an extra device is attached. The boot hook requires one read-only `CIDATA` ISO. The guest requires an empty state directory and exactly one writable `PQ-EMPTY-STACK` disk. It checks the size, device type, mounts, holders and all 64 MiB for zero bytes before initializing that disk. The packaged systemd unit uses its usual state path. The packaged nginx server block runs unchanged inside a test-only HTTP configuration. All temporary keys and service credentials remain in guest tmpfs. The synthetic realm, sessions and agency history on the disks remain sensitive. Preserve failed runs separately.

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

This test intentionally keeps the revoked device's Keycloak registration enabled to check the agency's independent refusal while the token remains active. Provider cleanup stays pending. The [recovery exercise](KEYCLOAK.md) separately tests provider logout and retirement. The two installations here are HTTP protocol drivers using temporary guest certificates. Installed browser login, trusted private routing, hardware testing and production secret custody each require separate evidence.
