import { createHash, X509Certificate } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  chmodSync, closeSync, copyFileSync, createReadStream, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { protectNewOperatorDirectory } from './enrollment-vault.js';
import { inspectBoundSnapshot, inspectEpochResetTarget, resetSecurityEpoch } from './security.js';
import { Store } from './storage.js';
import type { ProjectMonitor } from '../shared/types.js';

function localPath(path: string) {
  const absolute = resolve(path);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(absolute)) throw Error('A local drive is required');
  return absolute;
}

function canonical(path: string, kind: 'file' | 'directory') {
  const absolute = localPath(path);
  const stat = lstatSync(absolute);
  if ((kind === 'file' ? !stat.isFile() : !stat.isDirectory()) ||
      relative(absolute, realpathSync.native(absolute)) !== '') throw Error('A canonical local path is required');
  return absolute;
}

function createDestination(path: string) {
  const absolute = localPath(path);
  canonical(dirname(absolute), 'directory');
  mkdirSync(absolute, { mode: 0o700 }); // Exclusive creation reserves the destination for this invocation.
  return absolute;
}

class PublishedFileError extends Error {
  constructor(readonly receipt: Record<string, string>, readonly status: string, message: string, cause: unknown) {
    super(message, { cause });
  }
}

class BackupStage {
  private readonly files = new Set<string>();
  private closed = false;
  constructor(readonly directory: string, readonly label: string) {}

  createFile(name: string, sqlite = false) {
    const path = join(this.directory, name);
    const fd = openSync(path, 'wx', 0o600);
    this.files.add(path);
    closeSync(fd);
    // Only sqlite files created in this invocation's protected directory can own these sidecars.
    if (sqlite) for (const suffix of ['-journal', '-shm', '-wal']) this.files.add(path + suffix);
    return path;
  }

  clean(keep?: string) {
    if (this.closed) return;
    const failures: unknown[] = [];
    for (const path of this.files) {
      if (path === keep) continue;
      try { unlinkSync(path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { failures.push(error); continue; }
      }
      this.files.delete(path);
    }
    if (!keep) {
      try { rmdirSync(this.directory); this.closed = true; } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Cleanup incomplete in ' + this.label);
  }

  publish<T extends Record<string, string>>(pending: string, name: string, receipt: T): T {
    this.clean(pending);
    const entries = readdirSync(this.directory);
    if (entries.length !== 1 || entries[0] !== basename(pending)) throw Error('The destination changed during preparation');
    // This publishes one complete file and atomically refuses an intervening destination.
    linkSync(pending, join(this.directory, name));
    this.closed = true;
    try { unlinkSync(pending); }
    catch (error) { throw new PublishedFileError(receipt, 'PUBLISHED_STAGING_LINK_REMAINS',
      'Published ' + name + '. Its staging link remains in ' + this.label + '.', error); }
    try { syncPublishedDirectory(this.directory); }
    catch (error) { throw new PublishedFileError(receipt, 'PUBLISHED_DIRECTORY_DURABILITY_UNCONFIRMED',
      'Published ' + name + '. Directory durability is unconfirmed.', error); }
    return receipt;
  }
}

function abortStages(cause: unknown, ...stages: (BackupStage | undefined)[]): never {
  const failures: unknown[] = [];
  const labels: string[] = [];
  for (const stage of stages) {
    try { stage?.clean(); } catch (error) { failures.push(error); labels.push(stage!.label); }
  }
  if (failures.length) throw new AggregateError([cause, ...failures], 'Cleanup incomplete in ' + labels.join(', '));
  throw cause;
}

function syncFile(path: string) {
  const fd = openSync(path, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function syncPublishedDirectory(directory: string) {
  if (process.platform === 'win32') return;
  for (const path of [directory, dirname(directory)]) {
    const fd = openSync(path, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}

async function sha256(path: string) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest('hex');
}

// Only the public certificate reaches the snapshot directory or the encryption command.
function stageRecipient(path: string, stage: BackupStage) {
  const source = canonical(path, 'file');
  if (lstatSync(source).size > 65536) throw Error('Invalid recipient certificate');
  const pem = readFileSync(source, 'utf8').trim();
  if (!/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----$/.test(pem))
    throw Error('Supply a single public recipient certificate');
  const certificate = new X509Certificate(pem);
  if (certificate.publicKey.asymmetricKeyType !== 'rsa' ||
      (certificate.publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw Error('An RSA recipient of at least 2048 bits is required');
  const target = stage.createFile('recipient.pem');
  writeFileSync(target, certificate.toString());
  return { path: target, fingerprint: certificate.fingerprint256 };
}

export function openSslExecutable() {
  if (process.env.POLYLOQUY_OPENSSL) {
    if (!isAbsolute(process.env.POLYLOQUY_OPENSSL)) throw Error('POLYLOQUY_OPENSSL requires an absolute executable path');
    return canonical(process.env.POLYLOQUY_OPENSSL, 'file');
  }
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    const bundled = join(process.env.ProgramFiles, 'Git', 'mingw64', 'bin', 'openssl.exe');
    if (existsSync(bundled)) return canonical(bundled, 'file');
  }
  return 'openssl';
}

async function openssl(args: string[], allowPassphrase: boolean) {
  await new Promise<void>((accept, reject) => {
    const child = spawn(openSslExecutable(), ['cms', ...args], {
      shell: false, windowsHide: true, stdio: [allowPassphrase ? 'inherit' : 'ignore', 'ignore', allowPassphrase ? 'inherit' : 'ignore'],
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept() : reject(Error('CMS operation failed')));
  });
}

function inspectSnapshot(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') throw Error('Snapshot integrity check failed');
    return inspectBoundSnapshot(db);
  } finally { db.close(); }
}

export async function captureAgency(sourceDir: string, scratchParent: string, certificate: string, output: string) {
  const source = canonical(join(sourceDir, 'forum.sqlite'), 'file');
  const path = mkdtempSync(join(canonical(scratchParent, 'directory'), '.polyloquy-backup-'));
  const work = new BackupStage(path, basename(path));
  let destination: BackupStage | undefined;
  try {
    await protectNewOperatorDirectory(path);
    const recipient = stageRecipient(certificate, work);
    destination = new BackupStage(createDestination(output), 'NEW_BACKUP_DIR');
    await protectNewOperatorDirectory(destination.directory);
    const partial = destination.createFile('agency.cms.partial');
    const snapshot = work.createFile('snapshot.sqlite', true);
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, snapshot); } finally { db.close(); }
    const binding = inspectSnapshot(snapshot);
    await openssl(['-encrypt', '-binary', '-stream', '-aes-256-gcm', '-outform', 'DER',
      '-recip', recipient.path, '-keyopt', 'rsa_padding_mode:oaep', '-keyopt', 'rsa_oaep_md:sha256',
      '-in', snapshot, '-out', partial], false);
    syncFile(partial);
    const digest = await sha256(partial);
    work.clean();
    return destination.publish(partial, 'agency.cms', {
      sha256: digest, agencyId: binding.id, epoch: binding.epoch, recipientFingerprint256: recipient.fingerprint,
    });
  } catch (error) { return abortStages(error, work, destination); }
}

export async function restoreAgency(archive: string, digest: string, certificate: string, privateKey: string,
  agencyId: string, epoch: string, output: string) {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error('Supply the independently retained archive SHA-256');
  const source = canonical(archive, 'file');
  const key = canonical(privateKey, 'file');
  const destination = new BackupStage(createDestination(output), 'NEW_DATA_DIR');
  try {
    await protectNewOperatorDirectory(destination.directory);
    const recipient = stageRecipient(certificate, destination);
    // Verify exactly the private copy which the decryptor will consume.
    const encrypted = destination.createFile('copy.cms');
    copyFileSync(source, encrypted);
    if (await sha256(encrypted) !== digest) throw Error('Backup digest mismatch');
    const snapshot = destination.createFile('candidate.sqlite', true);
    await openssl(['-decrypt', '-binary', '-inform', 'DER', '-recip', recipient.path,
      '-inkey', key, '-in', encrypted, '-out', snapshot], true);
    if (process.platform !== 'win32') chmodSync(snapshot, 0o600);
    inspectSnapshot(snapshot);
    const guard = { expectedAgencyId: agencyId, expectedEpoch: epoch, confirmRevokeAll: true as const };
    const store = new Store(snapshot, true, db => { inspectEpochResetTarget(db, guard); });
    let next;
    let pausedMonitors = 0;
    try {
      ({ next, pausedMonitors } = store.tx(() => {
        const rotated = resetSecurityEpoch(store, guard);
        const nowIso = new Date().toISOString();
        let count = 0;
        for (const monitor of store.list<ProjectMonitor>('project_monitors')) {
          if (monitor.state !== 'active') continue;
          const paused: ProjectMonitor = {
            ...monitor,
            state: 'paused',
            version: monitor.version + 1,
            updatedAt: nowIso,
          };
          delete paused.nextCheckAt;
          store.put('project_monitors', paused);
          store.event(
            'monitor.paused_on_restore',
            { monitorId: paused.id, previousVersion: monitor.version, version: paused.version },
            { roomId: paused.roomId },
          );
          count++;
        }
        return { next: rotated, pausedMonitors: count };
      }));
      // Consolidate every restored page before publishing one database file.
      if (store.db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete') throw Error('Restored database is busy');
    } finally { store.close(); }
    const binding = inspectSnapshot(snapshot);
    if (binding.id !== agencyId || binding.epoch !== next.epoch || binding.epoch === epoch) throw Error('Restored binding mismatch');
    syncFile(snapshot);
    return destination.publish(snapshot, 'forum.sqlite', {
      agencyId,
      previousEpoch: epoch,
      epoch: next.epoch,
      pausedMonitors: String(pausedMonitors),
    });
  } catch (error) { return abortStages(error, destination); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    let receipt;
    if (mode === 'capture' && args.length === 4) receipt = await captureAgency(args[0]!, args[1]!, args[2]!, args[3]!);
    else if (mode === 'restore' && args.length === 7) receipt = await restoreAgency(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!, args[6]!);
    else throw Error('Usage: agency-backup capture DATA_DIR SCRATCH_PARENT RECIPIENT_CERT NEW_BACKUP_DIR | restore ARCHIVE SHA256 RECIPIENT_CERT PRIVATE_KEY AGENCY_ID EPOCH NEW_DATA_DIR');
    console.log(JSON.stringify(receipt));
  } catch (error) {
    // Filesystem/SQLite errors can contain local paths or values. Keep diagnostics bounded.
    if (error instanceof PublishedFileError) console.error(JSON.stringify({
      status: error.status, message: error.message, ...error.receipt,
    }));
    else console.error(error instanceof Error && /^(Usage:|Cleanup incomplete in |Backup digest mismatch$|CMS operation failed$|Staged agency or epoch differs|Supply the independently retained)/.test(error.message)
      ? error.message : 'Agency backup operation failed. Check paths, private staging, database binding, recipient and OpenSSL.');
    process.exitCode = 1;
  }
}
