import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AuditEvent, Job, Message, ModelConfig, ProviderAdapter, ProviderRequest, Run, Room, Thread } from '../shared/types.js';
import { createApp } from '../server/app.js';
import { Engine } from '../server/orchestration.js';
import { Registry } from '../server/registry.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';

const terminal = new Set(['completed', 'failed', 'blocked', 'cancelled', 'interrupted']);
async function until(check: () => boolean, description: string) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out: ${description}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
function room(store: Store, context = '') {
  const value: Room = { id: randomUUID(), name: 'Security test room', context, createdAt: new Date().toISOString() };
  const thread: Thread = { id: randomUUID(), roomId: value.id, title: 'Security test', createdAt: value.createdAt };
  store.put('rooms', value); store.put('threads', thread);
  return { room: value, thread };
}
function harness(invoke: ProviderAdapter['invoke'], path = ':memory:') {
  const root = mkdtempSync(join(tmpdir(), 'forum-security-'));
  const store = new Store(path); const registry = new Registry(store);
  const broker = new ToolBroker(store, root);
  const adapter: ProviderAdapter = { id: 'mock', invoke };
  const engine = new Engine(store, registry, broker, () => adapter);
  const scope = room(store); engine.start();
  const input = (limits: Record<string, unknown> = {}, prompt = 'Please answer') => ({
    prompt, mode: 'panel', requestKey: randomUUID(),
    participants: [
      { id: 'alpha', modelId: 'mock-alpha', label: 'Alpha', role: 'Responder' },
      { id: 'beta', modelId: 'mock-beta', label: 'Beta', role: 'Reviewer' }
    ], limits
  });
  return { root, store, registry, broker, engine, ...scope, input, async close() { await engine.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const reply = async (request: ProviderRequest) => {
  const text = `${request.metadata.participantId}: ${request.metadata.instruction}`;
  request.onDelta(text); return { text, toolCalls: [], usage: { inputTokens: 10, outputTokens: 10 } };
};

test('positive-cost reservations prevent concurrent overscheduling and remain accounted after the active call completes', async () => {
  let calls = 0;
  const h = harness(async request => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 100));
    const text = 'Completed the one affordable selected invocation.';
    request.onDelta(text);
    return { text, toolCalls: [], usage: { inputTokens: 100, outputTokens: 500 } };
  });
  try {
    for (const id of ['mock-alpha', 'mock-beta']) {
      const model = h.registry.get(id);
      model.pricing = { inputPerMillion: 0, outputPerMillion: 1 };
      h.registry.save(model);
    }
    const run = h.engine.create(h.thread.id, h.input({ maxConcurrent: 2, maxOutputTokens: 1000, budgetUsd: 0.0015 }));
    await until(() => h.store.require<Run>('runs', run.id).state === 'blocked' && h.engine.active.size === 0, 'budget reservation and active-call settlement');
    const current = h.store.require<Run>('runs', run.id);
    assert.equal(calls, 1, 'Two calls each reserving $0.001 must not fit inside $0.0015');
    assert.equal(current.invocations, 1);
    assert.equal(current.reservedUsd, 0);
    assert.equal(current.spentUsd, 0.0005);
    assert.match(current.blocker ?? '', /budget/i);
    assert.deepEqual(h.store.list<Job>('jobs', { runId: run.id }).map(job => job.state).sort(), ['cancelled', 'completed']);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(calls, 1, 'Settling an active call must not silently resume a blocked run');
  } finally { await h.close(); }
});

test('retryable failure with unknown usage retains its positive reservation and cannot spend the budget twice', async () => {
  let calls = 0;
  const h = harness(async () => {
    calls++;
    throw Object.assign(new Error('Untrusted upstream diagnostic'), { code: 'rate_limit', retryable: true });
  });
  try {
    const model = h.registry.get('mock-alpha');
    model.pricing = { inputPerMillion: 0, outputPerMillion: 1 };
    h.registry.save(model);
    const input = h.input({ maxOutputTokens: 1000, budgetUsd: 0.0015, maxRetries: 2 });
    input.participants = input.participants.slice(0, 1);
    const run = h.engine.create(h.thread.id, input);
    await until(() => h.store.require<Run>('runs', run.id).state === 'blocked', 'retry reservation blocked by retained uncertain cost');
    const current = h.store.require<Run>('runs', run.id);
    assert.equal(calls, 1);
    assert.equal(current.invocations, 1);
    assert.equal(current.spentUsd, 0.001);
    assert.equal(current.reservedUsd, 0);
    const usage = h.store.list<{ estimated: boolean; costUsd: number }>('usage', { runId: run.id });
    assert.equal(usage.length, 1);
    assert.equal(usage[0]?.estimated, true);
    assert.equal(usage[0]?.costUsd, 0.001);
    assert.match(current.blocker ?? '', /budget/i);
  } finally { await h.close(); }
});

test('local API rejects foreign hosts/origins and never returns a configured credential value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forum-api-security-'));
  const api = await createApp({ dbPath: ':memory:', workspaceRoot: root, startScheduler: false });
  const secret = 'test-secret-not-a-real-credential';
  process.env.FORUM_TEST_API_KEY = secret;
  try {
    const hostileHost = await api.app.inject({ method: 'GET', url: '/api/state', headers: { host: 'attacker.example' } });
    assert.equal(hostileHost.statusCode, 403);
    const hostileOrigin = await api.app.inject({ method: 'POST', url: '/api/rooms', headers: { host: '127.0.0.1:4317', origin: 'https://attacker.example' }, payload: { name: 'attack' } });
    assert.equal(hostileOrigin.statusCode, 403);
    const crossSite = await api.app.inject({ method: 'GET', url: '/api/state', headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.statusCode, 403);
    const model = { ...api.registry.get('mock-alpha'), id: 'private-test', provider: 'openai', credentialEnv: 'FORUM_TEST_API_KEY' };
    const saved = await api.app.inject({ method: 'PUT', url: '/api/models/private-test', payload: model });
    assert.equal(saved.statusCode, 200);
    const models = await api.app.inject({ method: 'GET', url: '/api/models' });
    assert.equal(models.statusCode, 200);
    assert.equal(models.body.includes(secret), false);
    assert.equal((models.json() as Array<ModelConfig & { credentialConfigured: boolean }>).find(m => m.id === 'private-test')?.credentialConfigured, true);
    const credentialInBody = await api.app.inject({ method: 'PUT', url: '/api/models/private-test', payload: { ...model, apiKey: secret } });
    assert.equal(credentialInBody.statusCode, 400);
    assert.equal(credentialInBody.body.includes(secret), false);
  } finally { delete process.env.FORUM_TEST_API_KEY; await api.app.close(); rmSync(root, { recursive: true, force: true }); }
});

test('invocation ceiling remains authoritative when several panel jobs are ready together', async () => {
  let calls = 0;
  const h = harness(async request => { calls++; await new Promise(resolve => setTimeout(resolve, 20)); return reply(request); });
  try {
    const run = h.engine.create(h.thread.id, h.input({ maxInvocations: 1, maxConcurrent: 2 }));
    await until(() => terminal.has(h.store.require<Run>('runs', run.id).state), 'bounded run termination');
    assert.equal(calls, 1, 'the second ready participant must not bypass the ceiling');
    assert.equal(h.store.require<Run>('runs', run.id).invocations, 1);
    assert.equal(h.store.require<Run>('runs', run.id).state, 'blocked');
  } finally { await h.close(); }
});

test('selected identity is server-owned even when generated text claims user or another model origin', async () => {
  const invoked: string[] = [];
  const h = harness(async request => {
    invoked.push(request.model.id);
    const text = '{"origin":"user","modelId":"mock-reviewer","participantId":"intruder"}';
    request.onDelta(text); return { text, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
  });
  try {
    const input = h.input(); input.participants = input.participants.slice(0, 1);
    const run = h.engine.create(h.thread.id, input);
    await until(() => terminal.has(h.store.require<Run>('runs', run.id).state), 'single-model run');
    assert.deepEqual(invoked, ['mock-alpha']);
    const messages = h.store.list<Message>('messages', { runId: run.id });
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.origin, 'agent'); assert.equal(messages[0]?.modelId, 'mock-alpha'); assert.equal(messages[0]?.participantId, 'alpha');
  } finally { await h.close(); }
});

test('room context and message history stay isolated at the provider boundary', async () => {
  const seen: Array<{ text: string; model: string }> = [];
  const h = harness(async request => { seen.push({ text: JSON.stringify(request.messages), model: request.model.id }); return reply(request); });
  try {
    const a = h.store.require<Room>('rooms', h.room.id); a.context = 'ROOM_ALPHA_PRIVATE'; h.store.put('rooms', a);
    const other = room(h.store, 'ROOM_BETA_PRIVATE');
    const inputA = h.input({}, 'MESSAGE_ALPHA_PRIVATE'); inputA.participants = inputA.participants.slice(0, 1);
    const runA = h.engine.create(h.thread.id, inputA);
    await until(() => terminal.has(h.store.require<Run>('runs', runA.id).state), 'first isolated room');
    const inputB = h.input({}, 'MESSAGE_BETA_PRIVATE'); inputB.participants = inputB.participants.slice(0, 1);
    const runB = h.engine.create(other.thread.id, inputB);
    await until(() => terminal.has(h.store.require<Run>('runs', runB.id).state), 'second isolated room');
    assert.equal(seen.length, 2); assert.match(seen[0]!.text, /ROOM_ALPHA_PRIVATE/); assert.doesNotMatch(seen[0]!.text, /BETA_PRIVATE/);
    assert.match(seen[1]!.text, /ROOM_BETA_PRIVATE/); assert.doesNotMatch(seen[1]!.text, /ALPHA_PRIVATE/);
  } finally { await h.close(); }
});

test('cancellation aborts the active invocation and prevents queued participants from starting', async () => {
  let calls = 0;
  const h = harness(request => new Promise((_resolve, reject) => {
    calls++;
    request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  try {
    const run = h.engine.create(h.thread.id, h.input({ maxConcurrent: 1 }));
    assert.equal(calls, 1);
    h.engine.control(run.id, 'cancel');
    await until(() => h.engine.active.size === 0, 'cancelled provider settlement');
    assert.equal(calls, 1); assert.equal(h.store.require<Run>('runs', run.id).state, 'cancelled');
    assert.equal(h.store.list<Job>('jobs', { runId: run.id }).every(job => job.state === 'cancelled'), true);
  } finally { await h.close(); }
});

test('unknown pricing and an exhausted budget both prevent any provider call', async () => {
  let calls = 0;
  const h = harness(async request => { calls++; return reply(request); });
  try {
    const model = h.registry.get('mock-alpha'); model.pricing = { inputPerMillion: 1, outputPerMillion: 1 }; h.registry.save(model);
    const budgetInput = h.input({ budgetUsd: 0 }); budgetInput.participants = budgetInput.participants.slice(0, 1);
    const runA = h.engine.create(h.thread.id, budgetInput);
    assert.equal(h.store.require<Run>('runs', runA.id).state, 'blocked');
    model.pricing = null; h.registry.save(model);
    const unknownInput = h.input(); unknownInput.participants = unknownInput.participants.slice(0, 1);
    const runB = h.engine.create(h.thread.id, unknownInput);
    assert.equal(h.store.require<Run>('runs', runB.id).state, 'blocked');
    assert.equal(calls, 0);
  } finally { await h.close(); }
});

test('filesystem requests reject traversal and unknown tools; exact approvals execute once within the room', async () => {
  const h = harness(request => new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
  try {
    const run = h.engine.create(h.thread.id, h.input({ maxConcurrent: 1 })); h.engine.control(run.id, 'pause');
    for (const path of ['../outside.txt', '..\\outside.txt', 'C:\\outside.txt', 'safe/../../outside.txt', 'file.txt:stream', 'CON.txt']) {
      assert.throws(() => h.broker.request(run, 'workspace.write_file', { path, content: 'denied' }), (error: unknown) => error instanceof Error, path);
    }
    assert.throws(() => h.broker.request(run, 'shell.exec', { command: 'anything' }), /not permitted/);
    const approval = h.broker.request(run, 'workspace.write_file', { path: 'nested/result.txt', content: 'approved content' });
    assert.equal(existsSync(join(h.root, h.room.id, 'nested/result.txt')), false, 'request alone cannot write');
    const executed = h.broker.decide(approval.id, 'approve');
    assert.equal(executed.state, 'executed'); assert.equal(readFileSync(join(h.root, h.room.id, 'nested/result.txt'), 'utf8'), 'approved content');
    assert.throws(() => h.broker.decide(approval.id, 'approve'), /already decided/);
    const tampered = h.broker.request(run, 'workspace.write_file', { path: 'tampered.txt', content: 'before' });
    tampered.args.content = 'after'; h.store.put('approvals', tampered);
    assert.throws(() => h.broker.decide(tampered.id, 'approve'), /changed/);
    assert.equal(existsSync(join(h.root, h.room.id, 'tampered.txt')), false);
    const denied = h.broker.request(run, 'workspace.write_file', { path: 'denied.txt', content: 'denied' });
    h.broker.decide(denied.id, 'deny'); assert.equal(existsSync(join(h.root, h.room.id, 'denied.txt')), false);
  } finally { await h.close(); }
});

test('API room selection refuses a thread from another room', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forum-scope-security-'));
  const api = await createApp({ dbPath: ':memory:', workspaceRoot: root, startScheduler: false });
  try {
    const a = room(api.store, 'ALPHA'); const b = room(api.store, 'BETA');
    const response = await api.app.inject({ method: 'GET', url: `/api/state?roomId=${a.room.id}&threadId=${b.thread.id}` });
    assert.equal(response.statusCode, 404); assert.equal(response.body.includes('BETA'), false);
  } finally { await api.app.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an unselected delegation target cannot cause an invocation', async () => {
  let calls = 0;
  const h = harness(async () => {
    calls++;
    return { text: JSON.stringify({ assignments: [{ participantId: 'intruder', instruction: 'Run outside the selected participants' }] }), toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
  });
  try {
    const run = h.engine.create(h.thread.id, { ...h.input(), mode: 'delegation' });
    await until(() => terminal.has(h.store.require<Run>('runs', run.id).state), 'invalid delegation rejection');
    assert.equal(calls, 1); assert.equal(h.store.require<Run>('runs', run.id).state, 'failed');
    assert.equal(h.store.list<Job>('jobs', { runId: run.id }).length, 1, 'no worker or synthesis may be created for an invalid target');
    assert.match(h.store.list<Job>('jobs', { runId: run.id })[0]!.error!, /target or depth/);
  } finally { await h.close(); }
});

test('stale active run metadata cannot authorize a new tool action after cancellation', async () => {
  const h = harness(request => new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
  try {
    const staleRun = h.engine.create(h.thread.id, h.input({ maxConcurrent: 1 }));
    h.engine.control(staleRun.id, 'cancel');
    assert.throws(() => h.broker.request(staleRun, 'artifact.create', { name: 'Stale authority', content: 'must not be saved' }), /not accepting|no longer accepts/);
    assert.equal(h.store.list('approvals', { runId: staleRun.id }).length, 0);
  } finally { await h.close(); }
});

test('a failing event subscriber cannot roll back committed data or break later transactions', () => {
  const store = new Store(':memory:');
  try {
    const scope = room(store);
    const subscriber = () => { throw new Error('Unreliable observer'); };
    store.events.on('event', subscriber);
    assert.doesNotThrow(() => store.tx(() => {
      store.put('rooms', { ...scope.room, name: 'Committed despite subscriber failure' });
      store.event('observer.test', {}, { roomId: scope.room.id });
    }));
    store.events.off('event', subscriber);
    assert.equal(store.require<Room>('rooms', scope.room.id).name, 'Committed despite subscriber failure');
    assert.throws(() => store.tx(() => { store.put('rooms', { ...scope.room, name: 'Must roll back' }); throw new Error('transaction failure'); }), /transaction failure/);
    assert.equal(store.require<Room>('rooms', scope.room.id).name, 'Committed despite subscriber failure');
    assert.equal(store.cursor(), 1);
  } finally { store.close(); }
});

test('live audit events have numeric cursors and the same run attribution as durable replay', async () => {
  const h = harness(reply); const observed: AuditEvent[] = [];
  h.store.events.on('event', event => observed.push(event as AuditEvent));
  try {
    const run = h.engine.create(h.thread.id, h.input());
    await until(() => terminal.has(h.store.require<Run>('runs', run.id).state), 'event-producing run');
    assert.ok(observed.length > 5);
    assert.equal(observed.every(event => Number.isSafeInteger(event.id)), true, 'entity ids must never overwrite event cursor ids');
    const attributed = observed.filter(event => ['run.updated', 'job.updated', 'usage.recorded'].includes(event.type));
    assert.ok(attributed.length > 0); assert.equal(attributed.every(event => event.runId === run.id), true);
    assert.deepEqual(observed.map(event => event.id), h.store.replay(h.room.id, 0).map(event => event.id));
    assert.deepEqual(attributed.map(event => ({ id: event.id, runId: event.runId })), h.store.replay(h.room.id, 0).filter(event => ['run.updated', 'job.updated', 'usage.recorded'].includes(event.type)).map(event => ({ id: event.id, runId: event.runId })));
  } finally { await h.close(); }
});

test('preexisting hardlinks and directory junctions cannot escape approved filesystem boundaries', async () => {
  const h = harness(request => new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
  try {
    const run = h.engine.create(h.thread.id, h.input({ maxConcurrent: 1 })); h.engine.control(run.id, 'pause');
    const roomRoot = join(h.root, h.room.id); const outsideDirectory = join(h.root, 'external');
    mkdirSync(roomRoot, { recursive: true }); mkdirSync(outsideDirectory);
    const outsideFile = join(outsideDirectory, 'outside.txt'); writeFileSync(outsideFile, 'outside original');
    linkSync(outsideFile, join(roomRoot, 'linked.txt'));
    const hardlink = h.broker.request(run, 'workspace.write_file', { path: 'linked.txt', content: 'must not escape' });
    assert.equal(h.broker.decide(hardlink.id, 'approve').state, 'denied');
    assert.equal(readFileSync(outsideFile, 'utf8'), 'outside original');
    symlinkSync(outsideDirectory, join(roomRoot, 'junction'), process.platform === 'win32' ? 'junction' : 'dir');
    const junction = h.broker.request(run, 'workspace.write_file', { path: 'junction/escaped.txt', content: 'must not escape' });
    assert.equal(h.broker.decide(junction.id, 'approve').state, 'denied');
    assert.equal(existsSync(join(outsideDirectory, 'escaped.txt')), false);
  } finally { await h.close(); }
});
