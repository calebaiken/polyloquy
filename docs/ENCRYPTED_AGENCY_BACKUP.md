# Encrypted agency database backups

The operator can capture a bound agency while its server is running. SQLite's online backup includes committed WAL transactions. The capture command encrypts the snapshot for an operator-selected RSA certificate using OpenSSL CMS with AES-256-GCM and RSA-OAEP with SHA-256. Keep the private decryption key offline. [SQLite online backup](https://www.sqlite.org/backup.html) · [OpenSSL CMS](https://docs.openssl.org/3.5/man1/openssl-cms/)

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

If a model was answering when the snapshot was taken, open the interrupted run and inspect its partial output and estimated usage before choosing **Resume run**. In a Windows rehearsal with the compiled scheduler and a mock provider, the restored agency retained both. Resubmitting the original request returned the same interrupted run and made zero provider calls. Choosing **Resume run** started one new invocation. Check the provider's own usage records if the original invocation may have completed after the snapshot.

## Coordinate workspace files with the database

For a recovery point that includes approved workspace writes, stop the agency and other workspace writers before capturing either part. Seal the workspace files separately from `agency.cms`. Retain one trusted receipt that binds both ciphertext digests to the agency ID, source epoch and recipient certificate fingerprint. Include the workspace paths and content digests in the protected inventory. Record a known run and artifact to check after restore.

Check both ciphertext digests against that receipt before restoring either part. Use the database restore command in a new protected directory with the service stopped. Restore workspace files only under their expected room paths and verify the resulting file digests and permissions. Confirm that the new epoch rejects old grants and that a replacement installation can read the expected run and approved workspace output. Verify that repeating the completed approval cannot write the file again.

The Windows rehearsal used separately encrypted copies of a SQLite backup and one synthetic workspace file. It restored the exact file, run and inline artifact, and rejected altered ciphertext before restoring either part. The compiled broker refused a cross-room file read and reuse of completed approvals. Local scope checks rejected the prior grant and binding after the epoch changed. Live identity-provider recovery, production-secret custody and Linux recovery remain open.
