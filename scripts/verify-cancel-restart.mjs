// Run from a built checkout or verified extracted package with production dependencies.
// The child exits after commit, before the provider's rejection can run as a microtask.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const { createApp } = await import(pathToFileURL(resolve('dist/server/app.js')).href);
const child = process.argv[2] === '--fixture';
const directory = child ? process.argv[3] : resolve(mkdtempSync(resolve(tmpdir(), 'polyloquy-cancel-')), 'fixture');
const dbPath = resolve(directory, 'forum.sqlite');
const options = { dbPath, workspaceRoot: resolve(directory, 'workspaces') };
const inputPath = resolve(directory, 'request.json');

if (child) {
  assert.ok(process.send, 'The fixture is only for the forked test process');
  mkdirSync(directory);
  const { app, registry, engine } = await createApp(options);
  async function post(url, payload) {
    const reply = await app.inject({ method: 'POST', url, payload });
    assert.equal(reply.statusCode, 201, url);
    return reply.json();
  }
  const model = registry.get('mock-alpha');
  assert.equal(model.provider, 'mock');
  registry.save({ ...model, latencyMs: 2000, pricing: { inputPerMillion: 1, outputPerMillion: 1 } });
  const room = await post('/api/rooms', { name: 'Cancel fixture' });
  const base = '/api/rooms/' + room.id;
  const thread = await post(base + '/threads', { title: 'Cancel during a group run' });
  const participants = [];
  for (const label of ['Reviewer', 'Analyst']) {
    const agent = await post(base + '/agents', { label, modelId: model.id });
    participants.push({ agentId: agent.id, expectedMockVersion: agent.version });
  }
  const input = {
    prompt: 'Check once', mode: 'roundtable', participants, requestKey: randomUUID(),
    limits: { maxConcurrent: 1, maxRetries: 0, maxInvocations: 4, rounds: 2 },
  };
  writeFileSync(inputPath, JSON.stringify({ input, thread }), { flag: 'wx' });
  const run = engine.create(thread.id, input);
  assert.equal(run.state, 'running');
  assert.equal(run.invocations, 1);
  assert.equal(engine.control(run.id, 'cancel').state, 'cancelled');
  process.exit(73);
}

console.error('Synthetic cancellation evidence retained in ' + directory);
// Software CPU emulation can spend the default fixture budget loading Node.
const fixtureMs = process.argv[2] === '--emulated' ? 75000 : 15000;
const launched = Date.now();
const worker = fork(new URL(import.meta.url), ['--fixture', directory], {
  windowsHide: true, execArgv: ['--max-old-space-size=128'], timeout: fixtureMs,
});
const [exitCode, signal] = await once(worker, 'exit');
console.error(JSON.stringify({ fixtureMs, elapsedMs: Date.now() - launched, exitCode, signal }));
assert.equal(exitCode, 73, 'Child did not reach the cancellation boundary');
const { input, thread } = JSON.parse(readFileSync(inputPath, 'utf8'));
const db = new DatabaseSync(dbPath, { readOnly: true });
let cancelled;
try {
  cancelled = JSON.parse(db.prepare('SELECT data FROM runs').get().data);
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.reservedUsd > 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM usage').get().n, 0);
} finally {
  db.close();
}
let receipt;
for (let restart = 1; restart <= 2; restart++) {
  const { app, store, engine } = await createApp(options);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/threads/' + thread.id + '/runs', payload: input,
    });
    assert.equal(response.statusCode, 201);
    const saved = response.json();
    assert.equal(saved.id, cancelled.id);
    assert.equal(saved.state, 'cancelled');
    assert.equal(saved.reservedUsd, 0);
    assert.equal(saved.spentUsd, cancelled.reservedUsd);
    assert.equal(saved.invocations, 1);
    assert.equal(engine.active.size, 0);
    assert.equal(store.list('runs').length, 1);
    assert.equal(store.list('requests').length, 1);
    assert.equal(store.list('artifacts').length, 0);
    const jobs = store.list('jobs');
    assert.equal(jobs.length, 4);
    assert.ok(jobs.every(j => j.state === 'cancelled'));
    assert.equal(jobs.reduce((total, j) => total + j.attempts, 0), 1);
    const usage = store.list('usage');
    assert.equal(usage.length, 1);
    assert.equal(usage[0].estimated, true);
    assert.equal(usage[0].costUsd, cancelled.reservedUsd);
    const current = { usageId: usage[0].id, cursor: store.cursor() };
    if (receipt) assert.deepEqual(current, receipt);
    receipt = current;
  } finally {
    await app.close();
  }
}
console.log(JSON.stringify({
  restarts: 2, retriesOfSameKey: 2, cancelledJobs: 4, invocations: 1, estimatedUsageRows: 1,
  originalReservationUsd: cancelled.reservedUsd, outstandingUsd: 0, artifacts: 0, ...receipt,
}));
