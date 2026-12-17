# Offline Linux service rehearsal

This exercise boots a disposable Debian machine, stages two specific releases, and runs the shipped systemd unit with synthetic identities. It creates users and services, switches releases, deliberately kills a test process, reboots and restores a database inside that guest. Never execute the guest scripts on an existing server. Do not reuse the test disk, issuer, keys, grants or network setup for a private agency.

The [cross-OS PostgreSQL rehearsal](IDENTITY.md) checks a synthetic Windows snapshot on Debian with Keycloak stopped. The [live issuer rehearsal](KEYCLOAK.md) starts a separate Keycloak instance on a fresh disk and checks MFA and session retirement after a restore. The [combined service rehearsal](STACK.md) puts the shipped nginx listener and agency unit in front of a real issuer-backed workspace.

## Prepare the inputs

Use the [Linux build and verification instructions](../../packaging/linux/README.md#build-and-verify-the-release) at both revisions. Keep their release files, checksum sidecars and independently recorded SHA-256 values together. The pair exercised here is in the [alpha ledger](../../docs/ALPHA_PROGRESS.md). This rehearsal expects distinct revisions built with Node 24.17.0 and npm 11.13.0, with the same systemd unit and a compatible database schema. It does not automate rollback through incompatible migrations.

The host needs Python 3.12 or later, [QEMU](https://www.qemu.org/download/) with x86 system emulation, its firmware and qemu-img, and enough spare disk for the images and a stopped copy of the guest filesystem. The Windows run used QEMU 11.1.0 with software emulation, one virtual CPU, 448 MiB for staging and 576 MiB for the lifecycle test. The Windows host ran out of commit during a concurrent test run. Run the guest alone with adequate spare memory and disk space. These settings describe synthetic tests. Size a real installation separately.

* Use the [Debian 13 generic amd64 cloud image](https://cloud.debian.org/images/cloud/trixie/) verified against Debian's SHA512SUMS. Keep the base image unchanged. Extract the matching kernel and initramfs from its `/boot` directory read-only and record the root PARTUUID from its GRUB configuration. A later image can change all three.

  The Windows run used `debian-13-generic-amd64.qcow2` (Debian 13.8), SHA-512 `57c43b80ddfa1d097bbc97d4cade1b13e6804bbd292e529354a5abe492e43a4f9b215f38ec6229cd517621caa2970fba7905a3df5b7869de26faa42e5ad77795`, root PARTUUID `c9963848-8044-4f0a-88e5-d04c17cc56db`. Kernel `vmlinuz-6.12.121+deb13-amd64` had SHA-256 `1d041a799fbe403db42d6f7f5b446bf8f8ae61266b7884690fab0d84dcb144b0`. The matching initramfs had SHA-256 `81567e40540239776d7edb7ba4236d3991a05bcbddd2b0861ba8dccf3570b9df`.
* Download the [Linux x64 Node archive](https://nodejs.org/dist/v24.17.0/) and the [pycdlib 1.23.0 universal wheel](https://pypi.org/project/pycdlib/1.23.0/). The media builder checks the pinned SHA-256 values before using either file.
* Populate an npm cache by running `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in disposable extractions of both verified packages. Supply the cache directory containing `_cacache`. The media builder selects only the exact SHA-512-verified production tarballs from the two lockfiles. No npm configuration or host dependency tree goes into the guest.

Each new staging directory receives a fresh cache from the current medium. This matters when the base disk already contains an earlier release. A shared cache left by that release can lack newer production packages. The staging account extracts only the locked tarballs bundled by `make-seed.py` and runs npm offline with installation scripts disabled. Existing releases stay in place. A pre-existing cache or `node_modules` inside the new staging directory stops the install.

To exercise the dependency step without a VM, use the same Node and npm versions as the rehearsal and Bash, or Git Bash on Windows. The test generates two versions of a synthetic package and never needs a network or an agency. It checks a stale cache, a successful upgrade, rollback dependencies and refusal to overwrite an installed tree.

```sh
python -I -S -B scripts/linux-rehearsal/test_rehearsal.py
python -I -S -B scripts/linux-rehearsal/test_stage_dependencies.py
```

## Make the test media

From the repository root, set the variables below to absolute input paths and independently retained digests. Use new output paths. Run these commands in PowerShell with the verified binaries on PATH.

```powershell
$inputs = @('--old', $oldArchive, $oldHash, '--new', $newArchive, $newHash,
            '--node', $nodeTarXz, '--wheel', $pycdlibWheel, '--cache', $npmCache)
python -I -S -B scripts/linux-rehearsal/make-seed.py @inputs --stage-only --output stage.iso
python -I -S -B scripts/linux-rehearsal/make-seed.py @inputs --restart-only --output restarts.iso
python -I -S -B scripts/linux-rehearsal/make-seed.py @inputs --output exercise.iso
```

The read-only [NoCloud](https://docs.cloud-init.io/en/latest/reference/datasources/nocloud.html) media holds an explicit file list. The per-boot script checks a disposable-machine serial and requires loopback to be the only interface before it runs. There is no public listener, host directory mount, port forwarding or remote control channel. Treat each generated disk as private. The service disk contains synthetic test keys.

## Stage the packages and run the lifecycle test

Set `$image`, `$kernel`, `$initrd`, `$partuuid` and `$firmware` for the verified image and emulator. Keep the disk chain in one directory. Use paths without commas. The test machine has no network card or interactive login console, so the guest command line omits the network-online wait, SSH service and serial login prompt. The Polyloquy unit and its security settings remain unchanged.

```powershell
function Invoke-PolyloquyGuest([string]$disk, [string]$media, [string]$log, [int]$ram, [string[]]$fwInputs = @(),
                              [switch]$WindowsHypervisor) {
    if (Test-Path -LiteralPath $log) { throw 'Use a new serial log' }
    $cmdline = "root=PARTUUID=$partuuid ro console=ttyS0,115200 earlyprintk=ttyS0,115200 panic=15 " +
      "systemd.mask=systemd-networkd-wait-online.service systemd.mask=serial-getty@ttyS0.service " +
      "systemd.getty_auto=no systemd.mask=ssh.service systemd.mask=ssh.socket"
    $acceleration = @('-accel','tcg,thread=single,tb-size=64','-cpu','qemu64,+ssse3,+sse4.1,+sse4.2,+popcnt,+cx16')
    if ($WindowsHypervisor) { $acceleration = @('-accel','whpx') }
    qemu-system-x86_64 -L $firmware -machine pc @acceleration -kernel $kernel -initrd $initrd `
      -append $cmdline -m $ram -smp 1 -display none -vga none -nic none -monitor none `
      -parallel none -serial "file:$log" -smbios 'type=1,serial=PQ-DISPOSABLE-1215' `
      -drive "if=virtio,format=qcow2,file=$disk" `
      -drive "if=virtio,format=raw,readonly=on,file=$media" -device virtio-rng-pci @fwInputs
    if ($LASTEXITCODE -or !(Select-String -LiteralPath $log -SimpleMatch 'PQ-END 0' -Quiet) -or
        !(Select-String -LiteralPath $log -SimpleMatch 'reboot: Power down' -Quiet) -or
        (Select-String -LiteralPath $log -Pattern 'PQ-.*FAILED|Input/output error|I/O error, dev vd|EXT4-fs error|aborted journal' -Quiet)) {
        throw 'Inspect the guest serial log'
    }
}
if ((Test-Path staged.qcow2) -or (Test-Path restarts.qcow2) -or (Test-Path exercise.qcow2)) { throw 'Use fresh disks' }
qemu-img create -f qcow2 -b $image -F qcow2 staged.qcow2 4G
if ($LASTEXITCODE) { throw 'Cannot create staging disk' }
Invoke-PolyloquyGuest staged.qcow2 stage.iso stage.log 448
qemu-img create -f qcow2 -b staged.qcow2 -F qcow2 restarts.qcow2 4G
if ($LASTEXITCODE) { throw 'Cannot create restart test disk' }
Invoke-PolyloquyGuest restarts.qcow2 restarts.iso restarts.log 576
qemu-img create -f qcow2 -b staged.qcow2 -F qcow2 exercise.qcow2 4G
if ($LASTEXITCODE) { throw 'Cannot create exercise disk' }
Invoke-PolyloquyGuest exercise.qcow2 exercise.iso exercise.log 576
```

Inspect both logs. The staging guest must report both revisions, `PQ-PACKAGES-READY`, `PQ-INTERRUPTION-CHECKED`, `PQ-END 0` and a power down. It uses an unprivileged staging account for verification and the offline npm installation. Release trees become root-owned before selection. The [interrupted-work test](../verify-restore-interruption.mjs) uses disposable data and the candidate runtime. Its two restores must preserve partial output without repeating a mock call or executing a pending write.

The service guest uses a separate writable disk, a test-only HTTPS issuer and process-scoped issuer trust. Its normal systemd reboot must occur within that same emulator run. The exercise must end with `PQ-LIFECYCLE-PASS`, `PQ-END 0` and a power down. Keep failed logs and disks separate. Starting a new exercise from a cleanly powered-off staging disk avoids inheriting partially applied state. Never substitute an image with a prior service installation for the staging disk.

The restart and service disks independently inherit the stopped staging disk. The restart checks run [cancellation](../verify-cancel-restart.mjs) and [inbox restart](../verify-inbox-restart.mjs) with separate temporary databases as the service user. Both must print `PQ-CHECKED` with the corresponding filename before power down. The inbox test starts a temporary local-mode server on loopback for deterministic crash injection. The supervised service check uses OIDC. Keep the three logs distinct.

The restart guest uses `--emulated` for the two Node checks. This allows up to 75 seconds for the cancellation fixture process to reach its deliberate exit and for each inbox server process to print readiness. Both normally use 15 seconds. The readiness measurement is written to stderr. The 5-second API and 12-second task checks and all server-side deadlines are unchanged. Use the default commands in the [package runbook](../../packaging/linux/README.md) for a native host. The emulated result cannot establish native startup latency.

## Verify from outside the guest

Wait for the emulator to exit. Use a read-only filesystem reader on the stopped disk chain. Extract only the two `forum.sqlite` databases under `/var/lib/polyloquy.previous` and `/var/lib/polyloquy` and the encrypted `/var/lib/pqbackup/online/agency.cms`. Include `forum.sqlite*` in the extraction so a sidecar cannot be missed. Do not open or mount the writable guest filesystem on the host.

Keep every sidecar. The audit refuses locks, rollback journals and any nonempty WAL. A read-only inspection of a stopped WAL database can create an empty WAL and a shared-memory index. The audit compares a normal SQLite reader on a private copy, including all sidecars, with an immutable reader on the extracted database. Both must pass integrity and foreign-key checks and produce identical logical dumps. Never discard a WAL to force a pass.

The December run used 7-Zip and a compressed copy of the ext4 partition. The start offset (262144 sectors of 512 bytes) and filesystem length (1015803 blocks of 4096 bytes) below apply to the pinned image **after** guest partition growth to a 4 GiB disk. Verify these against the stopped disk's partition table and filesystem size before using this example. Use a fresh subdirectory, with enough space for the compressed partition and file copies. Only extract files from your own test machine.

```powershell
if (Test-Path readback) { throw 'Use a new readback directory' }
New-Item -ItemType Directory -Path readback -ErrorAction Stop
$source = 'driver=raw,offset=134217728,size=4160729088,file.driver=qcow2,' +
          'file.file.driver=file,file.file.filename=exercise.qcow2'
qemu-img convert -O qcow2 -c --image-opts $source readback/root.qcow2
if ($LASTEXITCODE) { throw 'Partition copy failed' }
7z x -oreadback readback/root.qcow2 'var/lib/polyloquy*/forum.sqlite*' 'var/lib/pqbackup/online/agency.cms'
if ($LASTEXITCODE) { throw 'Extraction failed' }
$previousDb = 'readback/var/lib/polyloquy.previous/forum.sqlite'
$restoredDb = 'readback/var/lib/polyloquy/forum.sqlite'
$agencyCms = 'readback/var/lib/pqbackup/online/agency.cms'
```

```powershell
python -I -S -B scripts/linux-rehearsal/audit.py exercise.log $previousDb $restoredDb $agencyCms `
    --old-sha256 $oldHash --new-sha256 $newHash
```

A serial marker alone cannot pass this check. Both boots compare every packaged file in each selected release with its read-only archive. The audit checks the two archive digests against the independent inputs, then compares the service transitions and boot IDs, task and result IDs, database contents, grant states, restore epoch and archive digest. The input files must come from the same trusted run. This fixture tests the agency service and synthetic installation grants. Real Keycloak and PostgreSQL recovery, system-browser MFA, trusted remote HTTPS and installed cross-device clients require their own exercises.
