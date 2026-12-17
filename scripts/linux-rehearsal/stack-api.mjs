// Real HTTPS requests shared by the networkless issuer test and the local process check.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as https } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

function check(value) { assert.ok(value); }

export function stackClient(origin, ca) {
  const url = new URL(origin);
  assert.equal(url.origin, origin);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'https:');
  const port = Number(url.port);
  check(port >= 1024 && port <= 65535 && Buffer.isBuffer(ca) && ca.length > 0);
  async function send(path, device, { body, method = body ? 'POST' : 'GET', headers = {}, stream = false, expect = 200 } = {}) {
    const all = { ...headers };
    if (device) {
      all.authorization = 'Bearer ' + device.token;
      if (path !== '/session') {
        const session = device.session;
        all['X-Polyloquy-Agency'] = session.id;
        all['X-Polyloquy-Workspace'] = session.workspaceId;
        all['X-Polyloquy-Epoch'] = session.epoch;
      }
    }
    if (body) all['Content-Type'] = 'application/json';
    const response = await new Promise((resolve, reject) => {
      const req = https({ hostname: '127.0.0.1', port, ca, agent: false, rejectUnauthorized: true,
        path: '/api' + path, headers: all, method,
        signal: AbortSignal.timeout(stream ? 30000 : 15000) }, resolve);
      req.once('error', reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
    const status = response.statusCode;
    assert.equal(status, expect);
    if (stream) return response;
    let bytes = '';
    for await (const chunk of response.setEncoding('utf8')) {
      bytes += chunk;
      check(bytes.length < 1024 * 1024);
    }
    if (expect >= 400) return;
    assert.equal(response.headers['cache-control'], 'no-store, no-transform');
    return JSON.parse(bytes);
  }

  async function openReplay(room, device, prior, next) {
    // A different query cursor makes dropping Last-Event-ID observable.
    const stream = await send('/events?protocolVersion=1&roomId=' + room + '&after=0', device,
      { headers: { 'Last-Event-ID': prior }, stream: true });
    assert.equal(stream.headers['x-polyloquy-sync-version'], '1');
    assert.equal(stream.headers['content-type'], 'text/event-stream');
    let frames = '', closed = false, revoking = false;
    const ended = new Promise(resolve => {
      stream.on('error', () => {}); // A revoked stream may terminate without a final chunk.
      stream.once('close', () => { closed = true; resolve(revoking); });
    });
    stream.setEncoding('utf8').on('data', part => {
      frames += part;
      if (frames.length > 1024 * 1024) stream.destroy();
    });
    const deadline = performance.now() + 8000;
    while (!frames.includes(': connected\n\n')) {
      check(!closed && performance.now() < deadline);
      await delay(50);
    }
    const ids = Array.from(frames.matchAll(/^id: (\d+)$/gm), m => Number(m[1]));
    assert.deepEqual(ids, next);
    return async revoke => {
      check(!closed);
      revoking = true;
      const start = performance.now();
      const result = await revoke();
      check(result.revoked && result.idpCleanup === 'pending');
      check(await Promise.race([ended, delay(6000, false, { ref: false })]));
      check(performance.now() - start < 6500 && !frames.includes('heartbeat'));
    };
  }

  async function probe() {
    await send('/session', null, { expect: 401 });
    await send('/session', null, { headers: { origin: 'https://example.invalid' }, expect: 403 });
    await send('/session', null, { headers: { host: '127.0.0.1:1' }, expect: 421 });
  }

  async function exercise(a, b, { restart, interrupt, mark, unattended }) {
    assert.notEqual(a.session.deviceId, b.session.deviceId);
    for (const field of ['id', 'accountId', 'workspaceId', 'epoch']) {
      check(a.session[field] && a.session[field] === b.session[field]);
    }
    const room = (await send('/rooms', a, { expect: 201, body: { name: 'Supervised laboratory' } })).id;
    const path = '/rooms/' + room;
    const thread = (await send(path + '/threads', a, { expect: 201, body: { title: 'Offline exercise' } })).id;
    const agent = await send(path + '/agents', a, { expect: 201, body: { modelId: 'mock-alpha', label: 'Analyst' } });
    const snapshot = '/state?protocolVersion=1&view=native-v1&roomId=' + room + '&threadId=' + thread;
    const message = { requestKey: randomUUID(), threadId: thread, kind: 'work_request',
      body: 'Bounded mock ' + randomUUID(), mentions: [{ kind: 'agent', agentId: agent.id }] };
    const sent = await send(path + '/communications', a, { expect: 201, body: message });
    const inbox = await send(path + '/communications?agentId=' + agent.id, b);
    const [item] = inbox.items;
    assert.equal(item.communication.id, sent.id);
    const passive = await send(snapshot, b);
    assert.deepEqual(passive.runs, []);
    const latencyMs = 2000;
    async function priceMock(state) {
      const { credentialConfigured, ...model } = state.models.find(m => m.id === 'mock-alpha');
      check(credentialConfigured && model.provider === 'mock');
      await send('/models/mock-alpha', b, { method: 'PUT', body: { ...model, latencyMs,
        pricing: { inputPerMillion: 1, outputPerMillion: 1 } } });
    }
    if (unattended) await priceMock(passive);
    mark('PASSIVE');
    const activation = path + '/deliveries/' + item.deliveries[0].id + '/activate';
    const body = { expectedAgentVersion: agent.version };
    const task = await send(activation, b, { body });
    if (unattended) {
      assert.equal(task.state, 'running');
      await unattended();
    }
    const taskPath = path + '/tasks/' + task.id;
    const deadline = performance.now() + 30000;
    let completed;
    do {
      await delay(250);
      completed = await send(taskPath, a);
      check(performance.now() < deadline);
    } while (completed.state === 'running');
    assert.equal(completed.state, 'completed');
    const before = await send(snapshot, a);
    check(before.runs.length === 1 && before.runs[0].invocations === 1 &&
      before.usage.length === 1 && before.jobs.length === 1 && before.artifacts.length === 1);
    mark('WORK-COMPLETE');
    await restart();
    assert.equal((await send(path + '/communications', a, { expect: 201, body: message })).id, sent.id);
    assert.deepEqual(await send(activation, b, { body }), completed);
    async function verifySnapshot(device, expected) {
      const after = await send(snapshot, device);
      for (const field of ['runs', 'jobs', 'messages', 'usage', 'artifacts', 'agents', 'approvals']) {
        assert.deepEqual(after[field], expected[field]);
      }
      assert.deepEqual(await send(taskPath, device), completed);
    }
    await verifySnapshot(a, before);
    await verifySnapshot(b, before);
    mark('RETRIED');

    // A second, independently addressed request. Keep the shipped mock adapter
    // intact. Its simulated price makes an omitted or duplicate estimate visible.
    if (!unattended) await priceMock(before);
    const second = { ...message, requestKey: randomUUID(), body: 'Observe interrupted output. '.repeat(64).trim() };
    const pending = await send(path + '/communications', a, { expect: 201, body: second });
    const entries = (await send(path + '/communications?agentId=' + agent.id, b)).items;
    const delivery = entries.find(i => i.communication.id === pending.id).deliveries[0];
    check(!delivery.taskId && delivery.id !== item.deliveries[0].id);
    const activate = path + '/deliveries/' + delivery.id + '/activate';
    const started = await send(activate, b, { body });
    check(started.state === 'running' && started.id !== completed.id && started.runId !== completed.runId);
    const inFlight = await send(snapshot, a);
    const run = inFlight.runs.find(r => r.id === started.runId);
    const job = inFlight.jobs.find(j => j.runId === run.id);
    check(run.state === 'running' && run.invocations === 1 && run.reservedUsd > 0 &&
      job.state === 'running' && job.attempts === 1 && job.reservedUsd === run.reservedUsd &&
      inFlight.usage.length === 1 && inFlight.messages.some(m => m.id === job.messageId && m.status === 'streaming'));
    mark('IN-FLIGHT');
    await interrupt();
    const secondPath = path + '/tasks/' + started.id;
    const recovered = await send(secondPath, a);
    check(recovered.id === started.id && recovered.runId === run.id && recovered.state === 'interrupted' &&
      !recovered.responseCommunicationId && recovered.communicationId === pending.id);
    const settled = await send(snapshot, b);
    for (const field of ['runs', 'jobs', 'messages', 'usage', 'artifacts', 'agents', 'approvals']) {
      assert.deepEqual(settled[field].slice(0, before[field].length), before[field]);
    }
    const [, stopped] = settled.runs, [, attempt] = settled.jobs, [, estimate] = settled.usage;
    const partial = settled.messages.find(m => m.id === job.messageId);
    check(settled.runs.length === 2 && settled.jobs.length === 2 && settled.usage.length === 2 &&
      settled.artifacts.length === 1 && settled.approvals.length === 0 &&
      stopped.id === run.id && stopped.state === 'interrupted' && stopped.invocations === 1 &&
      attempt.id === job.id && attempt.state === 'interrupted' && attempt.attempts === 1 &&
      attempt.accountedAttempt === 1 && attempt.reservedUsd === 0 && stopped.reservedUsd === 0 &&
      partial.status === 'interrupted' && partial.content.length > 0 && partial.runId === run.id &&
      estimate.estimated && estimate.runId === run.id && estimate.jobId === job.id &&
      estimate.costUsd === run.reservedUsd && stopped.spentUsd === estimate.costUsd);
    assert.deepEqual(recovered.resultMessageIds, [partial.id]);
    // Retry both commands through the proxy. Neither retry is permission to resume.
    assert.deepEqual(await send(path + '/communications', a, { expect: 201, body: second }), pending);
    assert.deepEqual(await send(activate, b, { body }), recovered);
    await delay(latencyMs + 500); // Outlast a second mock call, even if scheduled on the next tick.
    async function confirm(device) {
      await verifySnapshot(device, settled);
      assert.deepEqual(await send(secondPath, device), recovered);
    }
    await confirm(a);
    await confirm(b);
    mark('INTERRUPTED');
    const page = await send('/events/replay?protocolVersion=1&roomId=' + room + '&after=0&limit=500', b);
    check(!page.hasMore && page.events.length >= 2);
    const ids = page.events.map(e => e.id);
    const disconnect = await openReplay(room, a, ids[0], ids.slice(1));
    mark('STREAM');
    await disconnect(() => send('/devices/' + a.session.deviceId + '/revoke', b, { body: {} }));
    await send('/session', a, { expect: 401 });
    await confirm(b);
    const devices = (await send('/devices', b)).items;
    check(devices.length === 2 && devices.find(d => d.id === a.session.deviceId)?.state === 'revoked' &&
      devices.find(d => d.id === b.session.deviceId)?.state === 'active');
    // Only non-secret identifiers leave the driver. The host cross-checks the stopped database.
    return { confirm, record: { agency: b.session.id, epoch: b.session.epoch,
      revoked: a.session.deviceId, active: b.session.deviceId, room, thread, task: completed.id,
      sent: sent.id, result: completed.responseCommunicationId, run: before.runs[0].id,
      interrupted: { task: started.id, run: run.id, sent: pending.id, message: partial.id, job: job.id },
      cursor: ids[0], last: ids.at(-1), delivered: ids.length - 1 } };
  }
  return { send, probe, exercise };
}
