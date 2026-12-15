// node --import tsx scripts/benchmark-runtime.mjs
// In-memory SQLite, no network listener, outbound inference or tool calls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server/app.ts';
import { Engine } from '../server/orchestration.ts';

const { app, store, communications, engine, registry, broker } = await createApp({
  dbPath: ':memory:', startScheduler: false, workspaceRoot: '.cache/benchmark-tools',
});
const prepare = store.db.prepare.bind(store.db);
let statements = 0;
store.db.prepare = sql => { statements++; return prepare(sql); };

async function sample(read) {
  const expected = await read();
  const times = [];
  for (let i = 0; i < 9; i++) {
    statements = 0;
    const start = performance.now();
    const result = await read();
    times.push(performance.now() - start);
    assert.deepEqual(result, expected);
  }
  return {
    medianMs: +times.sort((a, b) => a - b)[4].toFixed(3), prepares: statements,
    sha256: createHash('sha256').update(JSON.stringify(expected)).digest('hex'),
  };
}

try {
  // Exercise actual scheduling and context creation with a wide, shared dependency graph.
  store.put('rooms', { id: 'plan', context: '' });
  store.put('threads', { id: 'rounds', roomId: 'plan' });
  let calls = 0;
  const runner = new Engine(store, registry, broker, () => ({
    id: 'mock', async invoke({ messages }) {
      assert.equal(messages.length, 2 + 4 * Math.floor(calls / 4));
      return { text: 'Contribution ' + ++calls, toolCalls: [] };
    },
  }));
  statements = 0;
  const start = performance.now();
  const run = runner.create('rounds', {
    prompt: 'Compare results', mode: 'roundtable', requestKey: 'benchmark',
    participants: Array.from({ length: 4 }, (_, i) => ({ modelId: 'mock-alpha', label: 'Agent ' + i, role: 'review' })),
    limits: { rounds: 4, maxConcurrent: 1 },
  });
  while (runner.active.size && performance.now() - start < 30000) await delay(1);
  const roundtable = { ms: +(performance.now() - start).toFixed(3), prepares: statements, calls };
  assert.equal(store.require('runs', run.id).state, 'completed');
  assert.equal(calls, 16);
  await runner.stop();

  // A small room interleaved with a larger one. Keep inputs and readback digests stable.
  const agentId = '00000000-0000-4000-8000-000000000001';
  store.tx(() => {
    for (const id of ['small', 'large']) store.put('rooms', { id, context: '' });
    store.put('agents', { id: agentId, roomId: 'small' });
    for (let i = 0; i < 400; i++) {
      const roomId = i % 10 ? 'large' : 'small';
      const runId = 'run' + i;
      store.put('runs', { id: runId, roomId, state: 'completed', models: [registry.get('mock-alpha')] });
      for (let j = 0; j < 3; j++) store.put('jobs', { id: runId + '-' + j, runId, state: 'completed' });
    }
    for (let i = 0; i < 1200; i++) {
      const roomId = i % 2 ? 'large' : 'small';
      const id = 'note' + i;
      store.put('communications', { id, roomId, sender: { kind: 'human' }, body: 'note' });
      store.put('deliveries', { id, roomId, communicationId: id, agentId: i % 4 === 0 ? agentId : 'other' });
    }
  });
  const inbox = await sample(() => {
    const page = communications.list('small', agentId, 'inbox', 0, 100);
    assert.equal(page.items.length, 100);
    return page;
  });
  // Attach settled tasks to the first page. Reading them must not trigger recovery writes.
  store.tx(() => {
    for (let i = 0; i < 100; i++) {
      const id = 'note' + i * 4, taskId = 'task' + i, runId = 'work' + i;
      const roomId = 'small', state = 'completed';
      store.put('runs', { id: runId, roomId, state });
      store.put('agent_tasks', { id: taskId, deliveryId: id, communicationId: id, roomId, runId, agentId, state, responseCommunicationId: 'result' + i });
      store.put('deliveries', { ...store.require('deliveries', id), taskId });
    }
  });
  const cursor = store.cursor();
  const tasks = await sample(() => {
    const page = communications.list('small', agentId, 'inbox', 0, 100);
    assert.equal(page.items.flatMap(i => i.tasks).length, 100);
    return page;
  });
  assert.equal(store.cursor(), cursor);
  const state = await sample(async () => {
    const response = await app.inject('/api/state?roomId=small');
    assert.equal(response.statusCode, 200);
    const { runs, jobs } = response.json();
    assert.equal(runs.length, 140);
    assert.equal(jobs.length, 120);
    return { runs, jobs };
  });
  let idleScans = 0;
  const tick = engine.tick.bind(engine);
  engine.tick = () => { idleScans++; tick(); };
  engine.start();
  idleScans = 0;
  await delay(360);
  console.log(JSON.stringify({ node: process.version, inbox, tasks, state, roundtable, idleScans }, null, 2));
} finally {
  await app.close();
}
