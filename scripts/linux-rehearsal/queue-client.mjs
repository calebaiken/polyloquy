// Short-lived protocol clients. Only synthetic grants in the lab's private tmpfs.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { stackClient } from './stack-api.mjs';

const root = '/run/pqlive/', control = root + 'client/';
const read = name => JSON.parse(readFileSync(control + name, 'utf8'));
const save = (name, obj) => writeFileSync(control + name, JSON.stringify(obj), { flag: 'wx', mode: 0o600 });
const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const sendOptions = body => ({ body, expect: 201 });
const activate = id => '/deliveries/' + id + '/activate';
const limits = { budgetUsd: 0.1, maxInvocations: 8, maxConcurrent: 4, maxRetries: 2, maxDepth: 2 };
const body = { expectedAgentVersion: 1, limits };

export async function setup(send, a, b) {
  for (const field of ['id', 'epoch', 'workspaceId', 'accountId']) {
    assert.ok(a.session[field] && a.session[field] === b.session[field]);
  }
  const room = (await send('/rooms', a, sendOptions({ name: 'Disconnected work' }))).id;
  const path = '/rooms/' + room;
  const thread = (await send(path + '/threads', a, sendOptions({ title: 'Queue continuity' }))).id;
  const snapshot = '/state?protocolVersion=1&view=native-v1&roomId=' + room + '&threadId=' + thread;
  const { credentialConfigured, ...model } = (await send(snapshot, a)).models.find(m => m.id === 'mock-alpha');
  assert.ok(credentialConfigured && model.provider === 'mock');
  await send('/models/mock-alpha', a, { method: 'PUT', body: { ...model, latencyMs: 2000,
    pricing: { inputPerMillion: 1, outputPerMillion: 1 } } });
  const agents = [];
  for (let i = 0; i < 8; i++) {
    const agent = await send(path + '/agents', a, sendOptions({ modelId: 'mock-alpha', label: 'Reader ' + i }));
    assert.equal(agent.version, 1);
    agents.push(agent.id);
  }
  const before = await send(snapshot, b);
  assert.equal(before.runs.length, 0);
  const scope = { room, thread, snapshot, path, agents };
  const record = { room, thread, agency: a.session.id, epoch: a.session.epoch, a: a.session.deviceId,
    b: b.session.deviceId, cursor: before.eventCursor };
  return { scope, record };
}

export async function prepare(send, issuer, first, second, a, b) {
  const { scope, record } = await setup(send, a, b);
  save('scope', { ...scope, issuer });
  for (const [name, client, device] of [['a', first, a], ['b', second, b]]) {
    save(name + '-0', { client, refresh: device.refresh, session: device.session, cursor: record.cursor });
  }
  return record;
}

async function open(send, issuer, saved) {
  assert.match(issuer, /^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[0-9a-f-]{36}$/);
  const response = await fetch(issuer + '/protocol/openid-connect/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    body: new URLSearchParams({ client_id: saved.client, grant_type: 'refresh_token', refresh_token: saved.refresh }),
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.access_token && data.refresh_token && data.refresh_token !== saved.refresh);
  saved.refresh = data.refresh_token;
  const device = { token: data.access_token };
  device.session = await send('/session', device);
  assert.deepEqual(device.session, saved.session);
  return (path, options) => send(path, device, options);
}

// The agency admits 32 requests per burst, replenished at eight per second.
// Leave time between phases without serializing the eight concurrent activations.
const waitForBurst = () => delay(4100);

export async function submit(request, scope, turn) {
  await waitForBurst();
  const { agents, path, thread } = scope;
  const message = { requestKey: randomUUID(), threadId: thread, kind: 'work_request',
    body: 'Independent bounded batch ' + turn, mentions: agents.map(agentId => ({ kind: 'agent', agentId })) };
  const sent = await request(path + '/communications', sendOptions(message));
  return activateBatch(request, scope, message, sent);
}

export async function activateBatch(request, { agents, path }, message, sent) {
  const extra = await request(path + '/communications', sendOptions({ ...message, requestKey: randomUUID(),
    replyToCommunicationId: sent.id, body: 'Beyond this lineage', mentions: message.mentions.slice(0, 1) }));
  const { items } = await request(path + '/communications?direction=outbox&limit=100');
  const find = id => items.find(i => i.communication.id === id).deliveries;
  const deliveries = find(sent.id);
  assert.deepEqual(deliveries.map(d => d.agentId), agents);
  assert.ok(deliveries.every(d => d.status === 'delivered' && !d.taskId));
  const ids = deliveries.map(d => d.id);
  const tasks = await Promise.all(ids.map(id => request(path + activate(id), { body })));
  assert.equal(tasks.filter(t => t.state === 'running').length, 4);
  assert.equal(tasks.filter(t => t.state === 'queued').length, 4);
  return { message, sent, ids, ninth: find(extra.id)[0].id, tasks: tasks.map(t => t.id) };
}

export async function replay(request, room, prior, head) {
  let cursor = prior;
  const events = [];
  for (let i = 0; i < 64; i++) {
    const page = await request('/events/replay?protocolVersion=1&roomId=' + room + '&after=' + cursor + '&limit=23');
    assert.ok(page.protocolVersion === 1 && page.roomId === room && page.headCursor === head &&
      page.events.length > 0 && page.events.length <= 23);
    for (const event of page.events) {
      assert.ok(event.id > cursor && event.id <= head && event.roomId === room);
      events.push([event.id, event.type]);
      cursor = event.id;
    }
    assert.equal(cursor, page.nextCursor);
    if (!page.hasMore) {
      assert.ok(i > 0 && cursor === head);
      return events;
    }
  }
  throw new Error('Replay did not terminate');
}

export async function reconnect(request, scope, saved, turn) {
  const state = await request(scope.snapshot);
  const events = await replay(request, scope.room, saved.cursor, state.eventCursor);
  const { items, hasMore } = await request(scope.path + '/communications?limit=100');
  const count = turn * 8;
  assert.ok(!hasMore && items.length === count && state.runs.length === count && state.jobs.length === count &&
    state.usage.length === count && state.artifacts.length === count && state.approvals.length === 0);
  const projection = [
    state.runs.map(r => [r.id, r.state, r.invocations, Math.round(r.spentUsd * 1e6)]),
    state.messages.map(m => [m.id, m.content]),
    state.usage.map(u => [u.id, u.runId, u.jobId, u.inputTokens, u.outputTokens]),
    items.map(({ communication: c }) => [c.id, c.taskId, c.sourceMessageId, c.body]),
  ];
  const result = { prior: saved.cursor, head: state.eventCursor, events: events.length,
    replay: hash(events), projection: hash(projection) };
  saved.cursor = state.eventCursor;
  return result;
}

export async function retry(request, { path }, batch) {
  await waitForBurst();
  assert.deepEqual(await request(path + '/communications', sendOptions(batch.message)), batch.sent);
  for (const [i, id] of batch.ids.entries()) {
    const task = await request(path + activate(id), { body });
    assert.equal(task.id, batch.tasks[i]);
    assert.ok(task.state === 'completed' && task.responseCommunicationId);
  }
  await request(path + activate(batch.ids[0]), { body: { ...body, expectedAgentVersion: 2 }, expect: 409 });
  await request(path + activate(batch.ninth), { body, expect: 409 });
}

async function run() {
  assert.ok(process.platform === 'linux' && userInfo().username === 'pqclient' &&
    readdirSync('/sys/class/net').join() === 'lo' && process.env.NODE_EXTRA_CA_CERTS === root + 'issuer.crt' &&
    !process.env.NODE_TLS_REJECT_UNAUTHORIZED && lstatSync(root + 'guest').uid === 0 &&
    readFileSync(root + 'guest', 'utf8').trim() === 'PQ-DISPOSABLE-1215');
  assert.throws(() => readdirSync('/var/lib/polyloquy'), { code: 'EACCES' });
  const [mode, name, number] = process.argv.slice(2);
  assert.match(name, /^[ab]$/);
  assert.match(number, /^[1-4]$/);
  const turn = Number(number);
  const scope = read('scope');
  let step = 0;
  while (existsSync(control + name + '-' + (step + 1))) step++;
  const saved = read(name + '-' + step);
  const { send } = stackClient('https://127.0.0.1:8443', readFileSync(root + 'nginx/agency.crt'));
  const request = await open(send, scope.issuer, saved);
  let result;
  if (mode === 'submit') save('batch-' + turn, await submit(request, scope, turn));
  else if (mode === 'reopen') result = await reconnect(request, scope, saved, turn);
  else if (mode === 'retry') await retry(request, scope, read('batch-' + turn));
  else throw new Error('Unknown action');
  save(name + '-' + (step + 1), saved);
  if (result) console.log(JSON.stringify(result));
}

if (import.meta.main) run().catch(error => {
  // Never print arguments, HTTP bodies, tokens or assertion contents.
  const line = error.stack?.match(/queue-client\.mjs:(\d+):/)?.[1];
  console.error('PQ-QUEUE-FAILED client line', Number(line || 0));
  process.exitCode = 1;
});
