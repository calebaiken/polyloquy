import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import type { AuditEvent, Job, Participant, ProviderAdapter, ProviderRequest, ProviderResult, Room, Run, Thread } from '../shared/types.js';
import { Engine } from '../server/orchestration.js';
import { getAdapter } from '../server/providers/index.js';
import { Registry } from '../server/registry.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const terminal = new Set(['completed', 'failed', 'blocked', 'cancelled', 'interrupted']);
const instanceIds = ['lead', 'sublead', 'subsublead', 'leaf', 'side'];
const participants: Participant[] = instanceIds.map(id => ({ id, modelId: 'mock-alpha', label: id, role: 'Bounded research participant' }));
async function until(condition: () => boolean, description: string) {
  const deadline = Date.now() + 5000;
  while (!condition()) { if (Date.now() > deadline) assert.fail(`Timed out: ${description}`); await delay(10); }
}
function fixture(invoke: ProviderAdapter['invoke']) {
  const scratch = mkdtempSync(join(tmpdir(), 'forum-delegation-'));
  const store = new Store(':memory:'); const registry = new Registry(store);
  const broker = new ToolBroker(store, join(scratch, 'tools'));
  const engine = new Engine(store, registry, broker, () => ({ id: 'mock', invoke }));
  const room: Room = { id: randomUUID(), name: 'Nested delegation', context: 'Room-scoped project context', createdAt: new Date().toISOString() };
  const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Hierarchy test', createdAt: room.createdAt };
  store.put('rooms', room); store.put('threads', thread); engine.start();
  return {
    store, registry, engine, room, thread,
    create(extra: Record<string, unknown> = {}) { return engine.create(thread.id, { prompt: 'Investigate the task using bounded selected agents', mode: 'delegation', participants, limits: { maxDepth: 3 }, requestKey: randomUUID(), ...extra }); },
    async done(run: Run) { await until(() => terminal.has(store.require<Run>('runs', run.id).state), 'terminal delegation state'); return store.require<Run>('runs', run.id); },
    async close() { await engine.stop(); store.close(); assert.ok(resolve(scratch).startsWith(resolve(tmpdir()) + sep + 'forum-delegation-')); rmSync(scratch, { recursive: true, force: true }); }
  };
}
function result(request: ProviderRequest, text: string, outputTokens = 32): ProviderResult {
  request.onDelta(text); return { text, toolCalls: [], usage: { inputTokens: 32, outputTokens } };
}
function assignments(request: ProviderRequest, value: Array<{ participantId: string; instruction: string; delegate?: boolean }>): ProviderResult {
  return result(request, JSON.stringify({ assignments: value }));
}
function chainPlan(request: ProviderRequest): ProviderResult {
  const id = request.metadata.participantId;
  if (id === 'lead') return assignments(request, [{ participantId: 'sublead', instruction: 'Investigate the main branch', delegate: true }]);
  if (id === 'sublead') return assignments(request, [{ participantId: 'subsublead', instruction: 'Investigate the deepest branch', delegate: true }]);
  return assignments(request, [{ participantId: 'leaf', instruction: 'Produce concrete leaf evidence' }]);
}

test('depth-three branched delegation waits for subtree synthesis and carries evidence to each assigning lead', async () => {
  const calls: ProviderRequest[] = []; const completed: string[] = [];
  const atomicViews: boolean[] = [];
  const h = fixture(async request => {
    calls.push(request); const { participantId: id, phase } = request.metadata;
    if (phase === 'plan') {
      if (id === 'lead') return assignments(request, [{ participantId: 'sublead', instruction: 'Investigate the main branch', delegate: true }, { participantId: 'side', instruction: 'Investigate a separate side branch' }]);
      return chainPlan(request);
    }
    const context = JSON.stringify(request.messages);
    if (phase === 'worker') return result(request, id === 'leaf' ? 'LEAF_EVIDENCE_7D19' : 'SIDE_EVIDENCE_9B52');
    if (id === 'subsublead') {
      assert.match(context, /LEAF_EVIDENCE_7D19/); assert.doesNotMatch(context, /SIDE_EVIDENCE_9B52/);
      await delay(20); completed.push(id); return result(request, 'SYNTH_SUBSUBLEAD_WITH_LEAF_EVIDENCE_7D19');
    }
    if (id === 'sublead') {
      assert.ok(completed.includes('subsublead')); assert.match(context, /SYNTH_SUBSUBLEAD_WITH_LEAF_EVIDENCE_7D19/); assert.doesNotMatch(context, /SIDE_EVIDENCE_9B52/);
      completed.push(id); return result(request, 'SYNTH_SUBLEAD_WITH_LEAF_EVIDENCE_7D19');
    }
    assert.ok(completed.includes('sublead')); assert.match(context, /SYNTH_SUBLEAD_WITH_LEAF_EVIDENCE_7D19/); assert.match(context, /SIDE_EVIDENCE_9B52/);
    completed.push(id); return result(request, 'ROOT_SYNTHESIS_WITH_ALL_BRANCH_RESULTS');
  });
  h.store.events.on('event', (event: AuditEvent) => {
    if (event.type !== 'job.updated') return;
    const job = event.data as Job;
    if (job.phase === 'plan' && job.state === 'completed') {
      const jobs = h.store.list<Job>('jobs', { runId: job.runId });
      const completion = job.completionJobId ? jobs.find(candidate => candidate.id === job.completionJobId) : jobs.find(candidate => candidate.phase === 'synthesis' && candidate.participantId === job.participantId && candidate.depth === job.depth);
      atomicViews.push(!!completion && completion.dependsOn.length >= 2 && completion.dependsOn.includes(job.id));
    }
  });
  try {
    const run = h.create(); assert.equal((await h.done(run)).state, 'completed');
    const jobs = h.store.list<Job>('jobs', { runId: run.id });
    assert.equal(jobs.length, 8); assert.equal(Math.max(...jobs.map(job => job.depth)), 3);
    assert.deepEqual(completed, ['subsublead', 'sublead', 'lead']);
    assert.equal(atomicViews.length, 3); assert.equal(atomicViews.every(Boolean), true, 'completed plans must expose their complete durable dependency graph');
    assert.equal(calls.length, 8); assert.equal(new Set(calls.map(call => call.metadata.participantId)).size, 5);
    const plans = calls.filter(call => call.metadata.phase === 'plan');
    assert.deepEqual(plans.map(call => call.metadata.depth), [0, 1, 2]);
    assert.equal(plans[1]!.metadata.workerIds.includes('lead'), false); assert.equal(plans[1]!.metadata.workerIds.includes('sublead'), false);
    assert.equal(plans[2]!.metadata.workerIds.includes('lead'), false); assert.equal(plans[2]!.metadata.workerIds.includes('sublead'), false); assert.equal(plans[2]!.metadata.workerIds.includes('subsublead'), false);
    assert.equal(jobs.every(job => job.state === 'completed'), true);
  } finally { await h.close(); }
});

for (const [name, target] of [['self', 'sublead'], ['ancestor', 'lead'], ['unselected', 'unselected-agent']] as const) {
  test(`nested plans reject ${name} targets before scheduling any forbidden descendant`, async () => {
    const calls: ProviderRequest[] = [];
    const h = fixture(async request => {
      calls.push(request);
      return request.metadata.participantId === 'lead' ? chainPlan(request) : assignments(request, [{ participantId: target, instruction: 'This target must be rejected' }]);
    });
    try {
      const run = h.create(); assert.equal((await h.done(run)).state, 'failed');
      assert.deepEqual(calls.map(call => `${call.metadata.phase}:${call.metadata.participantId}`), ['plan:lead', 'plan:sublead']);
      const jobs = h.store.list<Job>('jobs', { runId: run.id });
      assert.equal(jobs.some(job => job.phase === 'worker'), false);
      assert.match(jobs.find(job => job.phase === 'plan' && job.participantId === 'sublead')!.error!, /target or depth/);
    } finally { await h.close(); }
  });
}

for (const maxDepth of [1, 2]) {
  test(`nested delegation refuses a new planning level without room for its workers at maxDepth=${maxDepth}`, async () => {
    const calls: ProviderRequest[] = [];
    const h = fixture(async request => { calls.push(request); return chainPlan(request); });
    try {
      const run = h.create({ limits: { maxDepth } }); assert.equal((await h.done(run)).state, 'failed');
      assert.equal(calls.length, maxDepth);
      assert.equal(calls.some(call => call.metadata.depth === maxDepth), false);
      const failed = h.store.list<Job>('jobs', { runId: run.id }).find(job => job.state === 'failed');
      assert.match(failed!.error!, /depth limit|descendant worker/);
    } finally { await h.close(); }
  });
}

test('cancellation prevents descendants even when an uncooperative sublead resolves afterward', async () => {
  const calls: ProviderRequest[] = []; let release: ((value: ProviderResult) => void) | undefined; let pendingRequest: ProviderRequest | undefined;
  const h = fixture(async request => {
    calls.push(request);
    if (request.metadata.participantId === 'lead') return chainPlan(request);
    pendingRequest = request; return new Promise(resolve => { release = resolve; });
  });
  try {
    const run = h.create(); await until(() => !!release, 'nested plan in flight');
    h.engine.control(run.id, 'cancel'); await until(() => h.engine.active.size === 0, 'cancellation settlement');
    release!(chainPlan(pendingRequest!)); await delay(50);
    assert.equal(h.store.require<Run>('runs', run.id).state, 'cancelled'); assert.equal(calls.length, 2);
    const jobs = h.store.list<Job>('jobs', { runId: run.id });
    assert.equal(jobs.some(job => job.depth >= 2), false);
    assert.equal(jobs.every(job => ['completed', 'cancelled'].includes(job.state)), true);
  } finally { await h.close(); }
});

test('nested hierarchy cannot exceed the run invocation ceiling', async () => {
  const calls: ProviderRequest[] = [];
  const h = fixture(async request => { calls.push(request); return chainPlan(request); });
  try {
    const run = h.create({ limits: { maxDepth: 3, maxInvocations: 2 } }); assert.equal((await h.done(run)).state, 'blocked');
    assert.equal(calls.length, 2); assert.equal(h.store.require<Run>('runs', run.id).invocations, 2);
    assert.match(h.store.require<Run>('runs', run.id).blocker!, /invocations/);
    assert.equal(h.store.list<Job>('jobs', { runId: run.id }).some(job => ['queued', 'running'].includes(job.state)), false);
  } finally { await h.close(); }
});

test('nested hierarchy reserves the next invocation before expanding provider work beyond budget', async () => {
  const calls: ProviderRequest[] = [];
  const h = fixture(async request => { calls.push(request); const value = chainPlan(request); return { ...value, usage: { inputTokens: 32, outputTokens: 256 } }; });
  try {
    const model = h.registry.get('mock-alpha'); model.pricing = { inputPerMillion: 0, outputPerMillion: 10000 }; h.registry.save(model);
    const run = h.create({ limits: { maxDepth: 3, maxOutputTokens: 256, budgetUsd: 2.60 } }); assert.equal((await h.done(run)).state, 'blocked');
    assert.equal(calls.length, 1); assert.equal(h.store.require<Run>('runs', run.id).spentUsd, 2.56);
    assert.match(h.store.require<Run>('runs', run.id).blocker!, /budget/);
    assert.equal(h.store.list<Job>('jobs', { runId: run.id }).some(job => ['queued', 'running'].includes(job.state)), false);
  } finally { await h.close(); }
});

test('a running sublead that finishes after a sibling budget block cannot enqueue new descendants', async () => {
  const calls: ProviderRequest[] = []; let release: ((value: ProviderResult) => void) | undefined; let pendingRequest: ProviderRequest | undefined;
  const h = fixture(async request => {
    calls.push(request);
    if (request.metadata.participantId === 'lead') return assignments(request, [{ participantId: 'sublead', instruction: 'Investigate a subtree', delegate: true }, { participantId: 'side', instruction: 'Investigate a sibling task' }]);
    pendingRequest = request; return new Promise(resolve => { release = resolve; });
  });
  try {
    const model = h.registry.get('mock-alpha'); model.pricing = { inputPerMillion: 0, outputPerMillion: 10000 }; h.registry.save(model);
    const run = h.create({ limits: { maxDepth: 3, maxConcurrent: 2, maxOutputTokens: 256, budgetUsd: 3 } });
    await until(() => !!release && h.store.require<Run>('runs', run.id).state === 'blocked', 'concurrent sibling reservation blocks the run');
    const countBeforeSettlement = h.store.list<Job>('jobs', { runId: run.id }).length;
    release!(chainPlan(pendingRequest!)); await until(() => h.engine.active.size === 0, 'late sublead result settlement');
    const jobs = h.store.list<Job>('jobs', { runId: run.id });
    assert.equal(h.store.require<Run>('runs', run.id).state, 'blocked'); assert.equal(calls.length, 2);
    assert.equal(jobs.length, countBeforeSettlement); assert.equal(jobs.some(job => job.depth >= 2), false);
    assert.equal(jobs.some(job => ['queued', 'running'].includes(job.state)), false);
  } finally { await h.close(); }
});

test('the actual deterministic mock executes the nested marker through all three task depths', async () => {
  const h = fixture(request => getAdapter('mock').invoke(request));
  try {
    const model = h.registry.get('mock-alpha'); model.latencyMs = 0; h.registry.save(model);
    const run = h.create({ participants: participants.slice(0, 4), prompt: '[delegate:nested] Research with bounded nested delegates' });
    assert.equal((await h.done(run)).state, 'completed');
    const jobs = h.store.list<Job>('jobs', { runId: run.id });
    assert.equal(Math.max(...jobs.map(job => job.depth)), 3); assert.equal(jobs.filter(job => job.phase === 'plan').length, 3);
    assert.equal(jobs.filter(job => job.phase === 'synthesis').length, 3); assert.equal(jobs.filter(job => job.phase === 'worker').length, 1);
    assert.equal(h.store.require<Run>('runs', run.id).invocations, 7);
  } finally { await h.close(); }
});
