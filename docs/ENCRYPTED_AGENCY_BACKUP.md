# Encrypted agency backups

To include Keycloak on local PostgreSQL, use [the identity recovery procedure](#recover-the-agency-and-its-identity-database-together). Choose the recovery point before capture. Use [the stopped-server procedure](#coordinate-workspace-files-with-the-database) to include the room files written by approved actions. Use the online procedure below for database-only snapshots. Both use the same key custody and independent receipt checks. Keep an appropriate release and operator guide with each archived recovery point.

The operator can capture a bound agency while its server is running. SQLite's online backup includes committed WAL transactions. The capture command encrypts the snapshot for an operator-selected RSA certificate using OpenSSL CMS with AES-256-GCM and RSA-OAEP with SHA-256. Keep the private decryption key offline. [SQLite online backup](https://www.sqlite.org/backup.html) · [OpenSSL CMS](https://docs.openssl.org/3.5/man1/openssl-cms/)

On earlier releases, a command invoked through a directory symlink could return success without running. Resolve the release first with `release=$(readlink -e -- /opt/polyloquy/current)` and use its absolute path for backup, setup export and HTTPS checks. Reject empty output. Before relying on a capture, verify the archive exists and independently compare its SHA-256 with the JSON receipt. For a restore, confirm the staged database and check both the original and replacement epochs before cutover.

## Capture

Build the server with `npm run build`. Install OpenSSL 3 with CMS support. On Windows the command can use the OpenSSL executable supplied with Git for Windows. To select a specific installation, set `POLYLOQUY_OPENSSL` to its absolute executable path.

Choose a trusted public recipient certificate with an RSA key of at least 2048 bits. Verify its SHA-256 fingerprint through your offline key-custody record. Use operator-controlled local directories outside any web-served or agent-readable workspace. Place scratch space on a private encrypted volume because it temporarily holds the plaintext database. Capture removes the temporary snapshot before publishing the encrypted archive. A cleanup error names the affected staging directory. Keep it private while investigating a locked file. After a power loss, check that volume for a leftover `.polyloquy-backup-*` directory before returning it to service.

```text
node dist/server/agency-backup.js capture DATA_DIR SCRATCH_PARENT RECIPIENT_CERT NEW_BACKUP_DIR
```

The command creates a new directory containing `agency.cms`. Capture and restore publish the finished file using a same-directory hard link, so choose a local destination that supports hard links, such as NTFS or ext4. This prevents a competing process's file from being overwritten. The JSON receipt gives the ciphertext SHA-256, agency ID, source epoch and recipient certificate fingerprint. Check the fingerprint and retain the receipt independently in trusted storage. Copy the encrypted archive to offline storage and verify its digest there. Anyone holding the public certificate can encrypt a different archive, so obtain the expected digest and agency binding from your trusted receipt.

## Restore to a new directory

Use a current server build, the offline private key, the public recipient certificate and the trusted capture receipt. Choose a new data directory on a private encrypted volume. OpenSSL may prompt locally for the private key's passphrase.

```text
node dist/server/agency-backup.js restore ARCHIVE EXPECTED_SHA256 RECIPIENT_CERT PRIVATE_KEY AGENCY_ID SOURCE_EPOCH NEW_DATA_DIR
```

The restore command verifies a private copy of the encrypted archive, decrypts it, checks SQLite integrity and validates the expected agency and epoch. It rotates the epoch, revokes the copied device grants and retires unused invitations before publishing `forum.sqlite`. It prints the agency ID and both epochs. Keep the destination service stopped throughout. Reusing an existing destination refuses. If publication succeeded but the staging link could not be removed or the directory could not be flushed, the command exits with a failure status and prints the receipt and specific condition. If the process is interrupted, keep the staging directory private and restore into another fresh directory.

The archive covers the agency SQLite database. Keep separately protected backups of PostgreSQL, Keycloak configuration, enrollment custody, server secrets and workspace files. For a recovery cutover, stop the original runtime, coordinate the provider and filesystem recovery, review pending work and enroll a new installation before activating the restored service. [Guarded epoch recovery](E1_BOUNDARY.md#rotate-the-epoch-on-a-restored-agency-copy)

### Review unfinished work after restore

Every encrypted restore mode and the guarded `reset-epoch` procedure mark queued, running, paused and approval-waiting runs as interrupted. This happens in the same SQLite transaction that revokes copied installations. The scheduler keeps completed history and the original job and tool records. It reconciles agent inbox tasks with their runs at startup. Repeating a submission or activation with its original inputs returns the existing work.

1. Keep the source scheduler stopped. Compare each interrupted run with the source history, provider records and workspace. The original may have finished after capture. A restored snapshot cannot tell you which later calls were billed or which writes happened elsewhere.
2. Check partial replies and estimated usage. A call in progress at capture retains an estimate on recovery. If a tool decision committed but its outcome was absent, the broker closes the request as denied with an uncertain outcome. Inspect the actual destination before requesting another action.
3. Cancel obsolete work. Choose **Resume run** only if another invocation is appropriate. An already recorded result can feed the next model call. An undecided request still requires a separate exact-action review after resuming. Resume alone grants no tool approval.

Routine restarts, owner MFA recovery and device rotation without a restored snapshot keep their existing behavior.

## Coordinate workspace files with the database

Stop the service and all other workspace writers. Confirm the expected `DATA_DIR/forum.sqlite` and `DATA_DIR/workspaces` are present on a trusted local volume. The combined capture takes the same exclusive database ownership lock as the server. Run it as the agency account, with access to the database, its sidecars and lock, and read access to all room files. Keep the recipient certificate, scratch and output outside the agency tree. The private key stays offline. Record a known run, artifact and file digest for the recovery check.

Allow space on encrypted scratch storage for both a plaintext database snapshot and a plaintext container holding that snapshot and all room files. Allow separate space for the ciphertext. During recovery, the protected destination temporarily holds a copy of the ciphertext, the plaintext container and the extracted state together. Include headroom for SQLite overhead and journals.

```text
node dist/server/agency-backup.js capture-with-files DATA_DIR SCRATCH_PARENT RECIPIENT_CERT NEW_BACKUP_DIR
node dist/server/agency-backup.js restore-with-files NEW_BACKUP_DIR/agency-with-files.cms EXPECTED_SHA256 RECIPIENT_CERT PRIVATE_KEY AGENCY_ID SOURCE_EPOCH NEW_DATA_DIR
```

1. Run the first command at capture time. Check the recipient fingerprint and retain the trusted receipt separately. It includes `sha256`, `agencyId`, `epoch`, `recipientFingerprint256`, `workspaceFiles` and `workspaceBytes`. The counts exclude directories and SQLite. Verify the encrypted file against this receipt after copying it to offline storage.
2. Run the second command only at recovery time on a trusted operator host with the destination service stopped. Use the independently retained digest, agency ID and source epoch. Match the command to the archive type. Older `agency.cms` backups still use `restore` and require their own separately protected files.
3. Check the new receipt against the original agency, previous epoch and file counts. Confirm a different epoch, correct service ownership, the known file digest and expected history. The database is published last. If the command stops partway through, keep the destination private and investigate any reported publication or cleanup condition. Never point the service at a partial directory.
4. Restore the matching identity provider, PostgreSQL, configuration, CA trust, service secrets and enrollment custody from separate protected backups. Review pending and uncertain work before startup. Keep the old agency offline during cutover. Enroll a new device and verify the old grant and stale binding are rejected. Check the known run and artifact. Repeating its request key should recover the original run without invoking a model again.

The encrypted container holds the SQLite snapshot and an ordered inventory of room directories and regular files. It preserves empty directories, zero-length files and binary contents. Each file has a byte count and SHA-256 digest. Reads and writes use chunks of up to 1 MiB. The inventory allows 100,000 entries including the workspace root and directories, with paths up to 240 UTF-16 code units beneath a room. A missing root, unknown room ID, link, conflicting name, unsupported path or changed source fails capture. Keep writers stopped even though the command checks for changes. Review refused entries before choosing another recovery point.

This is a content backup. It excludes alternate streams, extended attributes, timestamps, original ownership and access lists. Restore creates private files and directories. Verify permissions before handing them to the service account. Custom storage outside the standard workspace tree needs its own backup.

## Recover the agency and its identity database together

Use this mode for a stopped, dedicated deployment. It places a PostgreSQL custom dump, `forum.sqlite` and the standard workspaces tree inside one encrypted file. An identity archive requires the identity restore command. A database-only or workspace-only archive cannot stand in for it. The other two backup modes remain available.

**Keep the issuer and agency inaccessible until you have invalidated the restored sessions and verified replacement access.** A database restore can bring back usable provider sessions, signing keys, old passwords and earlier MFA state. In the Windows rehearsal Keycloak still recognized a copied token while the restored agency rejected its grant. The agency rotates the epoch and revokes the copied devices before publication. It cannot invalidate a separate provider's sessions by itself.

### Prepare the stopped services

1. Keep an offline copy of the server and Keycloak versions, service configuration, trust material, database role provisioning, enrollment custody and required secrets. The archive includes sensitive database contents for every realm in the selected database, including master. It excludes host configuration, cluster roles, grants, certificate private keys held outside the database and external credential stores. Never share a database with unrelated tenants for this workflow.
2. Use only an operator-controlled PostgreSQL 18 cluster with the matching client tools on the same trusted machine. The helper connects to `127.0.0.1` with TLS disabled. Require SCRAM in the loopback access rules, prevent untrusted local listeners and use a private encrypted volume. No remote endpoint or user-supplied connection string is accepted. Provision a dedicated database owner with no cluster privileges or role memberships. Keep its [libpq password file](https://www.postgresql.org/docs/18/libpq-pgpass.html) private, with mode 0600 on Linux or an equivalent Windows ACL. Use a specific entry for the deployment, role, database and port. No database password belongs in the JSON or command line.
3. Stop the scheduler, agency, all Keycloak nodes and any other database or workspace writers. Disable automatic restarts, drain other database sessions and keep PostgreSQL running. The agency ownership lock spans the capture. Session and prepared-transaction checks at the database boundaries are point observations. The operator must maintain quiescence throughout.
4. Use the TLS issuer and owner UUID from the trusted agency binding. The provider check looks for the enabled realm, the enabled owner with an OTP credential and the enabled `polyloquy-api` client. The schema was exercised with Keycloak 26.8.2 and PostgreSQL 18.6. Use that combination for the rehearsal. The PostgreSQL tools use a [custom database archive](https://www.postgresql.org/docs/18/app-pgdump.html). A [realm export](https://www.keycloak.org/server/importExport) omits some persisted provider state.
5. Keep the connection file, tool directory and password file outside the agency tree. Supply canonical absolute local paths. Also allow space for the private plaintext PostgreSQL dump in scratch and in the restore destination, its copy inside the plaintext container, ciphertext and PostgreSQL data and WAL growth. Use the key custody and trusted receipt procedures above.

An example capture configuration follows. Replace the sample deployment values with the exact operator-controlled binding.

```json
{
  "version": 1,
  "action": "capture",
  "bin": "/usr/lib/postgresql/18/bin",
  "port": 5432,
  "database": "polyloquy_identity",
  "user": "polyloquy_identity",
  "passfile": "/srv/private/pgpass",
  "issuer": "https://id.example/realms/private",
  "subject": "03030303-0303-4303-8303-030303030303"
}
```

```text
node dist/server/agency-backup.js capture-with-identity DATA_DIR SCRATCH_PARENT RECIPIENT_CERT NEW_BACKUP_DIR ABSOLUTE_CAPTURE_JSON
node dist/server/agency-backup.js restore-with-identity NEW_BACKUP_DIR/agency-with-identity.cms EXPECTED_SHA256 RECIPIENT_CERT PRIVATE_KEY AGENCY_ID SOURCE_EPOCH NEW_DATA_DIR ABSOLUTE_RESTORE_JSON
```

### Restore into isolation

1. Validate the independently retained ciphertext SHA-256, recipient fingerprint, agency ID, epoch and source provenance. [PostgreSQL restore](https://www.postgresql.org/docs/18/app-pgrestore.html) executes database definitions from the backup. Only restore trusted snapshots from trusted database operators. A matching digest supplied by an untrusted sender is insufficient.
2. Provision a fresh, empty database from `template0` owned by the dedicated role. Restrict its access to the isolated recovery operator. Set `action` to `restore-to-empty` in a separate configuration with the new database name and matching password-file entry. Retain the original issuer and subject. Use a new agency directory. Never point this procedure at an existing operational database.
3. The restore verifies the envelope and its inventory, checks the original agency binding and revokes the copied grants. It refuses common signs of a populated target and uses one PostgreSQL transaction with no clean, create-database, ownership or privilege replay. Only after a successful provider readback does it publish the restored SQLite file. **The PostgreSQL commit and filesystem publication are separate.** A failed or interrupted restore can leave PostgreSQL committed or plaintext in private staging. Keep both services isolated, record the failure, review both destinations and retry using fresh ones. The tool never drops a database to undo a failure.
4. With normal ingress blocked, start only the recovered provider against the new database. Check the exact issuer, owner, MFA binding, client profiles and keys. Invalidate restored login sessions, disable or retire copied installation clients and reconcile any lost or retired credentials against the current incident record. Rotate credentials where required. If a factor may be compromised, complete trusted local owner recovery before allowing sign-in. Verify the previous refresh token fails and no retired installation can sign in.
5. Check the new agency epoch, revoke or review old pending work and verify the workspace and history. Enroll a fresh installation and require fresh MFA. Check that stale cursors and previous approval decisions cannot execute, and that repeated requests resolve to the original result without another invocation. Allow only one scheduler owner at cutover. Keep the original deployment stopped. Record remaining test gaps before any activation.

The Windows exercise used a stopped API and forced stops of owned Keycloak processes, a synthetic owner and a temporary decryption key in a protected test directory. It restored to a second database in the same new cluster. It verified local grant denial before operator logout and rejection of an earlier refresh afterward. A separate lab tests provider client retirement. Full host loss, production key custody and signed installed clients remain open.

The [offline Linux database rehearsal](../scripts/linux-rehearsal/IDENTITY.md) restored that Windows archive into PostgreSQL 18.7 on Debian. A Linux capture then restored into a second database. The original installation stayed revoked after both epoch changes. The host also confirmed that two client session records remained in the provider database. **Keep restored services isolated.** Complete provider retirement and test earlier credentials before admitting traffic. This rehearsal left Keycloak stopped.

In the [live Debian recovery test](../scripts/linux-rehearsal/KEYCLOAK.md), Keycloak allowed a real refresh from the restored session before logout. The recovered agency denied that installation. After logout, refresh failed and introspection returned inactive. The operator also disabled the original registration and verified its state before re-enrollment. This evidence comes from a separate synthetic realm. Repeat the retirement checks on the deployment being recovered.

## Rehearse with disposable data

Run `node scripts/verify-restore-interruption.mjs` from a built checkout. The script captures a SQLite copy during a synthetic model response, just after another job's approval commits and before its file write. It invokes the guarded operator and starts the restored scheduler twice. It checks for one usage estimate, preserved partial text, no repeated write and zero new invocations across four resubmissions.

The sealed rehearsal below also restores an inbox task with a pending file action. It retries the same delivery, checks that an approval before resume returns HTTP 409, resumes the task, verifies that the action still needs review and cancels it. Both scripts support running by absolute path from the trusted checkout with the working directory set to an extracted release.

From a built checkout run `node scripts/verify-sealed-recovery.mjs`. For an extracted release with locked production dependencies installed, change to its root and run the script by absolute path from the trusted checkout. The script uses fresh local credentials and a synthetic HTTPS issuer. It starts the compiled loopback server with OIDC, approves a mock file write, stops the process, captures the agency, independently reads the encrypted inventory and restores into a second directory. It checks device revocation, stale binding refusal, replacement access, exact history and rejection of a repeated approval. This Windows exercise leaves live provider, production custody and Linux service verification open.
