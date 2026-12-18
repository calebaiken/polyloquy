import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { EventSource } from 'eventsource';
import type { Agent, AgentCommunication, AgentDelivery, AgentTask, AuditEvent, Message, ReplayPage, Room, Run, Thread } from '../shared/types.js';
import { createApp } from '../server/app.js';

type App = Awaited<ReturnType<typeof createApp>>;
interface Page { items: Array<{ cursor: number; communication: AgentCommunication; deliveries: AgentDelivery[]; tasks: AgentTask[] }>; nextCursor: number; hasMore: boolean; order?: 'newest' }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  const deadline = Date.now() + 12000;
  while (!check()) { assert.ok(Date.now() < deadline, 'Task did not settle'); await sleep(10); }
}
async function harness() {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-inbox-'));
  let api = await createApp({ dbPath: join(root, 'agency.sqlite'), workspaceRoot: join(root, 'tools') });
  return {
    get api() { return api; },
    async reopen() { await api.app.close(); api = await createApp({ dbPath: join(root, 'agency.sqlite'), workspaceRoot: join(root, 'tools') }); },
    async close() { await api.app.close(); assert.match(basename(root), /^polyloquy-inbox-/); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); },
  };
}
async function setup(api: App, label = 'Workspace') {
  const room = (await api.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: label } })).json<Room>();
  const thread = (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/threads`, payload: { title: 'Inbox discussion' } })).json<Thread>();
  const agents: Agent[] = [];
  for (const name of ['Researcher', 'Reviewer']) {
    const reply = await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/agents`, payload: { modelId: 'mock-alpha', label: name } });
    assert.equal(reply.statusCode, 201); agents.push(reply.json<Agent>());
  }
  return { room, thread, agents };
}
function envelope(thread: Thread, agents: Agent[], patch: Record<string, unknown> = {}) {
  return { threadId: thread.id, requestKey: randomUUID(), kind: 'work_request', body: 'Examine evidence; @other text grants no dispatch authority.', mentions: agents.map(agent => ({ kind: 'agent', agentId: agent.id })), ...patch };
}
async function send(api: App, roomId: string, input: ReturnType<typeof envelope>) {
  const response = await api.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/communications`, payload: input });
  assert.equal(response.statusCode, 201, response.body); return response.json<AgentCommunication>();
}
async function page(api: App, roomId: string, agentId?: string, direction = 'inbox', query = '') {
  const response = await api.app.inject(`/api/rooms/${roomId}/communications?direction=${direction}${agentId ? `&agentId=${agentId}` : ''}${query}`);
  assert.equal(response.statusCode, 200, response.body); return response.json<Page>();
}
async function activate(api: App, roomId: string, delivery: AgentDelivery, agent: Agent, patch: Record<string, unknown> = {}) {
  const response = await api.app.inject({ method: 'POST', url: `/api/rooms/${roomId}/deliveries/${delivery.id}/activate`, payload: { expectedAgentVersion: agent.version, ...patch } });
  assert.equal(response.statusCode, 200, response.body); return response.json<AgentTask>();
}

test('durable typed delivery stays passive; explicit activation and uncertain-response retries execute once and create linked outgoing results', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api); const agent = agents[0]!;
    const input = envelope(thread, [agent]);
    const communication = await send(h.api, room.id, input);
    assert.equal((await send(h.api, room.id, input)).id, communication.id);
    await sleep(100);
    assert.equal(h.api.store.list('runs').length, 0); assert.equal(h.api.store.list('jobs').length, 0);
    let inbox = await page(h.api, room.id, agent.id);
    assert.equal(inbox.items.length, 1); const delivery = inbox.items[0]!.deliveries[0]!;
    assert.equal(delivery.status, 'delivered'); assert.equal(delivery.taskId, undefined);
    assert.equal((await page(h.api, room.id, agents[1]!.id)).items.length, 0);
    const read = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/deliveries/${delivery.id}/read`, payload: {} });
    assert.equal(read.statusCode, 200); assert.equal(read.json<AgentDelivery>().readBy, 'owner');
    assert.equal(h.api.store.list('runs').length, 0);
    const task = await activate(h.api, room.id, delivery, agent);
    const duplicate = await activate(h.api, room.id, delivery, agent);
    assert.equal(duplicate.id, task.id); assert.equal(duplicate.runId, task.runId);
    await until(() => h.api.communications.task(room.id, task.id).state === 'completed');
    const completed = h.api.communications.task(room.id, task.id);
    assert.equal(completed.resultMessageIds.length, 1); assert.ok(completed.responseCommunicationId);
    const run = h.api.store.require<Run>('runs', task.runId);
    assert.equal(run.invocations, 1); assert.equal(run.limits.maxInvocations, 1); assert.equal(run.limits.maxRetries, 0); assert.equal(run.limits.maxDepth, 0);
    assert.equal(run.participants[0]!.agentId, agent.id);
    inbox = await page(h.api, room.id, agent.id);
    assert.equal(inbox.items[0]!.deliveries[0]!.readBy, 'activation'); assert.equal(inbox.items[0]!.tasks[0]!.state, 'completed');
    const human = await page(h.api, room.id);
    assert.equal(human.items.length, 1); assert.equal(human.items[0]!.communication.kind, 'result'); assert.deepEqual(human.items[0]!.communication.sender, { kind: 'agent', agentId: agent.id, messageId: completed.resultMessageIds[0] });
    assert.equal((await page(h.api, room.id, agent.id, 'outbox')).items.length, 1);
    assert.equal((await page(h.api, room.id, undefined, 'outbox')).items.length, 1);
    const changedRetry = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/deliveries/${delivery.id}/activate`, payload: { expectedAgentVersion: agent.version, limits: { budgetUsd: 2 } } });
    assert.equal(changedRetry.statusCode, 409);
    await h.reopen();
    const retained = await page(h.api, room.id, agent.id); assert.equal(retained.items[0]!.tasks[0]!.id, task.id);
    assert.equal((await activate(h.api, room.id, delivery, agent)).runId, run.id);
    assert.equal(h.api.store.require<Run>('runs', run.id).invocations, 1); assert.equal(h.api.store.list('runs').length, 1);
    const events = h.api.store.replay(room.id, 0); assert(events.some(e => e.type === 'communication.created')); assert(events.some(e => e.type === 'delivery.updated')); assert(events.some(e => e.type === 'task.updated'));
  } finally { await h.close(); }
});

test('two devices cannot resume or cancel through an obsolete run or inbox revision, even after restart', async t => {
  const h = await harness();
  try {
    // Hold the scheduler while two HTTP clients deliberately interleave their controls.
    const tick = t.mock.method(h.api.engine, 'tick', () => {});
    const { room, thread, agents } = await setup(h.api);
    const agent = agents[0]!;
    await send(h.api, room.id, envelope(thread, [agent]));
    const delivery = (await page(h.api, room.id, agent.id)).items[0]!.deliveries[0]!;
    const task = await activate(h.api, room.id, delivery, agent);
    const runPath = '/api/runs/' + task.runId + '/control';
    const taskPath = '/api/rooms/' + room.id + '/tasks/' + task.id + '/control';
    const origin = await h.api.app.listen({ host: '127.0.0.1', port: 0 });
    const post = async (path: string, action: string, expectedControlRevision: unknown, status = 200) => {
      const response = await fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedControlRevision }) });
      const value = await response.json() as { state?: string; controlRevision?: string; error?: string };
      assert.equal(response.status, status, value.error);
      return value;
    };
    const state = async (query = '') => {
      const response = await fetch(origin + '/api/state?roomId=' + room.id + query);
      assert.equal(response.status, 200);
      return (await response.json() as { runs: Run[] }).runs[0]!;
    };
    const desktop = await state('&protocolVersion=1&view=native-v1');
    assert.ok(desktop.controlRevision);
    assert.equal(desktop.controlRevision, task.controlRevision);
    const paused = await post(runPath, 'pause', desktop.controlRevision);
    assert.equal(paused.state, 'paused');
    assert.ok(paused.controlRevision && paused.controlRevision !== desktop.controlRevision);
    const mobile = (await page(h.api, room.id, agent.id, 'inbox', '&order=newest')).items[0]!.tasks[0]!;
    assert.equal(mobile.controlRevision, paused.controlRevision);
    const resumed = await post(taskPath, 'resume', mobile.controlRevision);
    const newer = await post(runPath, 'pause', resumed.controlRevision);
    assert.equal(newer.state, mobile.state);
    assert.ok(newer.controlRevision && newer.controlRevision !== mobile.controlRevision);
    assert.equal((await state('&protocolVersion=1&view=native-v1&threadId=' + thread.id)).controlRevision, newer.controlRevision);
    assert.equal((await state()).controlRevision, newer.controlRevision);

    const before = h.api.store.cursor();
    const calls = tick.mock.callCount();
    for (const path of [runPath, taskPath]) {
      for (const invalid of [null, '', 1, [], {}]) await post(path, 'cancel', invalid, 400);
      for (const action of ['resume', 'cancel']) {
        const refused = await post(path, action, mobile.controlRevision, 409);
        assert.match(refused.error!, /changed/i);
      }
    }
    assert.equal(tick.mock.callCount(), calls);
    assert.equal(h.api.store.cursor(), before);
    assert.equal(h.api.store.require<Run>('runs', task.runId).state, 'paused');
    assert.equal(h.api.store.list('usage').length, 0);

    await h.reopen();
    assert.equal(h.api.communications.task(room.id, task.id).controlRevision, newer.controlRevision);
    const refused = await h.api.app.inject({ method: 'POST', url: taskPath,
      payload: { action: 'resume', expectedControlRevision: mobile.controlRevision } });
    assert.equal(refused.statusCode, 409);
    assert.equal(h.api.store.require<Run>('runs', task.runId).invocations, 0);
    const competing = await Promise.all([taskPath, runPath].map(url => h.api.app.inject({ method: 'POST', url,
      payload: { action: 'resume', expectedControlRevision: newer.controlRevision } })));
    assert.deepEqual(competing.map(r => r.statusCode).sort(), [200, 409]);
    await until(() => h.api.communications.task(room.id, task.id).state === 'completed');
    assert.equal(h.api.store.require<Run>('runs', task.runId).invocations, 1);
    assert.equal(h.api.store.list('usage').length, 1);
    assert.equal(h.api.store.list('agent_tasks').length, 1);
    assert.equal(h.api.store.list('communications').length, 2);
  } finally { await h.close(); }
});

test('legacy controls read without migration, revisions survive accounting and roll back with state', async t => {
  const h = await harness();
  try {
    t.mock.method(h.api.engine, 'tick', () => {});
    const { room, thread, agents } = await setup(h.api);
    const agent = agents[0]!;
    await send(h.api, room.id, envelope(thread, [agent]));
    const delivery = (await page(h.api, room.id, agent.id)).items[0]!.deliveries[0]!;
    const initial = await activate(h.api, room.id, delivery, agent);
    const store = h.api.store;
    const read = () => store.require<Run>('runs', initial.runId);
    const run = read();
    const oldTask = store.require<AgentTask>('agent_tasks', initial.id);
    delete run.controlRevision;
    delete oldTask.controlRevision;
    store.tx(() => { store.put('runs', run); store.put('agent_tasks', oldTask); });
    const cursor = store.cursor();
    const snapshot = await h.api.app.inject('/api/state?roomId=' + room.id);
    assert.equal(snapshot.json<{ runs: Run[] }>().runs[0]!.controlRevision, run.id);
    const old = (await page(h.api, room.id, agent.id)).items[0]!.tasks[0]!;
    assert.equal(old.controlRevision, run.id);
    assert.equal(store.cursor(), cursor);
    assert.equal(read().controlRevision, undefined);
    const pause = await h.api.app.inject({ method: 'POST', url: '/api/rooms/' + room.id + '/tasks/' + old.id + '/control',
      payload: { action: 'pause', expectedControlRevision: old.controlRevision } });
    assert.equal(pause.statusCode, 200);
    const paused = pause.json<AgentTask>();
    assert.ok(paused.controlRevision && paused.controlRevision !== run.id);
    const updated = read();
    updated.reservedUsd = 0.01;
    store.putRun(updated);
    assert.equal(read().controlRevision, paused.controlRevision);
    const before = store.cursor();
    assert.throws(() => store.tx(() => {
      const retry = read();
      retry.state = 'queued';
      store.putRun(retry);
      assert.notEqual(read().controlRevision, paused.controlRevision);
      throw new Error('rollback');
    }), /rollback/);
    assert.equal(store.cursor(), before);
    assert.equal(read().controlRevision, paused.controlRevision);
    assert.equal(h.api.communications.task(room.id, paused.id).controlRevision, paused.controlRevision);
    // Simulate a lost task projection after the state changed away and back.
    const stale = { ...paused, controlRevision: run.id };
    store.put('agent_tasks', stale);
    const repaired = (await page(h.api, room.id, agent.id)).items[0]!.tasks[0]!;
    assert.equal(repaired.controlRevision, paused.controlRevision);
    assert.equal(store.require<AgentTask>('agent_tasks', stale.id).controlRevision, paused.controlRevision);
    assert.equal(store.list('usage').length, 0);
    // Action-only v1 clients continue to work.
    assert.equal((await h.api.app.inject({ method: 'POST', url: '/api/runs/' + run.id + '/control',
      payload: { action: 'cancel' } })).statusCode, 200);
  } finally { await h.close(); }
});

test('two live clients receive the same inbox events as durable replay through task completion', async () => {
  const h = await harness();
  const streams: EventSource[] = [];
  try {
    const { room, thread, agents } = await setup(h.api);
    const agent = agents[0]!;
    const after = h.api.store.cursor();
    const origin = await h.api.app.listen({ host: '127.0.0.1', port: 0 });
    const streamUrl = new URL('/api/events', origin);
    streamUrl.search = new URLSearchParams({ roomId: room.id, after: String(after) }).toString();
    const clients = [0, 1].map(() => {
      const stream = new EventSource(streamUrl);
      streams.push(stream);
      const frames: { id: string; event: AuditEvent }[] = [];
      stream.onmessage = message => frames.push({ id: message.lastEventId, event: JSON.parse(message.data) as AuditEvent });
      const failures: string[] = [];
      stream.onerror = event => failures.push(event.message ?? 'Event stream disconnected');
      return { stream, frames, failures };
    });
    await until(() => {
      for (const client of clients) assert.deepEqual(client.failures, []);
      return clients.every(({ stream }) => stream.readyState === EventSource.OPEN);
    });
    const communication = await send(h.api, room.id, envelope(thread, [agent]));
    const delivery = (await page(h.api, room.id, agent.id)).items[0]!.deliveries[0]!;
    assert.equal(delivery.communicationId, communication.id);
    const task = await activate(h.api, room.id, delivery, agent);
    await until(() => Boolean(h.api.store.require<AgentTask>('agent_tasks', task.id).responseCommunicationId));
    const replay = await h.api.app.inject({ url: '/api/events/replay?' + streamUrl.searchParams.toString() + '&limit=500' });
    assert.equal(replay.statusCode, 200);
    const { events, nextCursor, hasMore } = replay.json<ReplayPage>();
    assert.equal(hasMore, false);
    assert.ok(events.some(event => event.type === 'run.updated' && (event.data as Run).state === 'completed'));
    assert.ok(events.some(event => event.type === 'task.updated' && (event.data as AgentTask).responseCommunicationId));
    await until(() => clients.every(({ frames }) => frames.some(frame => frame.event.id === nextCursor)));
    for (const { frames } of clients) {
      assert.deepEqual(frames.map(frame => frame.id), events.map(event => String(event.id)));
      assert.deepEqual(frames.map(frame => frame.event), events);
    }
    for (const client of clients) assert.deepEqual(client.failures, []);
    assert.equal(h.api.store.require<Run>('runs', task.runId).invocations, 1);
  } finally {
    for (const stream of streams) stream.close();
    await h.close();
  }
});

test('communication rejects forged authority, scope escapes, disabled activation, stale profiles and live models without partial writes', async () => {
  const h = await harness();
  try {
    const a = await setup(h.api); const b = await setup(h.api, 'Foreign'); const agent = a.agents[0]!;
    for (const patch of [
      { sender: { kind: 'agent', agentId: agent.id } }, { origin: 'human' }, { mentions: [{ kind: 'human', agentId: agent.id }] },
      { mentions: [{ kind: 'agent', agentId: agent.id }, { kind: 'agent', agentId: agent.id }] },
      { mentions: [{ kind: 'agent', agentId: b.agents[0]!.id }] }, { threadId: b.thread.id },
      { body: 'x'.repeat(24001) }, { mentions: [] }, { mentions: Array.from({ length: 9 }, () => ({ kind: 'agent', agentId: randomUUID() })) },
      { body: undefined, sourceMessageId: randomUUID() },
    ]) {
      const count = h.api.store.cursor();
      const response = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/communications`, payload: envelope(a.thread, [agent], patch) });
      assert(response.statusCode >= 400, response.body); assert.equal(h.api.store.cursor(), count);
    }
    const input = envelope(a.thread, [agent]); await send(h.api, a.room.id, input);
    const conflict = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/communications`, payload: { ...input, body: 'changed' } }); assert.equal(conflict.statusCode, 409);
    const delivery = (await page(h.api, a.room.id, agent.id)).items[0]!.deliveries[0]!;
    assert.equal((await h.api.app.inject({ method: 'POST', url: `/api/rooms/${b.room.id}/deliveries/${delivery.id}/activate`, payload: { expectedAgentVersion: 1 } })).statusCode, 404);
    await h.api.app.inject({ method: 'PATCH', url: `/api/rooms/${a.room.id}/agents/${agent.id}`, payload: { expectedVersion: 1, enabled: false } });
    for (const version of [1, 2]) assert((await h.api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/deliveries/${delivery.id}/activate`, payload: { expectedAgentVersion: version } })).statusCode >= 400);
    assert.equal(h.api.store.list('agent_tasks').length, 0); assert.equal(h.api.store.list('runs').length, 0);
    const note = await send(h.api, a.room.id, envelope(a.thread, [a.agents[1]!], { kind: 'note' }));
    const noteDelivery = (await page(h.api, a.room.id, a.agents[1]!.id)).items.find(item => item.communication.id === note.id)!.deliveries[0]!;
    assert.equal((await h.api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/deliveries/${noteDelivery.id}/activate`, payload: { expectedAgentVersion: 1 } })).statusCode, 400);
    const mock = h.api.registry.get('mock-alpha');
    h.api.registry.save({ ...mock, id: 'live-uncredentialed', provider: 'openai', model: 'example-model' });
    const live = h.api.agents.create(a.room.id, { label: 'Live', modelId: 'live-uncredentialed' });
    await send(h.api, a.room.id, envelope(a.thread, [live]));
    const liveDelivery = (await page(h.api, a.room.id, live.id)).items[0]!.deliveries[0]!;
    assert.equal((await h.api.app.inject({ method: 'POST', url: `/api/rooms/${a.room.id}/deliveries/${liveDelivery.id}/activate`, payload: { expectedAgentVersion: 1 } })).statusCode, 400);
    for (const query of ['&after=-1', '&after=9007199254740992', '&limit=101', '&limit=0', '&extra=1']) assert.equal((await h.api.app.inject(`/api/rooms/${a.room.id}/communications?direction=inbox${query}`)).statusCode, 400);
    assert.equal(h.api.store.list('runs').length, 0);
  } finally { await h.close(); }
});

test('owner-authorized agent relay preserves provenance, returns results to agent inbox and bounds causal loops', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api);
    const first = agents[0]!; const second = agents[1]!;
    const run = h.api.engine.create(thread.id, { prompt: 'Produce relayable evidence', mode: 'panel', participants: [{ agentId: first.id }], requestKey: randomUUID() });
    await until(() => h.api.store.require<Run>('runs', run.id).state === 'completed');
    let source = h.api.store.list<Message>('messages', { runId: run.id })[0]!;
    let target = second;
    for (let depth = 0; depth <= 3; depth++) {
      const communication = await send(h.api, room.id, envelope(thread, [target], { body: undefined, sourceMessageId: source.id }));
      assert.equal(communication.depth, depth); assert.equal(communication.body, source.content); assert.equal(communication.sender.kind, 'agent');
      const delivery = (await page(h.api, room.id, target.id)).items.find(item => item.communication.id === communication.id)!.deliveries.find(item => item.agentId === target.id)!;
      const before = h.api.store.list('runs').length; await sleep(40); assert.equal(h.api.store.list('runs').length, before);
      const task = await activate(h.api, room.id, delivery, target);
      await until(() => h.api.communications.task(room.id, task.id).state === 'completed');
      source = h.api.store.require<Message>('messages', h.api.communications.task(room.id, task.id).resultMessageIds[0]!);
      target = target.id === first.id ? second : first;
    }
    const count = h.api.store.list('communications').length;
    const denied = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/communications`, payload: envelope(thread, [target], { body: undefined, sourceMessageId: source.id }) });
    assert.equal(denied.statusCode, 400); assert.equal(h.api.store.list('communications').length, count);
    assert.equal(h.api.store.list<Run>('runs').reduce((sum, item) => sum + item.invocations, 0), 5);
  } finally { await h.close(); }
});

test('newest mailbox pages stay anchored as more messages arrive and survive reopening', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api);
    const other = await setup(h.api, 'Other');
    const ids: string[] = [];
    const address = agents[0]!;
    const newest = '&order=newest&limit=25';
    const inbox = (cursor = 0) => page(h.api, room.id, address.id, 'inbox', newest + '&after=' + cursor);
    const contents = (p: Page) => p.items.map(item => item.communication.id);
    for (let i = 0; i < 28; ++i) {
      const note = await send(h.api, room.id, envelope(thread, [address], { kind: 'note', body: 'Note ' + i }));
      ids.unshift(note.id);
      if (i % 4 === 0) await send(h.api, other.room.id, envelope(other.thread, other.agents));
    }
    const recent = await inbox();
    assert.deepEqual(contents(recent), ids.slice(0, 25));
    assert.equal(recent.hasMore, true);
    assert.equal(recent.nextCursor, recent.items.at(-1)!.cursor);
    assert.equal(recent.order, 'newest');
    const state = await h.api.app.inject('/api/state?protocolVersion=1&roomId=' + room.id);
    assert.equal(state.json().newestMailboxFirst, true);
    const newestId = (await send(h.api, room.id, envelope(thread, [address]))).id;
    await h.reopen();
    const before = h.api.store.cursor();
    const older = await inbox(recent.nextCursor);
    assert.deepEqual(contents(older), ids.slice(25));
    assert.equal(older.hasMore, false);
    const empty = await inbox(older.nextCursor);
    assert.deepEqual(empty.items, []);
    assert.equal(empty.nextCursor, older.nextCursor);
    assert.equal((await inbox()).items[0]?.communication.id, newestId);
    assert.deepEqual(contents(await page(h.api, room.id, undefined, 'outbox', newest)), [newestId, ...ids.slice(0, 24)]);
    assert.deepEqual(contents(await page(h.api, room.id, address.id)), ids.slice().reverse().slice(0, 25));
    assert.deepEqual(contents(await page(h.api, room.id, agents[1]!.id, 'inbox', newest)), []);
    assert.equal(h.api.store.cursor(), before);
    assert.equal(h.api.store.list('runs').length, 0);
    for (const bad of ['&order=sideways', '&order=newest&after=-1', '&order=newest&limit=101']) {
      const response = await h.api.app.inject('/api/rooms/' + room.id + '/communications?direction=inbox' + bad);
      assert.equal(response.statusCode, 400);
    }
  } finally { await h.close(); }
});

test('pages count communications, preserve recipient and task order and isolate human and agent inboxes', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api);
    const other = await setup(h.api, 'Other');
    const recipients = [agents[1]!, agents[0]!];
    const shared = await send(h.api, room.id, envelope(thread, recipients));
    await send(h.api, other.room.id, envelope(other.thread, other.agents));
    const single = await send(h.api, room.id, envelope(thread, [agents[0]!]));
    const first = await page(h.api, room.id, agents[0]!.id, 'inbox', '&limit=1');
    assert.equal(first.hasMore, true);
    assert.deepEqual(first.items.map(item => item.communication.id), [shared.id]);
    const deliveries = first.items[0]!.deliveries;
    assert.deepEqual(deliveries.map(d => d.agentId), recipients.map(a => a.id));
    const tail = await page(h.api, room.id, agents[0]!.id, 'inbox', '&after=' + first.nextCursor);
    assert.deepEqual(tail.items.map(item => item.communication.id), [single.id]);
    assert.equal(tail.hasMore, false);
    assert.deepEqual((await page(h.api, room.id)).items, []);

    // Activate in reverse to distinguish task insertion order from recipient order.
    const secondTask = await activate(h.api, room.id, deliveries[1]!, recipients[1]!);
    const firstTask = await activate(h.api, room.id, deliveries[0]!, recipients[0]!);
    await until(() => [firstTask, secondTask].every(t => h.api.store.require<AgentTask>('agent_tasks', t.id).state === 'completed'));
    const cursor = h.api.store.cursor();
    const inbox = await page(h.api, room.id, agents[1]!.id);
    assert.deepEqual(inbox.items.map(item => item.communication.id), [shared.id]);
    assert.deepEqual(inbox.items[0]!.tasks.map(t => t.id), [firstTask.id, secondTask.id]);
    const sent = await page(h.api, room.id, undefined, 'outbox');
    assert.deepEqual(sent.items.map(item => item.communication.id), [shared.id, single.id]);
    assert.deepEqual(sent.items[0], inbox.items[0]);
    assert.deepEqual(sent.items[1]!.tasks, []);
    assert.deepEqual((await page(h.api, room.id)).items.map(item => item.communication.kind), ['result', 'result']);
    assert.deepEqual((await page(h.api, room.id, undefined, 'inbox', '&order=newest')).items,
      (await page(h.api, room.id)).items.reverse());
    assert.deepEqual((await page(h.api, room.id, agents[0]!.id, 'inbox', '&order=newest')).items,
      sent.items.slice().reverse());
    assert.deepEqual((await page(h.api, other.room.id)).items, []);
    assert.equal(h.api.store.cursor(), cursor);
    assert.equal(h.api.store.list('usage').length, 2);
  } finally { await h.close(); }
});

test('inbox pagination is bounded, read state is nonconsuming and cancellation/interruption do not create automatic retries', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api); const agent = agents[0]!;
    for (let index = 0; index < 26; index++) await send(h.api, room.id, envelope(thread, [agent], { kind: index === 0 ? 'work_request' : 'note' }));
    const first = await page(h.api, room.id, agent.id, 'inbox', '&limit=25'); assert.equal(first.items.length, 25); assert.equal(first.hasMore, true);
    const second = await page(h.api, room.id, agent.id, 'inbox', `&after=${first.nextCursor}&limit=25`); assert.equal(second.items.length, 1); assert.equal(second.hasMore, false);
    assert.equal((await page(h.api, room.id, agent.id, 'inbox', `&after=${second.nextCursor}`)).nextCursor, second.nextCursor);
    assert.deepEqual((await page(h.api, room.id, agent.id, 'inbox', '&limit=25')).items.map(item => item.communication.id), first.items.map(item => item.communication.id));
    const model = h.api.registry.get('mock-alpha'); h.api.registry.save({ ...model, latencyMs: 2500 });
    const delivery = first.items[0]!.deliveries[0]!;
    const task = await activate(h.api, room.id, delivery, agent);
    const beforeCancel = h.api.store.cursor();
    const cancelled = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/tasks/${task.id}/control`, payload: { action: 'cancel' } });
    assert.equal(cancelled.statusCode, 200); assert.equal(cancelled.json<AgentTask>().state, 'cancelled');
    await h.reopen(); await sleep(120);
    const changes = h.api.store.replay(room.id, beforeCancel).filter(e => e.type === 'task.updated' && e.runId === task.runId);
    assert.deepEqual(changes.map(e => (e.data as AgentTask).state), ['cancelled']);
    assert.deepEqual(changes[0]!.data, cancelled.json<AgentTask>());
    assert.equal(h.api.communications.task(room.id, task.id).state, 'cancelled');
    assert.equal((await activate(h.api, room.id, delivery, agent)).id, task.id);
    assert.equal(h.api.store.list('runs').length, 1);
    assert.equal((await h.api.app.inject(`/api/rooms/${randomUUID()}/tasks/${task.id}`)).statusCode, 404);
    const communication = await send(h.api, room.id, envelope(thread, [agent]));
    const pending = (await page(h.api, room.id, agent.id, 'inbox', '&limit=100')).items.find(item => item.communication.id === communication.id)!.deliveries[0]!;
    const interrupted = await activate(h.api, room.id, pending, agent);
    await h.reopen(); await sleep(100);
    assert.equal(h.api.communications.task(room.id, interrupted.id).state, 'interrupted');
    const recoveredRun = h.api.store.require<Run>('runs', interrupted.runId); const invocations = recoveredRun.invocations;
    await activate(h.api, room.id, pending, agent); await sleep(100);
    assert.equal(h.api.store.require<Run>('runs', interrupted.runId).invocations, invocations);
    assert.equal((await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/tasks/${interrupted.id}/control`, payload: { action: 'cancel' } })).statusCode, 200);
  } finally { await h.close(); }
});

for (const repair of ['reopen', 'inbox']) test(`missed completion notifications repair on ${repair} without duplicate results or inference`, async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api); const agent = agents[0]!;
    await send(h.api, room.id, envelope(thread, [agent]));
    const delivery = (await page(h.api, room.id, agent.id)).items[0]!.deliveries[0]!;
    h.api.communications.close(); // Deliberately lose every best-effort projection notification.
    const task = await activate(h.api, room.id, delivery, agent);
    await until(() => h.api.store.require<Run>('runs', task.runId).state === 'completed');
    assert.notEqual(h.api.store.require<AgentTask>('agent_tasks', task.id).state, 'completed');
    assert.equal((await page(h.api, room.id)).items.length, 0);
    if (repair === 'reopen') await h.reopen();
    else {
      const inbox = await page(h.api, room.id, agent.id);
      assert.equal(inbox.items[0]!.tasks[0]!.state, 'completed');
      assert.ok(inbox.items[0]!.tasks[0]!.responseCommunicationId);
      assert.deepEqual(await page(h.api, room.id, agent.id), inbox);
    }
    const recovered = h.api.communications.task(room.id, task.id);
    assert.equal(recovered.state, 'completed'); assert.equal(recovered.resultMessageIds.length, 1); assert.ok(recovered.responseCommunicationId);
    const resultId = recovered.responseCommunicationId;
    for (let index = 0; index < 3; index++) assert.equal(h.api.communications.task(room.id, task.id).responseCommunicationId, resultId);
    await h.reopen();
    assert.equal((await page(h.api, room.id)).items.length, 1);
    assert.equal(h.api.store.require<Run>('runs', task.runId).invocations, 1);
    assert.equal((await activate(h.api, room.id, delivery, agent)).runId, task.runId);
  } finally { await h.close(); }
});

test('activation rollback after staged run creation is atomic, and retry creates only one run', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api); const agent = agents[0]!;
    await send(h.api, room.id, envelope(thread, [agent])); const delivery = (await page(h.api, room.id, agent.id)).items[0]!.deliveries[0]!;
    const cursor = h.api.store.cursor(); const put = h.api.store.put.bind(h.api.store);
    h.api.store.put = ((table, entity) => { if (table === 'agent_tasks') throw new Error('Injected task-write failure'); return put(table, entity); }) as typeof h.api.store.put;
    const failed = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/deliveries/${delivery.id}/activate`, payload: { expectedAgentVersion: 1 } });
    assert.equal(failed.statusCode, 500); assert.equal(h.api.store.cursor(), cursor);
    for (const table of ['runs', 'jobs', 'messages', 'agent_tasks', 'usage'] as const) assert.equal(h.api.store.list(table).length, 0, table);
    assert.equal(h.api.engine.active.size, 0); assert.equal(h.api.store.require<AgentDelivery>('deliveries', delivery.id).taskId, undefined);
    h.api.store.put = put;
    const task = await activate(h.api, room.id, delivery, agent); await until(() => h.api.communications.task(room.id, task.id).state === 'completed');
    assert.equal(h.api.store.list('runs').length, 1); assert.equal(h.api.store.require<Run>('runs', task.runId).invocations, 1);
  } finally { await h.close(); }
});

test('eight-activation lineage ceiling prevents a ninth inference while allowing independent same-model agents', async () => {
  const h = await harness();
  try {
    const { room, thread, agents } = await setup(h.api);
    for (let index = 0; index < 6; index++) agents.push(h.api.agents.create(room.id, { label: `Peer ${index}`, modelId: 'mock-alpha' }));
    const communication = await send(h.api, room.id, envelope(thread, agents));
    const tasks: AgentTask[] = [];
    for (const agent of agents) {
      const delivery = (await page(h.api, room.id, agent.id)).items.find(item => item.communication.id === communication.id)!.deliveries.find(item => item.agentId === agent.id)!;
      tasks.push(await activate(h.api, room.id, delivery, agent));
    }
    await until(() => tasks.every(task => h.api.communications.task(room.id, task.id).state === 'completed'));
    const descendant = await send(h.api, room.id, envelope(thread, [agents[0]!], { replyToCommunicationId: communication.id }));
    const ninth = (await page(h.api, room.id, agents[0]!.id)).items.find(item => item.communication.id === descendant.id)!.deliveries[0]!;
    const response = await h.api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/deliveries/${ninth.id}/activate`, payload: { expectedAgentVersion: 1 } });
    assert.equal(response.statusCode, 409); assert.equal(h.api.store.list('runs').length, 8);
    assert.equal(h.api.store.list<Run>('runs').reduce((sum, run) => sum + run.invocations, 0), 8);
  } finally { await h.close(); }
});
