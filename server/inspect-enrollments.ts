// Offline operator report only. No Store construction, network access or repair.
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { outstandingCreatePredicate, readEnrollment } from './enrollment-state.js';
import { RegistrationCredentialVault, sameRegistrationTarget } from './enrollment-vault.js';
import { agencyIdentitySchema } from './security.js';

function requireState(valid: unknown): asserts valid {
  if (!valid) throw new Error('Inconsistent or busy enrollment stores');
}

// A clean, stopped snapshot only. Do not create SQLite shared memory files,
// ignore unapplied WAL frames, remove a stale PID lock or replay a journal.
function stoppedSnapshot(path: string) {
  requireState(isAbsolute(path) && resolve(path) === path &&
    (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(path)));
  const file = lstatSync(path, {bigint: true});
  requireState(file.isFile() && file.nlink === 1n && relative(path, realpathSync.native(path)) === '');
  for (const suffix of ['.lock', '-journal', '-wal', '-shm']) {
    const part = lstatSync(path + suffix, {throwIfNoEntry: false});
    if (!part) continue;
    requireState(part.isFile() && part.nlink === 1 && (suffix === '-shm' || suffix === '-wal' && part.size === 0));
  }
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join('/');
}

function binding(db: DatabaseSync) {
  const migrations = db.prepare('SELECT version FROM migrations ORDER BY version LIMIT 7').all();
  requireState(migrations.length === 6 && migrations.every((row, i) => row.version === i + 1));
  const setting = db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get();
  requireState(typeof setting?.data === 'string');
  const saved = JSON.parse(setting.data);
  requireState(saved.id === 'agency-security-v1');
  const identity = agencyIdentitySchema.parse(saved.identity);
  const url = new URL(identity.issuer);
  requireState(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
    url.href === identity.issuer && !identity.issuer.endsWith('/'));
  return identity;
}

type Entry = Awaited<ReturnType<typeof RegistrationCredentialVault.inspect>>[number];

function inventory(db: DatabaseSync, identity: ReturnType<typeof binding>, entries: Entry[]) {
  const outstanding = db.prepare(`SELECT id FROM security_enrollments
    WHERE ${outstandingCreatePredicate} ORDER BY id LIMIT 129`).all();
  requireState(outstanding.length <= 128);
  const blocked = new Set(outstanding.map(row => z.uuid().parse(row.id)));
  const vault = new Map(entries.map(entry => [entry.target.enrollmentId, entry]));
  const registrations = [];
  for (const id of new Set([...blocked, ...vault.keys()])) {
    const record = readEnrollment({db}, id);
    const entry = vault.get(id);
    requireState(record.agencyId === identity.id && record.accountId === identity.accountId &&
      record.workspaceId === identity.workspaceId && record.issuer === identity.issuer &&
      record.ownerSubject === identity.subject && record.clientId.startsWith('polyloquy-device-') &&
      z.uuid().safeParse(record.clientId.slice('polyloquy-device-'.length)).success);
    if (entry) {
      requireState(sameRegistrationTarget(entry.target, { enrollmentId: id, issuer: record.issuer,
        clientId: record.clientId, deviceId: record.deviceId, platform: record.platform, redirectUri: record.redirectUri }));
    }
    const blocksIssuance = blocked.has(id);
    if (!blocksIssuance && (record.state === 'ready' || record.state === 'consumed')) continue;
    requireState(['provisioning', 'uncertain', 'retired'].includes(record.state) && record.consumedAt === undefined &&
      (record.state !== 'retired' || !record.secretHash));
    const providerId = entry?.observedId ?? record.idpClientId;
    if (record.idpClientId && entry?.observedId) requireState(record.idpClientId === entry.observedId);
    const grant = db.prepare(`SELECT 1 FROM security_devices WHERE id=? OR client_id=? OR
      json_extract(data,'$.id')=? OR json_extract(data,'$.clientId')=? OR json_extract(data,'$.idpClientId')=? LIMIT 1`)
      .get(record.deviceId, record.clientId, record.deviceId, record.clientId, providerId ?? null);
    requireState(!grant);
    registrations.push({
      enrollmentId: record.id, registrationEpoch: record.epoch, clientId: record.clientId,
      state: record.state, blocksIssuance, custody: entry?.phase ?? 'missing',
      credential: entry?.credential ?? 'unknown', observedProviderId: providerId ?? null,
      providerStatus: 'not-checked',
    });
  }
  return {version: 1, agencyId: identity.id, currentEpoch: identity.epoch,
    issuerSha256: createHash('sha256').update(identity.issuer).digest('hex'),
    outstandingCreates: blocked.size, registrations};
}

export async function inspectEnrollments(path: string, directory: string) {
  const before = stoppedSnapshot(path);
  const db = new DatabaseSync(pathToFileURL(path).href + '?mode=ro&immutable=1', {readOnly: true});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN');
    const identity = binding(db);
    const entries = await RegistrationCredentialVault.inspect(directory, identity.issuer);
    const result = inventory(db, identity, entries);
    requireState(before === stoppedSnapshot(path));
    return result;
  } finally { db.close(); }
}

if (import.meta.main) {
  try {
    const [path, directory, ...extra] = process.argv.slice(2);
    requireState(path && directory && !extra.length && isAbsolute(path) && isAbsolute(directory));
    console.log(JSON.stringify(await inspectEnrollments(resolve(path), resolve(directory))));
  } catch {
    console.error('Enrollment inspection refused. Check the stopped agency, private credential directory and matching records.');
    process.exitCode = 1;
  }
}
