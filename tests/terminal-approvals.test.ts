import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import type { Approval, Job, ProviderAdapter, ProviderRequest, ProviderResult, Room, Run, Thread } from '../shared/types.js';
import { Engine } from '../server/orchestration.js';
import { Registry } from '../server/registry.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';

async function until(condition: () => boolean, description: string) {
  const deadline = Date.now() + 4000;
  while (!condition()) { if (Date.now() > deadline) assert.fail(`Timed out: ${description}`); await new Promise(resolve => setTimeout(resolve, 10)); }
}
function toolResult(request: ProviderRequest): ProviderResult {
  if (request.messages.some(message => message.role === 'tool')) return { text: 'The exact action was denied; no tool action was executed.', toolCalls: [], usage: { inputTokens: 10, outputTokens: 10 } };
  return { text: '', toolCalls: [{ id: 'terminal-tool-call', name: 'artifact.create', arguments: { name: 'Consequential pending artifact', content: 'This tool artifact must not be executed automatically.' } }], usage: { inputTokens: 10, outputTokens: 10 } };
}
function fixture(invoke: ProviderAdapter['invoke'] = async request => toolResult(request)) {
  const root = mkdtempSync(join(tmpdir(), 'forum-terminal-approvals-')); const path = join(root, 'forum.sqlite');
  const store = new Store(path); const registry = new Registry(store); const broker = new ToolBroker(store, join(root, 'tools'));
  const engine = new Engine(store, registry, broker, () => ({ id: 'mock', invoke }));
  const room: Room = { id: randomUUID(), name: 'Terminal approval test', context: '', createdAt: new Date().toISOString() };
  const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Approvals', createdAt: room.createdAt };
  store.put('rooms', room); store.put('threads', thread); engine.start(); let closed = false;
  const closeStore = async () => { if (!closed) { await engine.stop(); store.close(); closed = true; } };
  return {
    root, path, store, registry, broker, engine,
    create(extra: Record<string, unknown> = {}) { return engine.create(thread.id, { prompt: 'Request a bounded tool action', mode: 'panel', participants: [{ id: 'alpha', modelId: 'mock-alpha', label: 'Alpha', role: 'Worker' }, { id: 'beta', modelId: 'mock-beta', label: 'Beta', role: 'Worker' }], limits: { maxConcurrent: 1 }, requestKey: randomUUID(), ...extra }); },
    closeStore,
    async close() { await closeStore(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'forum-terminal-approvals-')); rmSync(root, { recursive: true, force: true }); }
  };
}
function assertNoActionableWork(store: Store, runId: string) {
  const jobs = store.list<Job>('jobs', { runId });
  assert.equal(jobs.some(job => ['queued', 'running', 'waiting_approval', 'interrupted'].includes(job.state)), false);
  const approvals = store.list<Approval>('approvals', { runId }); assert.equal(approvals.length, 1);
  assert.equal(approvals[0]!.state, 'denied'); assert.ok(approvals[0]!.result);
  assert.equal(store.list('artifacts', { runId }).length, 0, 'a terminal transition cannot execute the pending artifact tool');
}

test('budget-blocked runs close pending approvals and waiting jobs without executing the action', async () => {
  let calls = 0; const h = fixture(async request => { calls++; return toolResult(request); });
  try {
    const expensive = h.registry.get('mock-beta'); expensive.pricing = { inputPerMillion: 10000, outputPerMillion: 10000 }; h.registry.save(expensive);
    const run = h.create({ limits: { maxConcurrent: 1, budgetUsd: 0 } });
    await until(() => h.store.require<Run>('runs', run.id).state === 'blocked' && h.engine.active.size === 0, 'budget block');
    assert.equal(calls, 1); assertNoActionableWork(h.store, run.id);
    const approval = h.store.list<Approval>('approvals', { runId: run.id })[0]!;
    assert.match(approval.result!, /budget|terminal|blocked/i);
    assert.throws(() => h.broker.decide(approval.id, 'approve'), /already decided|no longer accepts/);
  } finally { await h.close(); }
});

test('a nonretryable sibling failure closes prior approval requests with a truthful terminal reason', async () => {
  let calls = 0; const h = fixture(async request => {
    calls++;
    if (request.metadata.participantId === 'beta') throw Object.assign(new Error('untrusted private upstream body'), { code: 'authentication', retryable: false });
    return toolResult(request);
  });
  try {
    const run = h.create(); await until(() => h.store.require<Run>('runs', run.id).state === 'failed' && h.engine.active.size === 0, 'sibling provider failure');
    assert.equal(calls, 2); assertNoActionableWork(h.store, run.id);
    const approval = h.store.list<Approval>('approvals', { runId: run.id })[0]!;
    assert.match(approval.result!, /failed|required job|terminal/i); assert.doesNotMatch(approval.result!, /untrusted private upstream body/);
    assert.equal(h.store.list<Job>('jobs', { runId: run.id }).find(job => job.participantId === 'beta')!.state, 'failed');
  } finally { await h.close(); }
});

test('startup reconciles legacy blocked, failed, and cancelled approval/work states without executing any tool', async () => {
  for (const terminalState of ['blocked', 'failed', 'cancelled'] as const) {
    const h = fixture(); let recovered: Store | undefined; let recovery: Engine | undefined; let calls = 0;
    try {
      const run = h.create({ participants: [{ id: 'alpha', modelId: 'mock-alpha', label: 'Alpha', role: 'Worker' }] });
      await until(() => h.store.require<Run>('runs', run.id).state === 'waiting_approval' && h.engine.active.size === 0, 'legacy pending approval');
      await h.engine.stop();
      const stale = h.store.require<Run>('runs', run.id); stale.state = terminalState; stale.blocker = `Legacy ${terminalState} reason`; h.store.put('runs', stale);
      const original = h.store.list<Job>('jobs', { runId: run.id })[0]!;
      h.store.put('jobs', { ...original, id: randomUUID(), state: 'queued', phase: 'worker', messageId: undefined, snapshotId: undefined, dependsOn: [original.id] });
      await h.closeStore();
      recovered = new Store(h.path); const registry = new Registry(recovered); const broker = new ToolBroker(recovered, join(h.root, 'tools'));
      recovery = new Engine(recovered, registry, broker, () => ({ id: 'mock', async invoke(request) { calls++; return toolResult(request); } })); recovery.start();
      assert.equal(recovered.require<Run>('runs', run.id).state, terminalState); assertNoActionableWork(recovered, run.id);
      assert.equal(recovered.list<Approval>('approvals', { runId: run.id })[0]!.result!.includes(`Legacy ${terminalState} reason`), true);
      await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(calls, 0);
      await recovery.stop(); recovery = undefined; recovered.close(); recovered = undefined;
    } finally { await recovery?.stop(); recovered?.close(); await h.close(); }
  }
});

test('interrupted recovery preserves pending approval continuation until explicit resume and human denial', async () => {
  const h = fixture(); let recovered: Store | undefined; let recovery: Engine | undefined;
  try {
    const run = h.create({ participants: [{ id: 'alpha', modelId: 'mock-alpha', label: 'Alpha', role: 'Worker' }] });
    await until(() => h.store.require<Run>('runs', run.id).state === 'waiting_approval' && h.engine.active.size === 0, 'pending approval before interruption');
    await h.engine.stop();
    const interrupted = h.store.require<Run>('runs', run.id); interrupted.state = 'interrupted'; interrupted.blocker = 'Crash interrupted another part of the run'; h.store.put('runs', interrupted); await h.closeStore();
    recovered = new Store(h.path); const registry = new Registry(recovered); const broker = new ToolBroker(recovered, join(h.root, 'tools'));
    recovery = new Engine(recovered, registry, broker, () => ({ id: 'mock', async invoke(request) { return toolResult(request); } })); recovery.start();
    assert.equal(recovered.require<Run>('runs', run.id).state, 'interrupted');
    const approval = recovered.list<Approval>('approvals', { runId: run.id })[0]!; assert.equal(approval.state, 'pending');
    assert.equal(recovered.list<Job>('jobs', { runId: run.id })[0]!.state, 'waiting_approval'); assert.equal(recovered.list('artifacts', { runId: run.id }).length, 0);
    recovery.control(run.id, 'resume'); broker.decide(approval.id, 'deny'); recovery.tick();
    const currentStore = recovered; await until(() => currentStore.require<Run>('runs', run.id).state === 'completed', 'explicitly resumed denied-action continuation');
    assert.equal(recovered.require<Approval>('approvals', approval.id).state, 'denied');
    assert.equal(recovered.list<Approval>('approvals', { runId: run.id }).length, 1, 'denial must not silently generate a replacement approval');
    assert.equal(recovered.list<{ id: string; name: string }>('artifacts', { runId: run.id }).some(artifact => artifact.name === 'Consequential pending artifact'), false);
  } finally { await recovery?.stop(); recovered?.close(); await h.close(); }
});
