// Run from a compiled checkout or an extracted release with production dependencies.
// Snapshot after a decision commits but before its tool executes, with a second job streaming.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const runtime = module => import(pathToFileURL(resolve('dist/server', module + '.js')).href);
const { Engine } = await runtime('orchestration');
const { Registry } = await runtime('registry');
const { Store } = await runtime('storage');
const { ToolBroker } = await runtime('tools');
const { mock } = await runtime('providers/mock');
const { bootstrapOwner, enrollOperatorDevice } = await runtime('security');

async function settle(engine) {
  const deadline = Date.now() + 10000;
  while (engine.active.size) {
    assert.ok(Date.now() < deadline, 'Mock scheduler did not settle');
    await delay(10);
  }
}

async function verify(root) {
  const source = join(root, 'source'), copy = join(root, 'staged');
  mkdirSync(source);
  mkdirSync(copy);
  const target = join(copy, 'forum.sqlite');
  const store = new Store(join(source, 'forum.sqlite'));
  const registry = new Registry(store);
  const broker = new ToolBroker(store, join(source, 'workspaces'));
  const gate = Promise.withResolvers();
  const engine = new Engine(store, registry, broker, () => ({ id: 'mock', async invoke(request) {
    if (request.metadata.participantId === 'stream') {
      request.onDelta('Partial before capture');
      await gate.promise;
    }
    return mock.invoke(request);
  }}));
  const createdAt = new Date().toISOString(), roomId = randomUUID(), threadId = randomUUID();
  const workspace = directory => join(directory, 'workspaces', roomId, 'mock-result.txt');
  const submit = id => ({requestKey: randomUUID(), mode: 'manual', prompt: id === 'stream' ? 'Continue' : '[tool:write]',
    participants: [{id, modelId: 'mock-alpha', label: id, role: 'Worker'}]});
  const write = submit('writer'), stream = submit('stream');
  let owner, writer, live, reserved;
  try {
    owner = bootstrapOwner(store, {issuer: 'https://synthetic.invalid/realms/test', subject: randomUUID()});
    const grant = enrollOperatorDevice(store, {clientId: 'polyloquy-device-' + randomUUID(), label: 'Synthetic'});
    store.put('rooms', {id: roomId, name: 'Test', context: '', createdAt});
    store.put('threads', {id: threadId, roomId, title: 'Test', createdAt});
    registry.save({...registry.get('mock-alpha'), pricing: {inputPerMillion: 1, outputPerMillion: 2}});
    writer = engine.create(threadId, write);
    await settle(engine);
    assert.equal(store.require('runs', writer.id).state, 'waiting_approval');
    live = engine.create(threadId, stream);
    reserved = live.reservedUsd;
    assert.ok(reserved > 0 && live.state === 'running');
    const action = store.list('approvals')[0];
    // The committed security event is synchronous, before the filesystem boundary.
    let copied = false;
    store.events.on('event', event => {
      if (event.type !== 'security.approval_decided') return;
      if (existsSync(workspace(source))) return;
      store.db.prepare('VACUUM INTO ?').run(target);
      copied = true;
    });
    const decision = broker.decide(action.id, 'approve', {digest: action.digest, actor: {
      agencyId: owner.id, accountId: owner.accountId, workspaceId: owner.workspaceId, subject: owner.subject, deviceId: grant.id
    }});
    assert.ok(copied, 'Expected the committed decision before any filesystem effect');
    assert.equal(decision.state, 'executed');
    assert.equal(readFileSync(workspace(source), 'utf8'), action.args.content);
    gate.resolve();
    engine.tick();
    await settle(engine);
    assert.deepEqual(store.list('runs').map(r => r.state), ['completed', 'completed']);
  } finally { gate.resolve(); await engine.stop(); store.close(); }

  const intent = join(root, 'guard.json');
  writeFileSync(intent, JSON.stringify({expectedAgencyId: owner.id, expectedEpoch: owner.epoch, confirmRevokeAll: true}), {flag: 'wx'});
  const env = {FORUM_DATA_DIR: copy};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMPDIR', 'TMP', 'PATH']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const rotated = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=128', 'dist/server/operator.js', 'reset-epoch', intent],
    {env, windowsHide: true, timeout: 15000, encoding: 'utf8'}));
  assert.notEqual(rotated.epoch, owner.epoch);
  let calls = 0, accounting;
  for (let i = 0; i < 2; i++) {
    const db = new Store(target);
    const restored = new Engine(db, new Registry(db), new ToolBroker(db, join(copy, 'workspaces')),
      () => ({ id: 'mock', invoke(request) { calls++; return mock.invoke(request); }}));
    try {
      const before = db.list('runs');
      assert.deepEqual(before.map(r => r.state), ['interrupted', 'interrupted']);
      if (!i) {
        assert.equal(db.list('approvals')[0].state, 'approved');
        assert.equal(db.list('jobs', {runId: live.id})[0].state, 'running');
      }
      restored.start();
      assert.equal(restored.create(threadId, write).id, writer.id);
      assert.equal(restored.create(threadId, stream).id, live.id);
      restored.tick();
      await delay(150);
      assert.equal(calls, 0);
      const action = db.list('approvals')[0];
      assert.equal(action.state, 'denied');
      assert.match(action.result, /outcome uncertain/);
      assert.throws(() => restored.broker.decide(action.id, 'approve'), /already decided/);
      assert.equal(existsSync(workspace(copy)), false);
      const partial = db.list('messages', {runId: live.id}).find(m => m.origin === 'agent');
      assert.equal(partial.content, 'Partial before capture');
      assert.equal(partial.status, 'interrupted');
      const run = db.require('runs', live.id);
      assert.equal(run.reservedUsd, 0);
      assert.equal(run.spentUsd, reserved);
      const usage = db.list('usage', {runId: live.id});
      assert.equal(usage.length, 1);
      assert.equal(usage[0].estimated, true);
      assert.equal(usage[0].costUsd, reserved);
      if (i) assert.deepEqual(usage, accounting);
      accounting = usage;
      assert.deepEqual(db.list('runs').map(r => [r.state, r.invocations]), [['interrupted', 1], ['interrupted', 1]]);
      assert.equal(db.list('usage').length, 2);
      assert.equal(db.list('artifacts').length, 0);
    } finally { await restored.stop(); db.close(); }
  }
  return {platform: process.platform, node: process.version, provider: 'mock', sourceCompleted: 2,
    sourceWrite: true, restoredWrite: false, restoredStarts: 2, submissionsReplayed: 4,
    restoredInvocations: calls, partialPreserved: true, estimatedCharges: accounting.length, syntheticReservation: reserved};
}

const root = mkdtempSync(join(resolve(tmpdir()), 'polyloquy-recovery-'));
let receipt;
try { receipt = await verify(root); }
finally {
  assert.equal(dirname(root), resolve(tmpdir()));
  assert.match(basename(root), /^polyloquy-recovery-[A-Za-z0-9]{6}$/);
  rmSync(root, { recursive: true, maxRetries: 3 });
}
console.log(JSON.stringify(receipt));
