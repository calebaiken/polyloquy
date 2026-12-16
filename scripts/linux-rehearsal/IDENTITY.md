# Offline PostgreSQL recovery across operating systems

Use only the disposable [Windows two-database rehearsal](../../docs/POSTGRES_IDENTITY_LAB.md) with Keycloak 26.8.2, its synthetic MFA owner and a known, tested recovery point. Use a separate local directory for all evidence. Never place a user backup, production key, real access token or database credentials on the test media. The recovered virtual disk contains synthetic realm keys and session state. Keep every overlay private and offline.

This test has two independent steps. First restore the Windows encrypted agency, approved file and Keycloak database into an empty PostgreSQL 18 database on Debian. Then capture that stopped state on Linux and restore the new archive to a second empty database. The application generates a new epoch each time. The test checks that the old installation stays revoked. PostgreSQL must be running for capture and restore. Keycloak and Polyloquy remain stopped.

**Do not start an issuer against either recovered database.** This test deliberately preserves the provider tables, including old sessions. Real recovery requires isolated provider startup, session retirement, client retirement and verified re-enrollment before admitting traffic. Follow the [identity recovery procedure](../../docs/ENCRYPTED_AGENCY_BACKUP.md#recover-the-agency-and-its-identity-database-together).

## Prepare the operator inputs

From the repository root, set `$lab` and `$report` to the absolute paths of the stopped synthetic runtime and its successful recovery report. Set `$runtimeHash`, `$reportHash` and `$archiveHash` to their independently saved SHA-256 pins for the runtime manifest, report and original CMS archive. Keep the synthetic test certificate and key with their original lab. Use a new, private output path outside Git for `$receipt`. The receipt includes synthetic identities and file digests. Do not print or publish its contents.

```powershell
$pins = @('--runtime-sha256', $runtimeHash, '--report-sha256', $reportHash, '--archive-sha256', $archiveHash)
python -I -S -B scripts/linux-rehearsal/identity.py prepare $lab $report $receipt @pins
if ($LASTEXITCODE) { throw 'Unverified source' }
$work = Join-Path $lab (Get-Content -Raw -LiteralPath $report | ConvertFrom-Json).recoveryCluster.folder
```

The host uses the [Windows inspector](../inspect-identity-recovery.py) to verify the original archive, source and restored databases, mock file, PostgreSQL tool, local owner and grant state. Neither the decrypted dump nor its rows are written to the host filesystem by this check.

## Stage PostgreSQL on a separate disk

Use the image, Node and npm versions, previous and candidate archives, `$inputs`, `Invoke-PolyloquyGuest` and powered-off pre-service staging disk from the [service rehearsal](README.md). Run one guest at a time. Provide a fresh, empty directory in `$debs`. The [package lock](pg18-packages.json) selects seven amd64 binaries for the pinned Debian 13 guest. For this run, both package lists were verified against signed InRelease indexes. PostgreSQL used the [official repository key](https://www.postgresql.org/download/linux/debian/) with fingerprint `B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8`. Debian used the archive keyring from the verified guest image. The SHA-256 digests of the compressed package indexes were `1719e55096f645a0c7eaa9779fafe4fc168268e6c530e809f48250991147c5dc` (PGDG trixie-pgdg Packages.gz) and `be3d7d96a040eda0505c1808cccc67f183bbc05dff0842c50f88e6c396557412` (Debian trixie Packages.xz). Keep a verified local cache. A mirror can drop older versions. Refresh pins only against authenticated metadata.

```powershell
$packages = Get-Content -Raw scripts/linux-rehearsal/pg18-packages.json | ConvertFrom-Json -AsHashtable
foreach ($name in $packages.Keys) {
    $item = $packages[$name]
    $file = Join-Path $debs "$name.deb"
    if (!(Test-Path -LiteralPath $file)) {
        Invoke-WebRequest -Uri $item.url -OutFile $file -ErrorAction Stop
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $item.sha256) { throw "Package changed $name" }
}
python -I -S -B scripts/linux-rehearsal/make-seed.py @inputs --pg-stage $debs --output pgstage.iso
if ($LASTEXITCODE) { throw 'Package media failed' }
python -I -S -B scripts/linux-rehearsal/make-seed.py @inputs --identity-only --output transfer.iso
if ($LASTEXITCODE) { throw 'Recovery media failed' }
if ((Test-Path pgstage.qcow2) -or (Test-Path transfer.qcow2)) { throw 'Use fresh overlays' }
qemu-img create -f qcow2 -b staged.qcow2 -F qcow2 pgstage.qcow2 4G
if ($LASTEXITCODE) { throw 'Staging overlay failed' }
Invoke-PolyloquyGuest pgstage.qcow2 pgstage.iso pgstage.log 512
```

Confirm `PQ-PG-STAGED`, `PQ-END 0` and a clean power down. The disposable guest extracts the verified binaries without executing Debian package hooks. It initializes a local cluster with peer authentication over its private socket and SCRAM on loopback. The script does not configure a production host.

## Exercise the two restores

The runner uses [QEMU firmware configuration](https://www.qemu.org/docs/master/specs/fw_cfg.html) to provide four named inputs at launch. Only synthetic fixtures are suitable. The VM can read these bytes. The test has no network interface outside loopback and no shared host filesystem. The private key and password file are held in guest tmpfs. Do not take memory snapshots or reuse the guest. Avoid commas in paths.

```powershell
$fwInputs = @(
    '-fw_cfg', "name=opt/polyloquy.receipt,file=$receipt",
    '-fw_cfg', "name=opt/polyloquy.archive,file=$work/archive/agency-with-identity.cms",
    '-fw_cfg', "name=opt/polyloquy.cert,file=$work/test.crt",
    '-fw_cfg', "name=opt/polyloquy.key,file=$work/test.key"
)
qemu-img create -f qcow2 -b pgstage.qcow2 -F qcow2 transfer.qcow2 4G
if ($LASTEXITCODE) { throw 'Recovery overlay failed' }
Invoke-PolyloquyGuest transfer.qcow2 transfer.iso transfer.log 448 $fwInputs
```

The database service and backup operator have separate OS accounts. Both test databases belong to an unprivileged role. The test checks occupied-target and connected-capture refusals, compares the contents of every public table, then stops PostgreSQL. Require `PQ-DR-VERIFIED`, `PQ-DR-STOPPED`, `PQ-END 0` and a clean power down.

The first attempt stopped because the unprivileged operator could not read the guest serial. The root launcher now checks the serial and writes a read-only marker in guest tmpfs. The operator verifies its ownership, permissions and content, the isolated network and its own account. Run a new overlay after any failed attempt. Keep the failed disk and serial log separate.

## Verify on Windows

Wait for QEMU to exit. Use the [read-only partition copy procedure](README.md#verify-from-outside-the-guest) on `transfer.qcow2` in a **fresh** output directory, here `pgread`. Retain the entire disk chain. Use the following 7-Zip selection for its ext4 partition. Include sidecars, a possible leftover dump and the postmaster PID file so the verifier can reject unsafe shutdown or plaintext publication.

```powershell
python -I -S -B scripts/linux-rehearsal/test_rehearsal.py -v
if ($LASTEXITCODE) { throw 'Host checks failed' }
7z x -opgread pgread/root.qcow2 'var/lib/pqdr/*/forum.sqlite*' 'var/lib/pqdr/*/workspaces/*/mock-result.txt' `
    'var/lib/pqdr/sealed/agency-with-identity.cms' 'var/lib/pqdr/*/keycloak.dump' 'var/lib/pqlabpg/data/postmaster.pid'
if ($LASTEXITCODE) { throw 'Evidence extraction failed' }
python -I -S -B scripts/linux-rehearsal/audit-identity.py pgstage.log transfer.log $receipt pgread/var/lib `
    --revision $candidateRevision --package-sha256 $newHash --lab $lab --report $report @pins
if ($LASTEXITCODE) { throw 'Cross-OS audit failed' }
```

Use the candidate's full Git hash as `$candidateRevision`. The host opens both encrypted inventories in memory and asks the pinned Windows `pg_restore` for data-only SQL. It compares the COPY blocks by table and column list, preserving duplicate rows and ignoring physical row order. It never executes the export. The host also checks nine application tables, the file path and digest, grant revocation and successive epoch changes in the two extracted databases.
