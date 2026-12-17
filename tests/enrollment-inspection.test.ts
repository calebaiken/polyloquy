import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { enrollmentLifetimeMs, type EnrollmentRecord } from '../server/enrollment-state.js';
import { RegistrationCredentialVault } from '../server/enrollment-vault.js';
import { inspectEnrollments } from '../server/inspect-enrollments.js';
import { bootstrapOwner, enrollOperatorDevice } from '../server/security.js';
import { Store } from '../server/storage.js';
import { enrollmentTemp } from './enrollment-temp.fixture.js';

const issuer = 'https://idp.invalid/realms/synthetic';
const subject = 'private-subject-' + randomUUID();
const credential = 'synthetic-private-credential-' + randomUUID();
const secret = 'a'.repeat(64);

async function fixture(t: TestContext) {
  const root = enrollmentTemp('enrollment-inspection-');
  const agency = join(root, 'agency');
  const path = join(agency, 'forum.sqlite');
  const directory = join(root, 'custody');
  mkdirSync(agency);
  t.after(() => {
    assert.equal(dirname(root), resolve('docs/local'));
    assert(basename(root).startsWith('enrollment-inspection-'));
    rmSync(root, { recursive: true, force: true });
  });
  const store = new Store(path);
  const identity = bootstrapOwner(store, {issuer, subject});
  const operator = enrollOperatorDevice(store, {clientId: 'polyloquy-device-' + randomUUID(), label: 'owner'});
  const vault = await RegistrationCredentialVault.open({directory, issuer});
  const add = (changes: Partial<EnrollmentRecord> = {}) => {
    const now = Date.now();
    const row: EnrollmentRecord = {
      id: randomUUID(), deviceId: randomUUID(), clientId: 'polyloquy-device-' + randomUUID(),
      issuer, ownerSubject: subject, agencyId: identity.id, epoch: identity.epoch, actorDeviceId: operator.id,
      accountId: identity.accountId, workspaceId: identity.workspaceId, label: 'private-label-' + randomUUID(),
      requestKey: randomUUID(), fingerprint: 'b'.repeat(64), createdAt: now, expiresAt: now + enrollmentLifetimeMs,
      platform: 'windows', redirectUri: 'http://127.0.0.1:49181/callback',
      state: 'retired', reason: 'operator_retired', createOutstanding: true, ...changes,
    };
    store.db.prepare('INSERT INTO security_enrollments(id, request_key, client_id, data) VALUES(?,?,?,?)')
      .run(row.id, row.requestKey, row.clientId, JSON.stringify(row));
    const target = {issuer, enrollmentId: row.id, deviceId: row.deviceId, clientId: row.clientId,
      platform: row.platform, redirectUri: row.redirectUri};
    return {row, target};
  };
  const hashes = () => [directory, agency].flatMap(folder => readdirSync(folder).sort()
    .map(name => [name, createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')]));
  return {root, path, directory, add, vault, store, hashes,
    inspect: () => inspectEnrollments(path, directory), close() { vault.close(); store.close(); }};
}

test('inspection matches the outstanding gate, including legacy rows, without writing or leaking private fields', async t => {
  const f = await fixture(t);
  const first = f.add(), second = f.add(), legacy = f.add({state: 'uncertain', createOutstanding: undefined, secretHash: secret});
  f.vault.begin(first.target);
  f.vault.begin(second.target);
  const id = randomUUID();
  f.vault.capture(second.target, {id, clientId: second.row.clientId, registrationAccessToken: credential});
  f.close();
  const before = f.hashes();
  const result = await f.inspect();
  assert.equal(result.outstandingCreates, 3);
  const rows = new Map(result.registrations.map(row => [row.enrollmentId, row]));
  assert.equal(rows.get(first.row.id)?.credential, 'not-captured');
  assert.equal(rows.get(second.row.id)?.credential, 'present-unverified');
  assert.equal(rows.get(second.row.id)?.observedProviderId, id);
  assert.equal(rows.get(legacy.row.id)?.custody, 'missing');
  assert(result.registrations.every(row => row.blocksIssuance && row.providerStatus === 'not-checked'));
  for (const value of [credential, issuer, subject, secret, first.row.label, second.row.requestKey, legacy.row.fingerprint]) {
    assert(!JSON.stringify(result).includes(value));
  }
  assert.deepEqual(f.hashes(), before);
});

test('settlement and credential capture are different facts and mixed provider identities stay private', async t => {
  const f = await fixture(t);
  const {target} = f.add({createOutstanding: false});
  f.vault.begin(target);
  f.vault.capture(target, {id: credential, clientId: 'other', registrationAccessToken: credential});
  f.vault.uncertain(target);
  f.close();
  const result = await f.inspect();
  assert.equal(result.outstandingCreates, 0);
  assert.equal(result.registrations.length, 1);
  assert.equal(result.registrations[0]?.credential, 'identity-mismatch');
  assert.equal(result.registrations[0]?.observedProviderId, null);
  assert(!JSON.stringify(result).includes(credential));
});

test('running agency, missing files, aliases and unapplied writes are refused without automatic recovery', async t => {
  const f = await fixture(t);
  await assert.rejects(f.inspect());
  f.close();
  const missing = join(f.root, 'missing');
  await assert.rejects(inspectEnrollments(missing, f.directory));
  await assert.rejects(inspectEnrollments(f.path, missing));
  assert.equal(existsSync(missing), false);
  for (const suffix of ['.lock', '-journal', '-wal']) {
    const marker = f.path + suffix;
    writeFileSync(marker, 'preserve-me', {flag: 'wx'});
    await assert.rejects(f.inspect());
    assert.equal(readFileSync(marker, 'utf8'), 'preserve-me');
    rmSync(marker);
  }
  linkSync(f.path, join(f.root, 'alias.sqlite'));
  await assert.rejects(f.inspect());
});

for (const kind of ['grant', 'target', 'agency', 'epoch', 'secret', 'linked vault', 'issuer'] as const) {
  test('inspection refuses a conflicting ' + kind, async t => {
    const f = await fixture(t);
    const {row, target} = f.add(kind === 'agency' ? {agencyId: randomUUID()} :
      kind === 'secret' ? {secretHash: secret} : {});
    f.vault.begin(kind === 'target' ? {...target, deviceId: randomUUID()} : target);
    if (kind === 'grant') {
      const device = {id: randomUUID(), clientId: row.clientId, state: 'revoked'};
      f.store.db.prepare('INSERT INTO security_devices(id,client_id,data) VALUES(?,?,?)')
        .run(device.id, device.clientId, JSON.stringify(device));
    }
    if (kind === 'epoch') {
      f.store.db.prepare("UPDATE security_enrollments SET data=json_set(data,'$.epoch',?)").run('invalid-epoch');
    }
    f.close();
    if (kind === 'linked vault') linkSync(join(f.directory, 'credentials.sqlite'), join(f.root, 'linked.sqlite'));
    if (kind === 'issuer') {
      const other = join(f.root, 'different');
      (await RegistrationCredentialVault.open({directory: other, issuer: issuer + '-other'})).close();
      await assert.rejects(inspectEnrollments(f.path, other));
      return;
    }
    const before = f.hashes();
    await assert.rejects(f.inspect());
    assert.deepEqual(f.hashes(), before);
  });
}
