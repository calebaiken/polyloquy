import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openSslExecutable, restoreAgency } from '../server/agency-backup.js';
import { packWorkspace, unpackWorkspace, WorkspaceStage } from '../server/workspace-backup.js';
import { Engine } from '../server/orchestration.js';
import { Registry } from '../server/registry.js';
import { agencyIdentity, bootstrapOwner, enrollOperatorDevice } from '../server/security.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';

function operator(args: string[], success = true) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'server/agency-backup.ts', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, success ? 0 : 1, result.stderr);
  if (success) return JSON.parse(result.stdout);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /PRIVATE-SENTINEL|BEGIN PRIVATE|Usage:/);
}

test('stopped recovery binds approved files, agency history and revoked installations in one sealed backup', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-workspace-test-'));
  const source = join(root, 'agency'), scratch = join(root, 'scratch'), archive = join(root, 'archive');
  const key = join(root, 'test-key.pem'), cert = join(root, 'test-cert.pem');
  mkdirSync(source); mkdirSync(scratch);
  const live = new Store(join(source, 'forum.sqlite'));
  let stopped = false;
  try {
    const generated = spawnSync(openSslExecutable(), ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=Disposable workspace backup', '-keyout', key, '-out', cert], { windowsHide: true, stdio: 'ignore' });
    assert.equal(generated.status, 0);
    const identity = bootstrapOwner(live, { issuer: 'https://identity.example/realms/lab', subject: randomUUID() });
    const device = enrollOperatorDevice(live, { clientId: 'polyloquy-device-test_workspaces_0001', label: 'Test' });
    const roomId = randomUUID(), peerId = randomUUID(), threadId = randomUUID();
    for (const id of [roomId, peerId]) live.put('rooms', { id, name: 'Synthetic group', context: '' });
    live.put('threads', { id: threadId, roomId, title: 'Lab notebook' });
    const workspace = join(source, 'workspaces');
    const broker = new ToolBroker(live, workspace);
    const engine = new Engine(live, new Registry(live), broker);
    const run = engine.create(threadId, { mode: 'manual', prompt: 'Save the measurement', requestKey: randomUUID(),
      participants: [{ modelId: 'mock-alpha', label: 'Reviewer', role: 'review' }] }, false);
    const content = 'PRIVATE-SENTINEL ' + randomUUID(), file = 'analysis/notes.txt';
    const action = broker.request(run, 'workspace.write_file', { path: file, content });
    assert.equal(broker.decide(action.id, 'approve').state, 'executed');
    const peer = join(workspace, peerId);
    mkdirSync(join(peer, 'empty'), { recursive: true });
    writeFileSync(join(peer, 'zero'), '');
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 0xb3);
    writeFileSync(join(peer, 'binary.dat'), bytes);
    const capture = ['capture-with-files', source, scratch, cert, archive];
    const refuseCapture = () => {
      operator(capture, false);
      assert.ok(!existsSync(archive));
      assert.deepEqual(readdirSync(scratch), []);
    };
    await t.test('a running owner prevents capture', refuseCapture);
    live.close(); stopped = true;
    const receipt = operator(capture);
    assert.equal(receipt.agencyId, identity.id);
    assert.equal(receipt.epoch, identity.epoch);
    assert.equal(receipt.workspaceFiles, 3);
    assert.equal(receipt.workspaceBytes, bytes.length + Buffer.byteLength(content));
    assert.deepEqual(readdirSync(scratch), []);
    assert.deepEqual(readdirSync(archive), ['agency-with-files.cms']);
    const cms = join(archive, 'agency-with-files.cms'), sealed = readFileSync(cms);
    assert.equal(receipt.sha256, createHash('sha256').update(sealed).digest('hex'));
    assert.ok(!sealed.includes(content) && !sealed.includes(file));
    writeFileSync(join(workspace, roomId, file), 'newer value');
    const restored = join(root, 'restored');
    const restore = ['restore-with-files', cms, receipt.sha256, cert, key, identity.id, identity.epoch, restored];
    await t.test('rejects mismatched archive, wrong epoch and database-only restore without publication', () => {
      for (const [offset, value] of [[2, '0'.repeat(64)], [6, randomUUID()], [0, 'restore']] as const) {
        const wrong = [...restore]; wrong[offset] = value;
        operator(wrong, false);
        assert.ok(!existsSync(restored));
      }
    });
    await t.test('a new unowned workspace file prevents publication and is preserved on rollback', async t => {
      const original = WorkspaceStage.prototype.finish;
      const output = join(root, 'unfinished');
      const sentinel = join(output, 'workspaces', roomId, 'other.txt');
      t.mock.method(WorkspaceStage.prototype, 'finish', function (this: WorkspaceStage) {
        writeFileSync(sentinel, 'unrelated file', { flag: 'wx' });
        original.call(this);
      });
      await assert.rejects(restoreAgency(cms, receipt.sha256, cert, key, identity.id, identity.epoch, output, true),
        /Cleanup incomplete in NEW_DATA_DIR/);
      assert.equal(existsSync(join(output, 'forum.sqlite')), false);
      assert.deepEqual(readdirSync(join(output, 'workspaces', roomId)), ['other.txt']);
      assert.equal(readFileSync(sentinel, 'utf8'), 'unrelated file');
    });
    const result = operator(restore);
    assert.equal(result.agencyId, identity.id);
    assert.notEqual(result.epoch, identity.epoch);
    assert.equal(result.workspaceFiles, receipt.workspaceFiles);
    assert.equal(result.workspaceBytes, receipt.workspaceBytes);
    assert.deepEqual(readdirSync(restored).sort(), ['forum.sqlite', 'workspaces']);
    const saved = join(restored, 'workspaces');
    assert.equal(readFileSync(join(saved, roomId, file), 'utf8'), content);
    assert.deepEqual(readFileSync(join(saved, peerId, 'binary.dat')), bytes);
    assert.equal(statSync(join(saved, peerId, 'zero')).size, 0);
    assert.deepEqual(readdirSync(join(saved, peerId, 'empty')), []);
    const store = new Store(join(restored, 'forum.sqlite'));
    try {
      assert.equal(agencyIdentity(store)?.epoch, result.epoch);
      assert.equal(JSON.parse(String(store.db.prepare('SELECT data FROM security_devices WHERE id=?').get(device.id)?.data)).state, 'revoked');
      const restoredBroker = new ToolBroker(store, saved);
      assert.throws(() => restoredBroker.decide(action.id, 'approve'), /already decided/);
      assert.equal(store.require<{id: string}>('runs', run.id).id, run.id);
    } finally { store.close(); }
    assert.equal(readFileSync(join(workspace, roomId, file), 'utf8'), 'newer value');
    operator(restore, false);
    assert.equal(readFileSync(join(saved, roomId, file), 'utf8'), content);
    await t.test('unknown room, linked file and directory aliases are refused', () => {
      const other = join(root, 'refused');
      capture[4] = other;
      const refuse = () => {
        operator(capture, false);
        assert.equal(existsSync(other), false);
        assert.deepEqual(readdirSync(scratch), []);
      };
      const extra = join(workspace, randomUUID());
      mkdirSync(extra);
      refuse();
      rmSync(extra, { recursive: true });
      const alias = join(peer, 'linked');
      linkSync(join(workspace, roomId, file), alias);
      refuse();
      rmSync(alias);
      symlinkSync(join(workspace, roomId), alias, process.platform === 'win32' ? 'junction' : 'dir');
      refuse();
    });
  } finally {
    if (!stopped) live.close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('the protected inventory rejects invalid paths, stale room IDs, reordered chunks and altered contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-inventory-test-'));
  try {
    const snapshot = join(root, 'test.sqlite');
    const db = new DatabaseSync(snapshot);
    const room = randomUUID();
    try {
      db.exec('CREATE TABLE rooms(id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO rooms VALUES (?)').run(room);
    } finally { db.close(); }
    const folder = join(root, 'workspaces', room);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'a.txt'), 'approved');
    writeFileSync(join(folder, 'b.txt'), 'other');
    const bundle = join(root, 'bundle.sqlite');
    assert.deepEqual(packWorkspace(bundle, snapshot, root), { workspaceFiles: 2, workspaceBytes: 13 });
    const pristine = readFileSync(bundle);
    function reject(sql: string, ...args: string[]) {
      writeFileSync(bundle, pristine);
      const edited = new DatabaseSync(bundle);
      try { assert.equal(edited.prepare(sql).run(...args).changes, 1); } finally { edited.close(); }
      const out = join(root, randomUUID());
      mkdirSync(out);
      const candidate = join(out, 'candidate.sqlite');
      writeFileSync(candidate, '');
      const stage = new WorkspaceStage(out);
      assert.throws(() => unpackWorkspace(bundle, candidate, stage, () => {}), /Invalid workspace backup/);
      stage.clean();
      assert.deepEqual(readdirSync(out), ['candidate.sqlite']);
      assert.equal(readFileSync(join(folder, 'a.txt'), 'utf8'), 'approved');
    }
    for (const invalid of ['../outside', 'C:/temp', 'child\\name', 'unowned/file', 'NUL.txt',
      'file.', 'a.txt:stream', 'a.txt\0suffix', 'A.TXT', '']) {
      reject('UPDATE entries SET path=? WHERE seq=4', 'workspaces/' + room + '/' + invalid);
    }
    reject('UPDATE entries SET path=? WHERE seq=2', 'workspaces/' + randomUUID());
    reject('UPDATE entries SET digest=? WHERE seq=3', '0'.repeat(64));
    reject('UPDATE entries SET bytes=bytes+1 WHERE seq=3');
    reject('UPDATE chunks SET part=1 WHERE entry=3');
    reject('UPDATE chunks SET data=zeroblob(length(data)) WHERE entry=4');
    reject('INSERT INTO chunks VALUES (900,0,zeroblob(8))');
    reject('UPDATE entries SET kind=? WHERE seq=2', 'file');
    reject('UPDATE entries SET digest=? WHERE seq=0', '0'.repeat(64));
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});
