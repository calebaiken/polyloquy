# Combined agency, proxy and issuer rehearsal

Use an offline, disposable test machine. This exercise provisions synthetic secrets and initializes a **new blank test disk**. Never point it at a host device, user data, a previous test, an existing agency or an existing identity database. All four listeners bind guest IPv4 loopback. The guest has no network adapter, host shares or forwarded ports.

## Check the client separately on Windows

From the compiled checkout, use the same verified absolute nginx path as the [Windows loopback exercise](../../packaging/linux/README.md). The shared client exercises the proxy, server restart, explicit activation, retry, stream replay and revocation. The stop and restart in this check use a disposable child process. A synthetic issuer supplies two signed grants. The command checks the resulting SQLite rows and shuts down the issuer to require HTTP 401. It does not exercise Keycloak, MFA, the systemd unit or an installed client.

```powershell
node --max-old-space-size=72 --test scripts/linux-rehearsal/agency-launch.test.mjs
if ($LASTEXITCODE) { throw 'Launch failure handling failed' }
node --max-old-space-size=96 scripts/linux-rehearsal/check-stack-api.mjs $nginx
if ($LASTEXITCODE) { throw 'Windows client checks failed' }
```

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

Wait for clean guest shutdown and emulator exit. Use the verified 7-Zip executable, full Git revision and SHA-256 of the candidate release. Each Keycloak start uses its own systemd unit and readiness log, including when reopening the original database after the outage. The verifier checks the shutdown, volume digest, staged Keycloak runtime, service PIDs, proxy port, two distinct form logins, retry sequence and the observed provider outage. It extracts only the agency database and sidecars from the stopped test volume into a temporary directory. Two SQLite readers check the result. The event log must agree with the device roles, replay interval, all eight successful command results and the local revocation. Expect one unauthenticated probe and four separate session denials after revocation, each with its own request ID.

```powershell
python -I -S -B "$tools/audit-stack.py" kcstage.log stack.log agency.raw $sevenZip `
    --revision $candidateRevision --package-sha256 $newHash
if ($LASTEXITCODE) { throw 'Combined service audit failed' }
```

This test intentionally keeps the revoked device's Keycloak registration enabled to check the agency's independent refusal while the token remains active. Provider cleanup stays pending. The [recovery exercise](KEYCLOAK.md) separately tests provider logout and retirement. The two installations here are HTTP protocol drivers using temporary guest certificates. Installed browser login, trusted private routing, hardware testing and production secret custody each require separate evidence.
