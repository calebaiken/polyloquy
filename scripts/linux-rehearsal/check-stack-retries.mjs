// Only for the isolated two-task HTTPS rehearsal. The host has already
// checked the stopped volume, the event history and the guest's receipt.
import assert from 'node:assert/strict';
import { constants, copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Communications } from '../../dist/server/communications.js';
import { Engine } from '../../dist/server/orchestration.js';
import { Registry } from '../../dist/server/registry.js';
import { DomainError, Store } from '../../dist/server/storage.js';
import { ToolBroker } from '../../dist/server/tools.js';

async function verify(directory, receipt) {
  const fresh = join(directory, 'retry-copy.sqlite');
  copyFileSync(join(directory, 'forum.sqlite'), fresh, constants.COPYFILE_EXCL);
  const store = new Store(fresh);
  let engine;
  let attempts = 0;
  try {
    const tasks = store.list('agent_tasks');
    const requests = store.list('requests');
    const [agent] = store.list('agents');
    const registry = new Registry(store);
    assert.equal(registry.get(agent.modelId).provider, 'mock');
    assert.equal(tasks.length, 2);
    assert.equal(requests.length, 4);
    assert.deepEqual(tasks.map(t => t.id), [receipt.task, receipt.interrupted.task]);
    assert.deepEqual(tasks.map(t => t.state), ['completed', 'interrupted']);
    assert.equal(store.schedulableRuns().length, 0);
    assert.equal(store.list('approvals').length, 0);
    const writes = () => store.db.prepare('SELECT total_changes() AS n').get().n;
    const initial = writes();
    const broker = new ToolBroker(store, join(directory, 'scratch-tools'));
    engine = new Engine(store, registry, broker, () => {
      attempts++;
      throw new Error('No provider may run during a retry');
    });
    const inbox = new Communications(store, engine);
    engine.start();
    const conflict = e => e instanceof DomainError && e.statusCode === 409;
    for (const task of tasks) {
      const { roomId, threadId, deliveryId, communicationId } = task;
      const message = store.require('communications', communicationId);
      const sendKey = requests.find(r => r.communicationId === communicationId);
      const prefix = 'communication:' + roomId + ':';
      assert.ok(sendKey?.id.startsWith(prefix) && sendKey.roomId === receipt.room);
      const send = { requestKey: sendKey.id.slice(prefix.length), threadId, kind: 'work_request',
        body: message.body, mentions: [{ kind: 'agent', agentId: agent.id }] };
      const activate = { expectedAgentVersion: agent.version };
      const run = store.require('runs', task.runId);
      assert.equal(run.requestKey, 'inbox-task:' + task.id);
      const input = { prompt: message.body, mode: 'manual', participants: [{ agentId: agent.id }],
        requestKey: run.requestKey, limits: run.limits };
      assert.deepEqual(inbox.send(roomId, send), message);
      assert.deepEqual(inbox.activate(roomId, deliveryId, activate), task);
      assert.deepEqual(engine.create(threadId, input), run);
      assert.throws(() => inbox.send(roomId, { ...send, body: 'different request' }), conflict);
      assert.throws(() => inbox.activate(roomId, deliveryId, { expectedAgentVersion: agent.version + 1 }), conflict);
      assert.throws(() => engine.create(threadId, { ...input, prompt: 'different request' }), conflict);
    }
    await engine.stop();
    engine = undefined;
    assert.equal(attempts, 0);
    assert.equal(writes(), initial);
    return { sameResults: 6, conflicts: 6, providerAttempts: attempts, changedRows: writes() - initial };
  } finally {
    await engine?.stop();
    store.close();
  }
}

try {
  assert.equal(process.argv.length, 3);
  console.log(JSON.stringify(await verify(process.argv[2], JSON.parse(readFileSync(0, 'utf8')))));
} catch (error) {
  // Do not emit assertion bodies, request keys or synthetic profile data.
  console.error('Stopped test database failed the inbox retry check');
  process.exitCode = error instanceof DomainError && error.statusCode === 409 ? 3 : 1;
}
