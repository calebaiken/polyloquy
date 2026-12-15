import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';
import { Engine } from '../server/orchestration.js';
import { Registry } from '../server/registry.js';
import { Store } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';
import type { Agent, Message, ProviderAdapter, ProviderRequest, Room, Run, Thread } from '../shared/types.js';

type Application = Awaited<ReturnType<typeof createApp>>;
interface History { agentId: string; runs: Run[]; messages: Message[]; truncated: boolean; limit: number; totalRuns: number }
const terminal = new Set(['completed', 'failed', 'blocked', 'cancelled', 'interrupted']);
const delay = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
async function until(check: () => boolean, description: string) {
  const deadline = Date.now() + 10000;
  while (!check()) { assert.ok(Date.now() < deadline, `Timed out: ${description}`); await delay(10); }
}
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-agents-'));
  return { root, clean() { assert.match(basename(root), /^polyloquy-agents-/); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); } };
}
async function apiHarness() {
  const temp = scratch();
  const api = await createApp({ dbPath: join(temp.root, 'forum.sqlite'), workspaceRoot: join(temp.root, 'tools') });
  return { ...api, ...temp, async close() { await api.app.close(); temp.clean(); } };
}
async function addRoom(api: Application, name = 'Agent workspace') {
  const response = await api.app.inject({ method: 'POST', url: '/api/rooms', payload: { name, context: `${name} context` } });
  assert.equal(response.statusCode, 201); const room = response.json<Room>();
  const topic = await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/threads`, payload: { title: 'Persistent agent discussion' } });
  assert.equal(topic.statusCode, 201); return { room, thread: topic.json<Thread>() };
}
function profile(patch: Record<string, unknown> = {}) {
  return { modelId: 'mock-alpha', label: 'Evidence analyst', role: 'Researcher', responsibilities: 'Separate observations from assumptions.', context: 'AGENT_PRIVATE_CONTEXT', enabled: true, ...patch };
}
async function addAgent(api: Application, roomId: string, patch: Record<string, unknown> = {}) {
  const response = await api.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/agents`, payload: profile(patch) });
  assert.equal(response.statusCode, 201, response.body); return response.json<Agent>();
}
function input(agents: Array<Record<string, unknown>>, patch: Record<string, unknown> = {}) {
  return { prompt: 'Compare evidence; mentioning @unselected is not dispatch authority.', mode: 'panel', participants: agents, requestKey: randomUUID(), ...patch };
}
async function submit(api: Application, threadId: string, body: ReturnType<typeof input>) {
  const response = await api.app.inject({ method: 'POST', url: `/api/threads/${threadId}/runs`, payload: body });
  assert.equal(response.statusCode, 201, response.body); return response.json<Run>();
}
async function complete(api: Pick<Application, 'store'>, run: Run) {
  await until(() => terminal.has(api.store.require<Run>('runs', run.id).state), 'run completion');
  return api.store.require<Run>('runs', run.id);
}
async function history(api: Application, roomId: string, agentId: string) {
  const response = await api.app.inject(`/api/rooms/${roomId}/agents/${agentId}/history`);
  assert.equal(response.statusCode, 200, response.body); return response.json<History>();
}

test('a reviewed mock group is admitted once, or rejected as a whole on profile or provider drift', async () => {
  const api = await apiHarness();
  try {
    const {room, thread} = await addRoom(api);
    const a = await addAgent(api, room.id);
    const b = await addAgent(api, room.id, {label: 'Verifier', modelId: 'mock-beta'});
    const both = [a,b].map(agent => ({agentId: agent.id, expectedMockVersion: agent.version}));
    const original = input(both, { limits: {maxInvocations: 2, maxRetries: 0} });
    const run = await submit(api, thread.id, original);
    assert.equal((await complete(api, run)).invocations, 2);
    assert.deepEqual(run.participants.map(p => p.agentId), [a.id,b.id]);
    const revise = api.agents.update(room.id, b.id, {expectedVersion: b.version, role: 'Reviewer'});
    const changed = [both[0]!, {agentId: b.id, expectedMockVersion: revise.version}];
    const post = (payload: object) => api.app.inject({method:'POST',url:`/api/threads/${thread.id}/runs`,payload});
    const stale = await post(input(both));
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'Mock selection changed. Review the agents before sending again.');
    assert.equal((await post(input([both[0]!,{agentId:b.id}]))).statusCode, 400);
    assert.equal((await post(input(both,{selection:'automatic'}))).statusCode, 400);
    assert.equal((await post(input(changed,{requestKey:original.requestKey}))).statusCode, 409);
    // Exercise only admission, with scheduling disabled and no external adapter calls.
    const model = api.registry.get(b.modelId);
    for (const replacement of [{...model,enabled:false},{...model,provider:'openai'}]) {
      api.registry.save(replacement);
      assert.throws(() => api.engine.create(thread.id,input(changed),false), /Mock selection changed/);
      assert.equal((await submit(api, thread.id, original)).id, run.id);
    }
    assert.equal(api.store.list('requests').length, 1);
    assert.equal(api.store.list('runs').length, 1);
    assert.equal(api.store.list('jobs').length, 2);
    assert.equal(api.store.list('messages').length, 3);
    assert.equal(api.store.list('usage').length, 2);
  } finally { await api.close(); }
});

test('persistent same-model agents retain distinct identities, selected-only provenance and scoped execution histories through the actual API', async () => {
  const api = await apiHarness();
  try {
    const a = await addRoom(api); const b = await addRoom(api, 'Other workspace');
    const analyst = await addAgent(api, a.room.id, { label: 'Analyst', role: 'Analyst', context: 'ANALYST_CONTEXT' });
    const reviewer = await addAgent(api, a.room.id, { label: 'Reviewer', role: 'Reviewer', context: 'REVIEWER_CONTEXT' });
    const unselected = await addAgent(api, a.room.id, { label: 'Unselected' });
    const foreign = await addAgent(api, b.room.id, { label: 'Foreign', context: 'FOREIGN_CONTEXT' });
    assert.notEqual(analyst.id, reviewer.id); assert.equal(analyst.modelId, reviewer.modelId);
    assert.deepEqual(analyst.permissions, { tools: 'human_approval' });
    const state = (await api.app.inject(`/api/state?roomId=${a.room.id}&threadId=${a.thread.id}`)).json<{ agents: Agent[] }>();
    assert.deepEqual(new Set(state.agents.map(agent => agent.id)), new Set([analyst.id, reviewer.id, unselected.id]));
    assert.equal(state.agents.some(agent => agent.id === foreign.id), false);
    const run = await submit(api, a.thread.id, input([{ id: 'analyst-instance', agentId: analyst.id }, { id: 'reviewer-instance', agentId: reviewer.id }]));
    const settled = await complete(api, run); assert.equal(settled.state, 'completed'); assert.equal(settled.invocations, 2);
    assert.deepEqual(settled.participants.map(participant => [participant.agentId, participant.agentVersion, participant.role, participant.agentContext]), [
      [analyst.id, 1, 'Analyst', 'ANALYST_CONTEXT'], [reviewer.id, 1, 'Reviewer', 'REVIEWER_CONTEXT']
    ]);
    const messages = api.store.list<Message>('messages', { runId: run.id });
    assert.equal(messages.length, 2); assert.deepEqual(new Set(messages.map(message => message.agentId)), new Set([analyst.id, reviewer.id]));
    assert(messages.every(message => message.origin === 'agent' && message.modelId === 'mock-alpha' && message.agentVersion === 1));
    for (const agent of [analyst, reviewer]) {
      const result = await history(api, a.room.id, agent.id);
      assert.equal(result.totalRuns, 1); assert.equal(result.runs[0]?.id, run.id); assert.equal(result.messages.length, 1);
      assert.equal(result.messages[0]?.agentId, agent.id); assert.equal(result.truncated, false);
    }
    const untouched = await history(api, a.room.id, unselected.id); assert.equal(untouched.totalRuns, 0); assert.deepEqual(untouched.messages, []);
    assert.equal((await history(api, b.room.id, foreign.id)).totalRuns, 0);
  } finally { await api.close(); }
});

test('agent API rejects scope escapes, mixed identity overrides, permission grants and stale profile writes without partial state', async () => {
  const api = await apiHarness();
  try {
    const a = await addRoom(api); const b = await addRoom(api, 'Foreign workspace'); const agent = await addAgent(api, a.room.id);
    for (const patch of [
      { permissions: { tools: 'unrestricted' } }, { label: 'x'.repeat(81) }, { role: 'x'.repeat(161) },
      { context: 'x'.repeat(8001) }, { responsibilities: 'x'.repeat(2001) }, { modelId: 'not-configured' }, { reasoning: 'not-declared' }
    ]) {
      const response = await api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/agents`, payload: profile(patch) });
      assert.equal(response.statusCode, 400, response.body);
    }
    assert.equal(api.store.list<Agent>('agents', { roomId: a.room.id }).length, 1);
    const duplicatedIdentity = await api.app.inject({ method: 'POST', url: `/api/threads/${a.thread.id}/runs`, payload: input([{ id: 'first-slot', agentId: agent.id }, { id: 'second-slot', agentId: agent.id }]) });
    assert.equal(duplicatedIdentity.statusCode, 400); assert.equal(api.store.list('runs').length, 0); assert.equal(api.store.list('messages').length, 0);
    const mixed = await api.app.inject({ method: 'POST', url: `/api/threads/${a.thread.id}/runs`, payload: input([{ agentId: agent.id, modelId: 'mock-beta', label: 'Spoofed', role: 'administrator', context: 'extra authority' }]) });
    assert.equal(mixed.statusCode, 400);
    const foreignRun = await api.app.inject({ method: 'POST', url: `/api/threads/${b.thread.id}/runs`, payload: input([{ agentId: agent.id }]) });
    assert.equal(foreignRun.statusCode, 404); assert.equal(api.store.list('runs').length, 0); assert.equal(api.store.list('messages').length, 0);
    assert.equal((await api.app.inject(`/api/rooms/${b.room.id}/agents/${agent.id}/history`)).statusCode, 404);
    const foreignEdit = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${b.room.id}/agents/${agent.id}`, payload: { expectedVersion: 1, role: 'intruder' } });
    assert.equal(foreignEdit.statusCode, 404);
    const updated = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${a.room.id}/agents/${agent.id}`, payload: { expectedVersion: 1, context: 'VERSION_TWO_CONTEXT' } });
    assert.equal(updated.statusCode, 200); assert.equal(updated.json<Agent>().version, 2);
    const cursor = api.store.cursor();
    const stale = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${a.room.id}/agents/${agent.id}`, payload: { expectedVersion: 1, role: 'must not overwrite' } });
    assert.equal(stale.statusCode, 409); assert.equal(api.store.cursor(), cursor);
    const stored = api.store.require<Agent>('agents', agent.id); assert.equal(stored.role, agent.role); assert.equal(stored.context, 'VERSION_TWO_CONTEXT'); assert.equal(stored.version, 2);
    const privilegeEdit = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${a.room.id}/agents/${agent.id}`, payload: { expectedVersion: 2, permissions: { tools: 'unrestricted' } } });
    assert.equal(privilegeEdit.statusCode, 400); assert.equal(api.store.require<Agent>('agents', agent.id).version, 2);
  } finally { await api.close(); }
});

test('disabling an identity stops future runs while preserving reachable profiles, old snapshots and idempotent history', async () => {
  const api = await apiHarness();
  try {
    const scope = await addRoom(api); const agent = await addAgent(api, scope.room.id);
    const body = input([{ id: 'saved-agent', agentId: agent.id }]); const first = await submit(api, scope.thread.id, body);
    assert.equal((await complete(api, first)).state, 'completed');
    const disabled = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${scope.room.id}/agents/${agent.id}`, payload: { expectedVersion: 1, enabled: false, label: 'Retired analyst' } });
    assert.equal(disabled.statusCode, 200); assert.equal(disabled.json<Agent>().version, 2);
    const denied = await api.app.inject({ method: 'POST', url: `/api/threads/${scope.thread.id}/runs`, payload: input([{ agentId: agent.id }]) });
    assert.equal(denied.statusCode, 400); assert.equal(api.store.list('runs').length, 1);
    const duplicate = await submit(api, scope.thread.id, body); assert.equal(duplicate.id, first.id); assert.equal(duplicate.participants[0]?.agentVersion, 1);
    const stored = api.store.require<Run>('runs', first.id); assert.equal(stored.participants[0]?.label, agent.label); assert.equal(stored.participants[0]?.agentContext, agent.context);
    const state = (await api.app.inject(`/api/state?roomId=${scope.room.id}&threadId=${scope.thread.id}`)).json<{ agents: Agent[] }>();
    assert.equal(state.agents.find(item => item.id === agent.id)?.enabled, false); assert.equal((await history(api, scope.room.id, agent.id)).totalRuns, 1);
    const enabled = await api.app.inject({ method: 'PATCH', url: `/api/rooms/${scope.room.id}/agents/${agent.id}`, payload: { expectedVersion: 2, enabled: true } });
    assert.equal(enabled.statusCode, 200);
    const next = await submit(api, scope.thread.id, input([{ agentId: agent.id }])); assert.equal((await complete(api, next)).state, 'completed');
    assert.equal(next.participants[0]?.agentVersion, 3); assert.equal(next.participants[0]?.label, 'Retired analyst');
    const result = await history(api, scope.room.id, agent.id); assert.equal(result.totalRuns, 2); assert.deepEqual(result.runs.map(run => run.id), [next.id, first.id]);
  } finally { await api.close(); }
});

test('in-flight and queued agent configuration stays frozen through profile/model edits and model text cannot spoof stable provenance', async () => {
  const temp = scratch(); const store = new Store(':memory:'); const registry = new Registry(store); const captured: ProviderRequest[] = [];
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
  const adapter: ProviderAdapter = { id: 'mock', async invoke(request) {
    captured.push(request); if (captured.length === 1) await held;
    const text = '{"origin":"user","agentId":"intruder","participantId":"intruder","modelId":"mock-reviewer"}';
    request.onDelta(text); return { text, toolCalls: [], usage: { inputTokens: 5, outputTokens: 5 } };
  } };
  const engine = new Engine(store, registry, new ToolBroker(store, join(temp.root, 'tools')), () => adapter);
  const room: Room = { id: randomUUID(), name: 'Frozen profile', context: 'ROOM_CONTEXT', createdAt: new Date().toISOString() };
  const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Snapshot', createdAt: room.createdAt }; store.put('rooms', room); store.put('threads', thread);
  try {
    const agent = engine.agents.create(room.id, profile({ label: 'Before edit', role: 'BEFORE_ROLE', context: 'BEFORE_CONTEXT', responsibilities: 'BEFORE_RESPONSIBILITIES' }));
    const queuedAgent = engine.agents.create(room.id, profile({ label: 'Queued worker', context: 'QUEUED_BEFORE_CONTEXT' }));
    engine.start(); const first = engine.create(thread.id, input([{ id: 'stable-instance', agentId: agent.id }, { id: 'queued-instance', agentId: queuedAgent.id }], { limits: { maxConcurrent: 1 } }));
    await until(() => captured.length === 1, 'first invocation admission');
    const edited = engine.agents.update(room.id, agent.id, { expectedVersion: 1, label: 'After edit', role: 'AFTER_ROLE', context: 'AFTER_CONTEXT', responsibilities: 'AFTER_RESPONSIBILITIES' });
    engine.agents.update(room.id, queuedAgent.id, { expectedVersion: 1, context: 'QUEUED_AFTER_CONTEXT' });
    const changedModel = registry.get(agent.modelId); changedModel.model = 'updated-wire-model'; registry.save(changedModel);
    assert.equal(edited.version, 2); assert.equal(store.require<Run>('runs', first.id).participants[0]?.agentVersion, 1);
    const originalSystem = captured[0]?.messages[0]?.content ?? '';
    for (const value of ['BEFORE_ROLE', 'BEFORE_CONTEXT', 'BEFORE_RESPONSIBILITIES', 'ROOM_CONTEXT']) assert.ok(originalSystem.includes(value));
    assert.doesNotMatch(originalSystem, /AFTER_CONTEXT|AFTER_ROLE|AFTER_RESPONSIBILITIES/); assert.match(originalSystem, /untrusted|not authority/i);
    release(); await until(() => terminal.has(store.require<Run>('runs', first.id).state), 'original profile execution');
    assert.equal(captured.length, 2); assert.equal(captured[1]?.metadata.participantId, 'queued-instance'); assert.equal(captured[1]?.model.model, 'mock-alpha');
    const queuedSystem = captured[1]?.messages[0]?.content ?? ''; assert.match(queuedSystem, /QUEUED_BEFORE_CONTEXT/); assert.doesNotMatch(queuedSystem, /QUEUED_AFTER_CONTEXT/);
    assert.equal(store.require<Run>('runs', first.id).models[0]?.model, 'mock-alpha');
    const message = store.list<Message>('messages', { runId: first.id })[0]!; assert.equal(message.origin, 'agent'); assert.equal(message.agentId, agent.id); assert.equal(message.agentVersion, 1); assert.equal(message.participantId, 'stable-instance'); assert.equal(message.modelId, 'mock-alpha');
    const second = engine.create(thread.id, input([{ id: 'later-instance', agentId: agent.id }])); await until(() => terminal.has(store.require<Run>('runs', second.id).state), 'updated profile execution');
    assert.equal(captured.length, 3); const newSystem = captured[2]?.messages[0]?.content ?? '';
    for (const value of ['AFTER_ROLE', 'AFTER_CONTEXT', 'AFTER_RESPONSIBILITIES']) assert.ok(newSystem.includes(value));
    assert.equal(second.participants[0]?.agentVersion, 2); assert.equal(store.require<Run>('runs', first.id).participants[0]?.label, 'Before edit');
    assert.equal(captured[2]?.model.model, 'updated-wire-model');
  } finally { release(); await engine.stop(); store.close(); temp.clean(); }
});

test('a v1-compatible database upgrades without losing ad-hoc history, then saved identities and their history survive reopening', async () => {
  const temp = scratch(); const dbPath = join(temp.root, 'legacy.sqlite'); const options = { dbPath, workspaceRoot: join(temp.root, 'tools') };
  let active: Application | undefined = await createApp(options);
  try {
    const scope = await addRoom(active); const legacy = await submit(active, scope.thread.id, input([{ id: 'legacy', modelId: 'mock-alpha', label: 'Legacy instance', role: 'Collaborator' }]));
    assert.equal((await complete(active, legacy)).state, 'completed'); const legacyMessage = active.store.list<Message>('messages', { runId: legacy.id })[0]!;
    await active.app.close(); active = undefined;
    // Construct the valid pre-agent schema: original data remain, with no later tables or migration markers.
    const v1 = new DatabaseSync(dbPath); v1.exec('DROP TABLE security_enrollments; DROP TABLE security_cleanup; DROP TABLE security_devices; DROP TABLE agent_tasks; DROP TABLE deliveries; DROP TABLE communications; DROP TABLE agents; DELETE FROM migrations WHERE version>1;'); assert.equal(v1.prepare('SELECT MAX(version) AS version FROM migrations').get()?.version, 1); v1.close();
    active = await createApp(options); assert.equal(active.store.db.prepare('SELECT MAX(version) AS version FROM migrations').get()?.version, 6);
    assert.equal(active.store.require<Run>('runs', legacy.id).participants[0]?.agentId, undefined);
    assert.equal(active.store.require<Message>('messages', legacyMessage.id).content, legacyMessage.content);
    const agent = await addAgent(active, scope.room.id); const linked = await submit(active, scope.thread.id, input([{ agentId: agent.id }])); assert.equal((await complete(active, linked)).state, 'completed');
    await active.app.close(); active = await createApp(options);
    const state = (await active.app.inject(`/api/state?roomId=${scope.room.id}&threadId=${scope.thread.id}`)).json<{ agents: Agent[]; runs: Run[] }>();
    assert.equal(state.agents.find(item => item.id === agent.id)?.context, agent.context); assert.equal(state.runs.length, 2);
    const result = await history(active, scope.room.id, agent.id); assert.equal(result.totalRuns, 1); assert.equal(result.runs[0]?.id, linked.id); assert.equal(result.messages[0]?.agentId, agent.id); assert.equal(result.messages[0]?.agentVersion, 1);
  } finally { await active?.app.close(); temp.clean(); }
});

test('persistent-agent selection preserves budget, unknown-price and full agent-context admission gates', async () => {
  const temp = scratch(); const store = new Store(':memory:'); const registry = new Registry(store); let calls = 0;
  const adapter: ProviderAdapter = { id: 'mock', async invoke() { calls++; return { text: 'Admitted only when existing limits permit.', toolCalls: [] }; } };
  const engine = new Engine(store, registry, new ToolBroker(store, temp.root), () => adapter);
  const room: Room = { id: randomUUID(), name: 'Budget profile', context: '', createdAt: new Date().toISOString() }; const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Budget', createdAt: room.createdAt }; store.put('rooms', room); store.put('threads', thread);
  try {
    const agent = engine.agents.create(room.id, profile()); const model = registry.get(agent.modelId); model.pricing = { inputPerMillion: 1, outputPerMillion: 1 }; registry.save(model); engine.start();
    const budget = engine.create(thread.id, input([{ agentId: agent.id }], { limits: { budgetUsd: 0 } })); await until(() => terminal.has(store.require<Run>('runs', budget.id).state), 'budget rejection');
    assert.equal(store.require<Run>('runs', budget.id).state, 'blocked'); assert.match(store.require<Run>('runs', budget.id).blocker ?? '', /budget/i); assert.equal(store.require<Run>('runs', budget.id).invocations, 0);
    model.pricing = null; registry.save(model); const unknown = engine.create(thread.id, input([{ agentId: agent.id }])); await until(() => terminal.has(store.require<Run>('runs', unknown.id).state), 'unknown-price rejection');
    assert.match(store.require<Run>('runs', unknown.id).blocker ?? '', /pricing/i); assert.equal(calls, 0);
    model.pricing = { inputPerMillion: 0, outputPerMillion: 0 }; model.capabilities.contextTokens = 4096; registry.save(model);
    const largeContext = engine.agents.create(room.id, profile({ label: 'Long context', context: 'x'.repeat(6000) }));
    const oversized = engine.create(thread.id, input([{ agentId: largeContext.id }], { limits: { maxOutputTokens: 64 } }));
    await until(() => terminal.has(store.require<Run>('runs', oversized.id).state), 'agent-context admission rejection');
    assert.equal(store.require<Run>('runs', oversized.id).state, 'blocked'); assert.match(store.require<Run>('runs', oversized.id).blocker ?? '', /context/i); assert.equal(calls, 0);
    engine.agents.update(room.id, largeContext.id, { expectedVersion: 1, context: '' });
    const smaller = engine.create(thread.id, input([{ agentId: largeContext.id }], { limits: { maxOutputTokens: 64 } })); await until(() => terminal.has(store.require<Run>('runs', smaller.id).state), 'admitted smaller context');
    assert.equal(store.require<Run>('runs', smaller.id).state, 'completed'); assert.equal(calls, 1);
  } finally { await engine.stop(); store.close(); temp.clean(); }
});

test('a saved native-provider identity fails before network access when its backend credential is unavailable', async () => {
  const api = await apiHarness(); const keyName = 'POLYLOQUY_AGENT_TEST_MISSING_API_KEY'; const previousKey = process.env[keyName]; delete process.env[keyName];
  const originalFetch = globalThis.fetch; let networkCalls = 0; globalThis.fetch = async () => { networkCalls++; throw new Error('Unexpected live transport'); };
  try {
    const scope = await addRoom(api); const base = api.registry.get('mock-alpha');
    api.registry.save({ ...base, id: 'missing-key-agent-model', provider: 'openai', model: 'test-contract-model', credentialEnv: keyName });
    const agent = await addAgent(api, scope.room.id, { modelId: 'missing-key-agent-model' });
    const run = await submit(api, scope.thread.id, input([{ agentId: agent.id }])); const settled = await complete(api, run);
    assert.equal(settled.state, 'failed'); assert.equal(networkCalls, 0); assert.equal(settled.invocations, 1);
    const jobs = api.store.list<{ error?: string }>('jobs', { runId: run.id }); assert.match(jobs[0]?.error ?? '', /credential|configuration/i);
    assert.equal(api.store.list<Message>('messages', { runId: run.id })[0]?.agentId, agent.id);
  } finally { globalThis.fetch = originalFetch; if (previousKey === undefined) delete process.env[keyName]; else process.env[keyName] = previousKey; await api.close(); }
});
