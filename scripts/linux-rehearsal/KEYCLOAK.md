# Live Keycloak recovery on isolated Debian

This is an opt-in test for the approved E1 design. Use a disposable guest with no network adapter, host shares, real credentials or real data. Keep the entire disk chain private. Never use the cross-OS restore disk or attach its recovery key. The database server, identity service and recovery operator run under separate accounts. The two PostgreSQL databases are new and contain only synthetic accounts. The operator drives HTTP forms over HTTPS. A passing run cannot establish installed-client or system-browser acceptance.

## Build with no credentials

Start from the clean `pgstage.qcow2` disk from [PostgreSQL staging](IDENTITY.md#stage-postgresql-on-a-separate-disk). Require the database staging marker, clean exit, power down and an absent emulator process. Use [the same pinned releases, Node runtime and PowerShell guest function](README.md#make-the-test-media). Keep one guest active at a time. Use a separate working directory for the overlays and media. In the example, `$repo` is the absolute checkout root, `$packages` a new directory and `$inputs` the same absolute release inputs. Use PowerShell 7 and the verified host tools.

The [package list](kc26-packages.json) uses the same signed Debian package index as the PostgreSQL rehearsal. The Keycloak 26.8.2 ZIP matches the pinned Windows input. Keep the verified packages available offline. Updating the list requires independent verification of the new packages. The Debian guest runs the package installation scripts for OpenJDK and its dependencies. It extracts the ZIP as the dedicated provider account. The [Keycloak build](https://www.keycloak.org/server/configuration) selects PostgreSQL before any database or owner credentials are generated.

```powershell
$ErrorActionPreference = 'Stop'
$tools = Join-Path $repo 'scripts/linux-rehearsal'
$pins = Get-Content -LiteralPath "$tools/kc26-packages.json" -Raw | ConvertFrom-Json -AsHashtable
foreach ($item in $pins.Keys) {
    $path = Join-Path $packages $item
    if (!(Test-Path -LiteralPath $path)) {
        Invoke-WebRequest -Uri $pins[$item].url -OutFile $path
    }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $pins[$item].sha256) { throw "Wrong package $item" }
}
foreach ($path in 'kcstage.qcow2','kcstage.iso','kcstage.log','kclive.qcow2','kclive.iso','kclive.log') {
    if (Test-Path -LiteralPath $path) { throw 'Use new output paths' }
}
python -I -S -B "$tools/make-seed.py" @inputs --kc-stage $packages --output kcstage.iso
if ($LASTEXITCODE) { throw 'Staging media failed' }
qemu-img create -f qcow2 -b pgstage.qcow2 -F qcow2 kcstage.qcow2 4G
if ($LASTEXITCODE) { throw 'Fresh build overlay failed' }
Invoke-PolyloquyGuest kcstage.qcow2 kcstage.iso kcstage.log 768
```

Require `PQ-KC-STAGED`, `PQ-END 0`, a clean power down and QEMU exit. A Java version line or a running JVM alone is insufficient.

## Exercise the source and recovered issuer

The successful live run used the already available [Windows Hypervisor Platform](https://www.qemu.org/docs/master/system/whpx.html) with a single virtual CPU and the default security mitigations. The build stage used software emulation. Confirm that WHPX works on this machine before selecting the switch. This procedure does not change Windows features. Keep the host awake, with memory and disk headroom throughout the run.

On a root disk write error or an aborted filesystem journal, retain the failed overlay and reject the entire run. A clean QCOW2 metadata check cannot establish ext4 integrity. Wait for emulator exit and retry from a clean staging disk. Never attach the failed overlay to the live retry.

Generate the second read-only disk with no host credentials. A new NoCloud instance ID gives the live exercise a separate 6,000-second guest watchdog for two JVM starts and recovery under CPU emulation. The lab HTTP driver allows 90 seconds per request, the recovery CLI wrapper allows 420 seconds and the issuer launcher allows 1,700 seconds per startup. The packaged application, its three-second key retrieval and introspection limits, the 300-second access lifetime and the original realm policy are unchanged.

```powershell
python -I -S -B "$tools/make-seed.py" @inputs --kc-live --output kclive.iso
if ($LASTEXITCODE) { throw 'Live media failed' }
qemu-img create -f qcow2 -b kcstage.qcow2 -F qcow2 kclive.qcow2 4G
if ($LASTEXITCODE) { throw 'Fresh test overlay failed' }
Invoke-PolyloquyGuest kclive.qcow2 kclive.iso kclive.log 768 -WindowsHypervisor
```

The issuer listens only on the guest loopback interface. Its temporary certificate is trusted by the test process alone. An independent PostgreSQL account owns the cluster. The database login has no cluster administration privileges. The bootstrap operator is configured only on the first startup. The bootstrap secret, password file, issuer key and decryption key stay in guest tmpfs. The persistent disk contains sensitive synthetic databases, realm keys and session records. The test does not export provider logs, SQL data or credentials through the serial console.

The test provisions an owner, registers a public client, enrolls TOTP and performs an approved mock write. It checks that an online capture fails, then stops the issuer, seals the agency, file and identity database and restores to the second database. The original issuer stays stopped. The recovered issuer loads the restored owner. A copied access token may have expired during emulation. The test records its status, uses the persisted session for a real refresh rotation and requires an active replacement access token with a verified signature, subject, audience, client and MFA claims. The recovered agency must deny the copied installation with 401.

The operator logs out the recovered owner, verifies rejection of the rotated refresh and access tokens and disables the previous client registration. The driver requires a new installation to sign in using the original TOTP factor. It checks the stale epoch, repeated approval and replay of the original submission, including stored usage and the approved file. A separate peer-authenticated SQL read after shutdown checks that no disabled installation has a retained client session. The test keeps both synthetic databases isolated and powers the guest down. It does not automate production cutover or test a public endpoint.

## Restore an interrupted inbox task

Use a fresh overlay of the stopped Keycloak staging image from the procedure above. This variant tests two original MFA installations and a replacement. It stops the original provider, captures an agency interrupted during streaming, restores into the empty second database and starts the recovered issuer in isolation. The compiled agency processes use the request handler directly with real Keycloak validation. The [separate service test](STACK.md) covers nginx and systemd.

Use the verified QEMU executables and [guest function](README.md#make-the-test-media). This host used WHPX with `clearcpuid=hypervisor` in the guest kernel command line after `ro`. Attach only the new blank 64 MiB disk shown here. The guest checks the serial, size, holders, mounts and all bytes before formatting. It writes synthetic test evidence there. The temporary decryption key remains in guest memory. Keep the backing chain, volume and logs private.

```powershell
$ram = 768
$mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
if (($mem.CommitLimit - $mem.CommittedBytes) -lt (($ram + 860) * 1MB) -or
    $mem.AvailableMBytes -lt ($ram + 280) -or (Get-PSDrive -Name (Get-Location).Drive.Name).Free -lt 2250MB) {
    throw 'Insufficient headroom for media and guest'
}
foreach ($path in 'work.iso','work.qcow2','work.raw','work.log') {
    if (Test-Path -LiteralPath $path) { throw 'Choose a new test directory' }
}
python -I -S -B "$tools/make-seed.py" @inputs --kc-live --recovery-work --output work.iso
if ($LASTEXITCODE) { throw 'Media creation failed' }
qemu-img create -f qcow2 -b kcstage.qcow2 -F qcow2 work.qcow2 4G
if ($LASTEXITCODE) { throw 'Overlay creation failed' }
$blank = [IO.File]::Open((Join-Path $PWD 'work.raw'), 'CreateNew', 'Write', 'None')
try { $blank.SetLength(64MB) } finally { $blank.Dispose() }
$volume = @('-drive','if=none,id=pqstate,format=raw,file=work.raw',
            '-device','virtio-blk-pci,drive=pqstate,serial=PQ-EMPTY-RECOVERY')
Invoke-PolyloquyGuest work.qcow2 work.iso work.log $ram -fwInputs $volume -WindowsHypervisor
python -I -S -B "$tools/audit-work.py" kcstage.log work.log work.raw $sevenZip `
    --revision $candidateRevision --package-sha256 $newHash
if ($LASTEXITCODE) { throw 'Combined recovery audit failed' }
```

The six guest checks cover the hardened realm, original grants and crash, encrypted capture, rejected restore attempts and clean restore, rejection and retirement of both old grants, and fresh enrollment. The two databases must have zero external connections during the final SQL read. The original must have two enabled installations. The replacement database must have one enabled installation, two disabled originals and zero client sessions for disabled registrations.

After poweroff, the host matches the boot, receipt, ciphertext and unmounted volume digests. It verifies the original completed operation and the interrupted task, including the final committed text, event order, delivery, one estimated charge, no new invocation and no repeated tool action. It also rejects changes on eight private memory copies. An additional [Windows rehearsal](../../docs/POSTGRES_IDENTITY_LAB.md#interrupted-inbox-and-two-original-installations) can independently decrypt its own archive and verify both provider sessions. Operator key custody, installed clients, external routing and real provider billing remain separate.

## Recover through the supervised HTTPS service

Use the interrupted-inbox procedure above in a **fresh directory** with the same pinned releases and blank disk. Also prepare the [verified nginx package](STACK.md#prepare-a-fresh-run). Set `$nginxPackages` to the directory containing that `nginx.deb`. Set `$ram = 832` before checking headroom. Substitute these two commands at the media and stopped-volume audit steps respectively. Keep the overlay creation, blank disk, resource checks, guest invocation and failure checks in their original order.

```powershell
python -I -S -B "$tools/make-seed.py" @inputs --kc-live --recovery-work `
    --recovery-service $nginxPackages --output work.iso
if ($LASTEXITCODE) { throw 'Recovery service media failed' }

# After the guest has run and powered down
python -I -S -B "$tools/audit-work.py" kcstage.log work.log work.raw $sevenZip `
    --revision $candidateRevision --package-sha256 $newHash --recovery-service
if ($LASTEXITCODE) { throw 'Supervised recovery audit failed' }
```

The original crash and encrypted capture use the same controlled task as above. On recovery, the guest bind-mounts only the restored directory into the packaged unit's state location. nginx and the agency run under separate accounts on guest loopback. Before provider logout, both rotated grants must receive HTTP 401 through nginx. The script then stops the agency, checks the lock and port are clear and hands the two pending jobs to the compiled device cleanup worker under exclusive ownership.

**Disposable fixture only.** In the new test realm, the operator grants the existing retirement principal access to exactly the two generated client resources. Keycloak's resource management permission includes more operations than retirement. The worker verifies bindings, disables and removes those test registrations and checks absence. The operator disables the cleanup principal and invokes the packaged enrollment command for a replacement. No cleanup credential goes into the service environment. This exercise does not activate permanent retirement on a real installation.

The replacement completes MFA and retries the interrupted work over HTTPS. After a further service restart, refresh must rotate, the saved history must match and both old tokens must still fail. The independent host reader checks three agency process IDs, one proxy, two complete cleanup histories and the two stopped databases. It matches hashes of the public and internal device identifiers from PostgreSQL to the SQLite grants. The original must retain two registrations with one session each. The recovered database must have exactly one enabled replacement with one session, no disabled device registrations, one disabled cleanup principal and no orphaned session rows. The audit rejects a receipt from the other recovery mode.

Keep both test volumes and the operator evidence private. The driver automates the login forms and uses mock inference. Persistent operator keys, private-network trust and installed-client behavior require separate checks.

## Rotate the test service credential

Use the [supervised recovery procedure](#recover-through-the-supervised-https-service) with fresh disks, the verified nginx input, and `--rotate-service-secret` on **both** `make-seed.py` and `audit-work.py`. This option requires `--recovery-service`. The ordinary service exercise leaves the introspection secret unchanged. An audit of one mode must reject evidence from the other.

This extra step runs only in the generated test realm. The operator confirms the existing API client, verifies the active replacement installation, generates a new introspection secret and tests the same access token with both credentials. The provider must reject the stale secret. The still-running agency must deny a session read, a state read and a room creation. The host checks the three requests independently in the stopped event history and verifies unchanged rooms.

The guest operator validates a bounded configuration from the lab driver, permits a change to the single secret field, writes a private file on tmpfs and replaces the service environment file atomically. Only the agency restarts. With the **same access token**, the client must regain its previous session and room list. It then refreshes normally and checks all nine history collections and both earlier refusals.

The test keeps a second private copy on tmpfs until shutdown to check for accidental disclosure. It searches the agency and proxy journal for this boot and the entire unmounted 64 MiB test volume for both literal secrets and their HTTP Basic encodings. The journal must contain three agency start messages. The scan excludes the issuer database and host operating system, and covers only those four byte patterns. Do not reuse the temporary realm or driver as production secret storage. A real rotation needs protected operator custody and a deployment-specific recovery procedure.

For a resource comparison, use the [single-boot measurement procedure](STACK.md#measure-service-resources-and-disconnected-work) with the rotating recovery profile. The measurement flag must match between media generation and host verification.

## Read back from the host

Use this full partition procedure only for the single-device test.

After a clean shutdown and QEMU exit, follow [the read-only partition procedure](README.md#verify-from-outside-the-guest) with `kclive.qcow2` and a fresh `kcread` directory. Confirm the offset and ext4 size. Keep sidecars, lock files and the postmaster PID file in the selection so an unsafe snapshot cannot pass.

```powershell
7z x -okcread kcread/root.qcow2 'var/lib/pqlive/*/forum.sqlite*' 'var/lib/pqlive/*/workspaces/*/mock-result.txt' `
    'var/lib/pqlive/archive/agency-with-identity.cms' 'var/lib/pqlive/*/keycloak.dump' `
    'var/lib/pqlive/receipt.json' 'var/lib/pqlabpg/data/postmaster.pid'
if ($LASTEXITCODE) { throw 'Cold extraction failed' }
python -I -S -B "$tools/audit-keycloak.py" kcstage.log kclive.log kcread/var/lib `
    --revision $candidateRevision --package-sha256 $newHash
if ($LASTEXITCODE) { throw 'Live recovery audit failed' }
```

Use the full Git revision of the candidate release. The host checks the sequence on two distinct boots, the receipt and ciphertext digests, enrollment and login form traces, the stopped SQLite databases, the grant transitions and the workspace files. The recovery key expires with this guest, so the host cannot reopen this archive. The [separate database-only exercise](IDENTITY.md) directly compares both encrypted inventories and PostgreSQL row exports. Keep the two evidence scopes separate.
