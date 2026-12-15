import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Approval, Room, Run, Thread } from '../shared/types.js';
import { captureAgency, openSslExecutable, restoreAgency } from '../server/agency-backup.js';
import { Engine } from '../server/orchestration.js';
import { mock } from '../server/providers/mock.js';
import { Registry } from '../server/registry.js';
import { bootstrapOwner, enrollOperatorDevice } from '../server/security.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';

function operator(args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'server/agency-backup.ts', ...args], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function settle(engine: Engine) {
  const deadline = Date.now() + 5000;
  while (engine.active.size) {
    assert.ok(Date.now() < deadline, 'Mock scheduler did not settle');
    await delay(10);
  }
}

test('encrypted online backup restores WAL data and retires copied installation grants before publication', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-backup-test-'));
  const source = join(root, 'agency');
  const exportDir = join(root, 'archive');
  const scratch = join(root, 'scratch');
  const key = join(root, 'test-key.pem');
  const certificate = join(root, 'test-cert.pem');
  const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  mkdirSync(scratch); mkdirSync(source);
  const live = new Store(join(source, 'forum.sqlite'));
  try {
    const generated = spawnSync(openSslExecutable(), ['req', '-x509', '-newkey', 'rsa:2048',
      '-noenc', '-days', '1', '-subj', '/CN=Polyloquy disposable backup recipient', '-keyout', key, '-out', certificate],
      { shell: false, windowsHide: true, stdio: 'ignore' });
    assert.equal(generated.status, 0, 'The backup test requires OpenSSL 3 with CMS support');
    const owner = bootstrapOwner(live, { issuer: 'https://identity.example/realms/test', subject: randomUUID() });
    const device = enrollOperatorDevice(live, { clientId: 'polyloquy-device-synthetic_windows_001', label: 'Test Windows' });
    live.db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
    const sentinel = 'Unpublished synthetic message ' + randomUUID();
    live.put('settings', { id: 'research', body: sentinel });
    assert.ok(readFileSync(join(source, 'forum.sqlite-wal')).includes(sentinel));
    assert.ok(!readFileSync(join(source, 'forum.sqlite')).includes(sentinel));
    const receipt = operator(['capture', source, scratch, certificate, exportDir]);
    const archive = join(exportDir, 'agency.cms');
    const encrypted = readFileSync(archive);
    assert.equal(receipt.agencyId, owner.id); assert.equal(receipt.epoch, owner.epoch);
    assert.equal(sha(encrypted), receipt.sha256);
    assert.ok(!encrypted.includes(sentinel)); assert.ok(!encrypted.includes(Buffer.from('SQLite format 3')));
    assert.deepEqual(readdirSync(exportDir), ['agency.cms']); assert.deepEqual(readdirSync(scratch), []);
    live.put('settings', { id: 'research', body: 'Newer source data' });
    const out = join(root, 'recovered');
    const result = operator(['restore', archive, receipt.sha256, certificate, key, owner.id, owner.epoch, out]);
    assert.notEqual(result.epoch, owner.epoch);
    assert.deepEqual(readdirSync(out), ['forum.sqlite']);
    const restored = new DatabaseSync(join(out, 'forum.sqlite'), { readOnly: true });
    try {
      const setting = restored.prepare('SELECT data FROM settings WHERE id=?');
      assert.equal(JSON.parse(String(setting.get('research')?.data)).body, sentinel);
      assert.equal(JSON.parse(String(setting.get('agency-security-v1')?.data)).identity.epoch, result.epoch);
      assert.equal(JSON.parse(String(restored.prepare('SELECT data FROM security_devices WHERE id=?').get(device.id)?.data)).state, 'revoked');
    } finally { restored.close(); }
    assert.equal(live.get<{id:string; body:string}>('settings', 'research')?.body, 'Newer source data');
    assert.equal(JSON.parse(String(live.db.prepare('SELECT data FROM security_devices WHERE id=?').get(device.id)?.data)).state, 'active');
    await t.test('preserves the recovery audit across a second encrypted snapshot and restore', () => {
      const intent = join(root, 'recovery-intent.json');
      writeFileSync(intent, JSON.stringify({expectedAgencyId:owner.id, expectedAccountId:owner.accountId,
        expectedEpoch:result.epoch, confirmRevokeAll:true}));
      const recovered = new Store(join(out, 'forum.sqlite'));
      try { enrollOperatorDevice(recovered, {clientId:'polyloquy-device-replacement_windows_001', label:'Replacement'}); }
      finally { recovered.close(); }
      const fence = spawnSync(process.execPath, ['--import', 'tsx', 'server/operator.ts', 'recover-owner-mfa', intent], {
        env: {...process.env, FORUM_DATA_DIR:out}, encoding:'utf8', windowsHide:true,
      });
      assert.equal(fence.status, 0, fence.stderr);
      const audit = JSON.parse(fence.stdout);
      assert.equal(audit.revokedDevices, 1);
      const after = join(root, 'after-recovery');
      const receipt2 = operator(['capture', out, scratch, certificate, after]);
      assert.equal(receipt2.epoch, audit.epoch);
      const copy = join(root, 'audit-copy');
      operator(['restore', join(after, 'agency.cms'), receipt2.sha256, certificate, key, owner.id, audit.epoch, copy]);
      const db = new DatabaseSync(join(copy, 'forum.sqlite'));
      try {
        const row = db.prepare("SELECT data FROM events WHERE id=? AND type='security.owner_mfa_recovery'").get(audit.auditEventId);
        assert.equal(JSON.parse(String(row?.data)).epoch, audit.epoch);
        assert.throws(() => db.prepare('DELETE FROM events WHERE id=?').run(audit.auditEventId), /append-only/);
      } finally { db.close(); }
    });
    await t.test('restoring between a tool decision and the next tick never repeats the continuation on startup', async () => {
      const room: Room = {id: randomUUID(), name: 'Recovery', context: '', createdAt: new Date().toISOString()};
      const thread: Thread = {id: randomUUID(), roomId: room.id, title: 'Continuation', createdAt: room.createdAt};
      live.put('rooms', room);
      live.put('threads', thread);
      // Drive ticks ourselves to snapshot exactly between broker.decide and engine.tick.
      const origin = new Engine(live, new Registry(live), new ToolBroker(live, join(root, 'source-tools')));
      const input = {requestKey: randomUUID(), prompt: '[tool:artifact]', mode: 'manual',
        participants: [{modelId: 'mock-alpha', label: 'Writer', role: 'Worker'}]};
      const accepted = origin.create(thread.id, input, false);
      const declined = origin.create(thread.id, {...input, requestKey: randomUUID()}, false);
      const pending = origin.create(thread.id, {...input, requestKey: randomUUID()}, false);
      const paused = origin.create(thread.id, {...input, requestKey: randomUUID()}, false);
      const runs = [accepted, declined, pending, paused];
      origin.tick();
      await settle(origin);
      for (const run of runs) assert.equal(live.require<Run>('runs', run.id).state, 'waiting_approval');
      const action = (run: Run) => live.list<Approval>('approvals', {runId: run.id})[0]!;
      origin.control(paused.id, 'pause');
      assert.equal(origin.broker.decide(action(accepted).id, 'approve').state, 'executed');
      origin.broker.decide(action(declined).id, 'deny');
      const cursor = live.cursor();
      const archiveDir = join(root, 'between-ticks');
      const receipt = await captureAgency(source, scratch, certificate, archiveDir);
      origin.tick();
      await settle(origin);
      await origin.stop();
      for (const run of [accepted, declined]) {
        assert.equal(live.require<Run>('runs', run.id).state, 'completed');
        assert.equal(live.list('usage', {runId: run.id}).length, 2);
      }

      const target = join(root, 'restored-between-ticks');
      await restoreAgency(join(archiveDir, 'agency.cms'), receipt.sha256, certificate, key, owner.id, owner.epoch, target);
      const copy = new Store(join(target, 'forum.sqlite'));
      let calls = 0;
      const engine = new Engine(copy, new Registry(copy), new ToolBroker(copy, join(target, 'workspaces')),
        () => ({id: 'mock', invoke(request) { calls++; return mock.invoke(request); }}));
      try {
        engine.start();
        await settle(engine);
        assert.equal(calls, 0, 'The original already continued after capture');
        assert.equal(engine.create(thread.id, input).id, accepted.id);
        engine.tick();
        assert.equal(calls, 0);
        const updates = copy.replay(room.id, cursor).filter(event => event.type === 'run.updated');
        assert.deepEqual(updates.map(event => event.runId), runs.map(run => run.id));
        for (const run of runs) {
          assert.equal(copy.require<Run>('runs', run.id).state, 'interrupted');
          assert.equal(copy.list('usage', {runId: run.id}).length, 1);
          assert.deepEqual(copy.require('approvals', action(run).id), action(run));
        }
        for (const run of [pending, paused]) {
          assert.throws(() => engine.broker.decide(action(run).id, 'approve'), /no longer accepts/);
          assert.equal(copy.list('artifacts', {runId: run.id}).length, 0);
        }
        engine.control(accepted.id, 'resume');
        await settle(engine);
        assert.equal(calls, 1);
        assert.equal(copy.require<Run>('runs', accepted.id).state, 'completed');
        assert.deepEqual(copy.list('artifacts', {runId: accepted.id})[0], live.list('artifacts', {runId: accepted.id})[0]);
        assert.equal(copy.list('artifacts', {runId: accepted.id}).length, 2);
        engine.control(pending.id, 'resume');
        assert.equal(calls, 1);
        assert.equal(copy.require<Approval>('approvals', action(pending).id).state, 'pending');
        engine.broker.decide(action(pending).id, 'deny');
        engine.tick();
        await settle(engine);
        assert.equal(calls, 2);
        assert.equal(copy.require<Run>('runs', pending.id).state, 'completed');
      } finally { await engine.stop(); copy.close(); }
    });
    const refused = join(root, 'refused');
    await t.test('requires the independently retained ciphertext digest and exact binding', async () => {
      await assert.rejects(restoreAgency(archive, '0'.repeat(64), certificate, key, owner.id, owner.epoch, refused), /digest mismatch/);
      assert.ok(!existsSync(refused));
      for (const [id, epoch] of [[randomUUID(), owner.epoch], [owner.id, randomUUID()]] as const) {
        await assert.rejects(restoreAgency(archive, receipt.sha256, certificate, key, id, epoch, refused), /differs/);
        assert.ok(!existsSync(refused));
      }
    });
    await t.test('preserves existing archive and restored directories on retry', async () => {
      await assert.rejects(restoreAgency(archive, receipt.sha256, certificate, key, owner.id, owner.epoch, out), {code:'EEXIST'});
      await assert.rejects(captureAgency(source, scratch, certificate, exportDir), {code:'EEXIST'});
      assert.deepEqual(readdirSync(scratch), []);
    });
    await t.test('requires the private key belonging to the chosen recipient', async () => {
      const wrong = join(root, 'other-key.pem');
      assert.equal(spawnSync(openSslExecutable(), ['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',wrong],
        { stdio:'ignore', windowsHide:true }).status, 0);
      await assert.rejects(restoreAgency(archive, receipt.sha256, certificate, wrong, owner.id, owner.epoch, refused), /CMS operation failed/);
      assert.ok(!existsSync(refused));
    });
    await t.test('rejects modified ciphertext even with a recalculated digest', async () => {
      const damaged = Buffer.from(encrypted);
      // Change ciphertext, keeping the CMS header, recipient and authentication tag intact.
      const middle = Math.floor(damaged.length / 2);
      damaged[middle] = damaged[middle]! ^ 1;
      const broken = join(root, 'damaged.cms'); writeFileSync(broken, damaged);
      await assert.rejects(restoreAgency(broken, sha(damaged), certificate, key, owner.id, owner.epoch, refused), /CMS operation failed/);
      assert.ok(!existsSync(refused));
    });
    await t.test('withholds the archive and reports any scratch plaintext that could not be removed', async t => {
      const unlink = fs.unlinkSync;
      t.mock.method(fs, 'unlinkSync', (path: fs.PathLike) => {
        if (String(path).endsWith('snapshot.sqlite')) throw Object.assign(Error('Simulated sharing violation'), {code:'EBUSY'});
        unlink(path);
      });
      syncBuiltinESMExports();
      const incomplete = join(root, 'incomplete');
      try {
        await assert.rejects(captureAgency(source, scratch, certificate, incomplete), /Cleanup incomplete in \.polyloquy-backup-/);
        assert.ok(!existsSync(incomplete));
        const directories = readdirSync(scratch);
        assert.equal(directories.length, 1);
        assert.deepEqual(readdirSync(join(scratch, directories[0]!)), ['snapshot.sqlite']);
      } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    await t.test('never replaces a file created by another process at the publication boundary', async t => {
      const original = fs.linkSync;
      t.mock.method(fs, 'linkSync', (oldPath: fs.PathLike, newPath: fs.PathLike) => {
        writeFileSync(newPath, 'concurrent file', {flag:'wx'});
        original(oldPath, newPath);
      });
      syncBuiltinESMExports();
      try {
        const foreignBackup = join(root, 'concurrent-capture');
        await assert.rejects(captureAgency(source, scratch, certificate, foreignBackup));
        assert.deepEqual(readdirSync(foreignBackup), ['agency.cms']);
        assert.equal(readFileSync(join(foreignBackup, 'agency.cms'), 'utf8'), 'concurrent file');
        const foreignData = join(root, 'concurrent-restore');
        await assert.rejects(restoreAgency(archive, receipt.sha256, certificate, key, owner.id, owner.epoch, foreignData));
        assert.deepEqual(readdirSync(foreignData), ['forum.sqlite']);
        assert.equal(readFileSync(join(foreignData, 'forum.sqlite'), 'utf8'), 'concurrent file');
      } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    await t.test('leaves unowned files intact if private-directory preparation refuses', async t => {
      const create = fs.mkdirSync;
      const unexpected = join(root, 'unexpected');
      t.mock.method(fs, 'mkdirSync', (path: fs.PathLike, options: fs.MakeDirectoryOptions) => {
        const result = create(path, options);
        if (String(path) === unexpected) writeFileSync(join(unexpected, 'candidate.sqlite'), 'unowned sentinel');
        return result;
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(restoreAgency(archive, receipt.sha256, certificate, key, owner.id, owner.epoch, unexpected),
          /Cleanup incomplete in NEW_DATA_DIR/);
        assert.equal(readFileSync(join(unexpected, 'candidate.sqlite'), 'utf8'), 'unowned sentinel');
      } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    assert.equal(sha(readFileSync(archive)), receipt.sha256);
  } finally {
    live.close();
    // This newly allocated directory contains only the test's own key and fixtures.
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});
