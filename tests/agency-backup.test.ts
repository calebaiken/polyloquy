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
import { captureAgency, openSslExecutable, restoreAgency } from '../server/agency-backup.js';
import { bootstrapOwner, enrollOperatorDevice } from '../server/security.js';
import { Store } from '../server/storage.js';
import type {
  Agent,
  MonitorProposal,
  Objective,
  ProjectBinding,
  ProjectEvidence,
  ProjectMonitor,
  Room,
  Thread,
} from '../shared/types.js';

function operator(args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'server/agency-backup.ts', ...args], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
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

test('restoring a schema v9 backup preserves A2/C/D records and pauses active monitors until operator resume', () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-backup-v9-'));
  const source = join(root, 'agency');
  const exportDir = join(root, 'archive');
  const scratch = join(root, 'scratch');
  const key = join(root, 'test-key.pem');
  const certificate = join(root, 'test-cert.pem');
  mkdirSync(scratch);
  mkdirSync(source);
  const live = new Store(join(source, 'forum.sqlite'));
  try {
    const generated = spawnSync(openSslExecutable(), [
      'req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=Polyloquy v9 backup test', '-keyout', key, '-out', certificate,
    ], { shell: false, windowsHide: true, stdio: 'ignore' });
    assert.equal(generated.status, 0, 'OpenSSL 3 is required');

    const nowIso = new Date().toISOString();
    const owner = bootstrapOwner(live, { issuer: 'https://identity.example/realms/test', subject: randomUUID() });
    const room: Room = { id: randomUUID(), name: 'Restore Lab', context: '', createdAt: nowIso };
    const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Audit Thread', createdAt: nowIso };
    const agent: Agent = {
      id: randomUUID(),
      roomId: room.id,
      modelId: 'mock-alpha',
      label: 'Researcher',
      role: 'analyst',
      responsibilities: '',
      context: '',
      enabled: true,
      version: 1,
      permissions: { tools: 'human_approval' },
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const objective: Objective = {
      id: randomUUID(),
      roomId: room.id,
      threadId: thread.id,
      title: 'Preserve objective across restore',
      description: 'Check evidence linkage.',
      status: 'open',
      version: 1,
      links: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const binding: ProjectBinding = {
      id: randomUUID(),
      roomId: room.id,
      kind: 'local_git',
      label: 'Detector Repo',
      canonicalTarget: '/var/lib/polyloquy/workspaces/projects/detector',
      allowedRefs: ['main'],
      state: 'active',
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const evidence: ProjectEvidence = {
      id: randomUUID(),
      roomId: room.id,
      bindingId: binding.id,
      kind: 'revision',
      externalKey: 'revision:abc1234',
      title: 'Initial commit',
      summary: 'main @ abc1234',
      contentHash: 'hash1',
      untrustedData: true,
      metadata: {},
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const activeMonitor: ProjectMonitor = {
      id: randomUUID(),
      roomId: room.id,
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      label: 'Active Watch',
      ref: 'main',
      intervalSeconds: 60,
      cooldownSeconds: 60,
      timezone: 'UTC',
      maxProposalsPerDay: 5,
      maxBudgetUsdPerDay: 1,
      approvalPolicy: 'human_approval',
      state: 'active',
      version: 1,
      nextCheckAt: nowIso,
      consecutiveQuietChecks: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const disabledMonitor: ProjectMonitor = {
      id: randomUUID(),
      roomId: room.id,
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      label: 'Disabled Watch',
      ref: 'main',
      intervalSeconds: 120,
      cooldownSeconds: 120,
      timezone: 'UTC',
      maxProposalsPerDay: 5,
      maxBudgetUsdPerDay: 1,
      approvalPolicy: 'human_approval',
      state: 'disabled',
      version: 1,
      consecutiveQuietChecks: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const proposal: MonitorProposal = {
      id: randomUUID(),
      roomId: room.id,
      monitorId: activeMonitor.id,
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      dedupeKey: `${activeMonitor.id}:abc1234`,
      reason: 'initial_snapshot',
      title: 'Snapshot proposal [untrusted]',
      summary: '1 evidence item',
      revision: 'abc1234',
      ref: 'main',
      evidenceIds: [evidence.id],
      state: 'proposed',
      version: 1,
      untrustedData: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    live.tx(() => {
      live.put('rooms', room);
      live.put('threads', thread);
      live.put('agents', agent);
      live.put('objectives', objective);
      live.put('project_bindings', binding);
      live.put('project_evidence', evidence);
      live.put('project_monitors', activeMonitor);
      live.put('project_monitors', disabledMonitor);
      live.put('monitor_proposals', proposal);
    });

    const receipt = operator(['capture', source, scratch, certificate, exportDir]);
    const restoredDir = join(root, 'restored');
    const result = operator([
      'restore', join(exportDir, 'agency.cms'), receipt.sha256,
      certificate, key, owner.id, owner.epoch, restoredDir,
    ]);
    assert.equal(result.pausedMonitors, '1');

    const restored = new Store(join(restoredDir, 'forum.sqlite'));
    try {
      assert.equal(restored.list('objectives').length, 1);
      assert.equal(restored.list('project_bindings').length, 1);
      assert.equal(restored.list('project_evidence').length, 1);
      assert.equal(restored.list('monitor_proposals').length, 1);

      const monitors = restored.list<ProjectMonitor>('project_monitors');
      assert.equal(monitors.length, 2);
      const restoredActive = monitors.find(m => m.id === activeMonitor.id)!;
      assert.equal(restoredActive.state, 'paused');
      assert.equal(restoredActive.version, 2);
      assert.equal(restoredActive.nextCheckAt, undefined);

      const restoredDisabled = monitors.find(m => m.id === disabledMonitor.id)!;
      assert.equal(restoredDisabled.state, 'disabled');
      assert.equal(restoredDisabled.version, 1);

      const pauseEvents = restored.db
        .prepare("SELECT data FROM events WHERE type='monitor.paused_on_restore'")
        .all();
      assert.equal(pauseEvents.length, 1);
      const pauseData = JSON.parse(String(pauseEvents[0]!.data));
      assert.equal(pauseData.monitorId, activeMonitor.id);
      assert.equal(pauseData.previousVersion, 1);
      assert.equal(pauseData.version, 2);
    } finally {
      restored.close();
    }

    assert.equal(live.require<ProjectMonitor>('project_monitors', activeMonitor.id).state, 'active');
  } finally {
    live.close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});
