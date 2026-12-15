// Run from a trusted built checkout or extracted package. Synthetic data only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { withTestAgency } from './support/oidc-agency.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function rehearse({ root, source, owner, enroll, start, stop, active, introspections, certificate, openssl, runNode }) {
  const target = join(root, 'target'), scratch = join(root, 'scratch'), archive = join(root, 'backup');
  const backup = (...args) => JSON.parse(runNode(['dist/server/agency-backup.js', ...args]));
  let origin;
  async function api(device, path, data, expected = 200) {
    const headers = { connection: 'close' };
    if (device) Object.assign(headers, { authorization: 'Bearer ' + device.token,
      'x-polyloquy-agency': owner.id, 'x-polyloquy-epoch': device.epoch, 'x-polyloquy-workspace': owner.workspaceId });
    if (data) headers['content-type'] = 'application/json';
    const res = await fetch(origin + '/api' + path, { method: data ? 'POST' : 'GET', headers,
      body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5000) });
    const value = await res.json();
    assert.equal(res.status, expected, path + ' returned ' + res.status);
    return value;
  }
  async function until(device, path, check) {
    for (let i = 0; i < 60; i++) {
      const state = await api(device, path);
      if (check(state)) return state;
      await delay(180);
    }
    throw Error('Timed out waiting for the scheduler');
  }

  // Inspect the archive separately from the restore path, including the exact
  // approved bytes. This fixture deliberately contains only one workspace file.
  function inspect(cms, recipient, path, content) {
    const file = join(root, 'inspection.sqlite');
    openssl(['cms', '-decrypt', '-binary', '-inform', 'DER', '-recip', recipient.cert,
      '-inkey', recipient.key, '-in', cms, '-out', file]);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      const files = db.prepare("SELECT * FROM entries WHERE kind='file' ORDER BY seq").all();
      assert.deepEqual(files.map(row => row.path), ['forum.sqlite', path]);
      for (const row of files) {
        const chunks = db.prepare('SELECT data FROM chunks WHERE entry=? ORDER BY part').all(row.seq);
        const bytes = Buffer.concat(chunks.map(chunk => chunk.data));
        assert.equal(bytes.length, row.bytes);
        assert.equal(sha(bytes), row.digest);
        if (row.path === path) assert.equal(bytes.toString(), content);
        else assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3');
      }
    } finally { db.close(); }
  }

  mkdirSync(scratch, { mode: 0o700 });
  const recipient = certificate('recipient');
  const first = await enroll(source);
  origin = await start(source);
  await api(null, '/health', undefined, 401);
  assert.equal((await api(first, '/health')).scheduler, true);
  assert.equal((await api(first, '/session')).deviceId, first.id);
  const room = await api(first, '/rooms', { name: 'Synthetic recovery' }, 201);
  const base = '/rooms/' + room.id;
  const thread = await api(first, base + '/threads', { title: 'Preserve one result' }, 201);
  const agent = await api(first, base + '/agents', { modelId: 'mock-alpha', label: 'Reviewer' }, 201);
  const request = { requestKey: randomUUID(), mode: 'manual', prompt: 'Save one result [tool:write]',
    participants: [{ agentId: agent.id, expectedMockVersion: agent.version }], limits: { maxInvocations: 2, maxRetries: 0 } };
  const runs = '/threads/' + thread.id + '/runs';
  const run = await api(first, runs, request, 201);
  const state = '/state?roomId=' + room.id + '&threadId=' + thread.id;
  const pending = await until(first, state, s => s.approvals[0]?.state === 'pending');
  const action = pending.approvals[0];
  const content = 'Deterministic approved mock result.';
  const path = 'workspaces/' + room.id + '/mock-result.txt';
  assert.equal(action.tool, 'workspace.write_file');
  assert.deepEqual(action.args, { path: 'mock-result.txt', content });
  assert.equal(existsSync(join(source, path)), false);
  const review = '/approvals/' + action.id;
  const decision = { decision: 'approve', digest: action.digest };
  assert.equal((await api(first, review, decision)).state, 'executed');
  const before = await until(first, state, s => s.runs[0]?.state === 'completed');
  assert.equal(before.runs[0].invocations, 2);
  assert.equal(before.usage.length, 2);
  assert.equal(before.artifacts.length, 1);
  assert.equal(readFileSync(join(source, path), 'utf8'), content);
  await stop();

  const capture = backup('capture-with-files', source, scratch, recipient.cert, archive);
  assert.deepEqual(readdirSync(scratch), []);
  assert.deepEqual(readdirSync(archive), ['agency-with-files.cms']);
  const cms = join(archive, 'agency-with-files.cms');
  const sealed = readFileSync(cms);
  assert.equal(capture.sha256, sha(sealed));
  assert.equal(capture.agencyId, owner.id);
  assert.equal(capture.epoch, owner.epoch);
  assert.equal(capture.workspaceFiles, 1);
  assert.equal(capture.workspaceBytes, Buffer.byteLength(content));
  assert.ok(!sealed.includes(content) && !sealed.includes(path));
  inspect(cms, recipient, path, content);
  const restore = backup('restore-with-files', cms, capture.sha256, recipient.cert, recipient.key,
    owner.id, owner.epoch, target);
  assert.equal(restore.agencyId, owner.id);
  assert.equal(restore.previousEpoch, owner.epoch);
  assert.notEqual(restore.epoch, owner.epoch);
  assert.equal(restore.workspaceFiles, capture.workspaceFiles);
  assert.equal(restore.workspaceBytes, capture.workspaceBytes);
  const file = join(target, path);
  assert.equal(readFileSync(file, 'utf8'), content);
  const stamp = () => {
    const info = statSync(file, { bigint: true });
    return [info.ino, info.mtimeNs, info.ctimeNs];
  };
  const restored = stamp();
  const second = await enroll(target);
  assert.equal(second.epoch, restore.epoch);
  assert.notEqual(first.id, second.id);
  const initialCalls = introspections();
  assert.ok(initialCalls > 0);
  origin = await start(target);
  assert.ok(active(first));
  await api(first, '/session', undefined, 401);
  assert.equal((await api(second, '/session')).deviceId, second.id);
  await api({ ...second, epoch: first.epoch }, state, undefined, 409);
  assert.equal((await api(second, '/health')).scheduler, true);
  const verify = async () => {
    const after = await api(second, state);
    for (const field of ['rooms', 'threads', 'agents', 'messages', 'usage', 'runs', 'artifacts', 'jobs', 'approvals']) {
      assert.deepEqual(after[field], before[field], field);
    }
    assert.deepEqual(stamp(), restored);
    assert.equal(readFileSync(file, 'utf8'), content);
  };
  await verify();
  assert.equal((await api(second, runs, request, 201)).id, run.id);
  await api(second, review, decision, 409);
  await delay(500);
  await verify();
  assert.ok(introspections() > initialCalls);
  await stop();
  return { platform: process.platform, node: process.version, scope: 'loopback OIDC server, synthetic HTTPS issuer, mock model',
    anonymousStatus: 401, oldDeviceStatus: 401, staleEpochStatus: 409, replayedApprovalStatus: 409,
    epochRotated: true, replacementGrantVerified: true, independentInventoryCheck: true, introspections: introspections(),
    workspaceFiles: capture.workspaceFiles, workspaceBytes: capture.workspaceBytes, ciphertextSha256: capture.sha256,
    historyPreserved: true, unchangedFile: true, originalInvocations: before.runs[0].invocations, extraInvocations: 0 };
}

console.log(JSON.stringify(await withTestAgency(rehearse)));
