// Opt-in two-client Windows rehearsal. Hold an actual POST across another
// client's resume and pause. HTTP status and the stopped database must agree.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy, until } from '../support/loopback-proxy.mjs';
import { verifyProxy } from './check-queue.mjs';
import { stackClient } from './stack-api.mjs';
import { compile, faultBridge, launch } from './check-flutter-queue.mjs';

function audit(path, devices, revisions) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const rows = table => db.prepare('SELECT data FROM ' + table).all().map(r => JSON.parse(r.data));
    function single(table) {
      const list = rows(table);
      assert.equal(list.length, 1);
      return list[0];
    }
    const run = single('runs'), task = single('agent_tasks'), job = single('jobs');
    const approval = single('approvals'), charge = single('usage');
    assert.ok(run.id === task.runId && job.runId === run.id && approval.runId === run.id &&
      approval.jobId === job.id && charge.runId === run.id && charge.jobId === job.id);
    assert.ok(run.invocations === 1 && job.attempts === 1 && job.accountedAttempt === 1 && charge.costUsd === 0);
    assert.equal(approval.state, 'denied');
    assert.equal(approval.result, 'Run cancelled');
    assert.equal(rows('artifacts').length, 0);
    assert.ok(run.state === 'cancelled' && task.state === 'cancelled' && job.state === 'cancelled');
    assert.equal(task.controlRevision, revisions.at(-1));
    assert.equal(run.controlRevision, task.controlRevision);
    const events = type => db.prepare('SELECT data FROM events WHERE type=? ORDER BY id').all(type)
      .map(row => JSON.parse(row.data));
    const [owner, peer] = devices.map(d => d.id);
    const results = events('security.command_result').filter(row => row.route.endsWith('/control'));
    const runRoute = '/api/runs/:id/control';
    const taskRoute = '/api/rooms/:roomId/tasks/:id/control';
    assert.deepEqual(results.map(row => [row.deviceId, row.route, row.statusCode]), [
      [owner, runRoute, 200], [owner, runRoute, 200], [owner, runRoute, 200], [peer, taskRoute, 409],
      [owner, runRoute, 200], [owner, runRoute, 200], [peer, runRoute, 409], [owner, runRoute, 200],
    ]);
    const attempts = events('security.command_attempt').filter(row => row.route.endsWith('/control'));
    assert.deepEqual(attempts.map(row => row.requestId), results.map(row => row.requestId));
    assert.equal(new Set(results.map(row => row.requestId)).size, 8);
    for (const type of ['run.updated', 'task.updated']) {
      const changes = events(type).filter(row => ['paused', 'cancelled'].includes(row.state));
      assert.deepEqual(changes.map(r => r.controlRevision), revisions);
      assert.deepEqual(changes.map(r => r.state), ['paused', 'paused', 'paused', 'cancelled']);
    }
    return { controls: results.length, conflicts: 2, revisions: revisions.length, invocations: run.invocations,
      usageRecords: 1, artifacts: 0, approval: approval.state, finalState: task.state };
  } finally { db.close(); }
}

export async function verifyControlRace({ root, source, env, certificate, start, stop, enroll }, nginx, engine) {
  const devices = [await enroll(source), await enroll(source)];
  const backend = new URL(await start(source));
  const ca = readFileSync(certificate('agency').cert);
  const db = join(source, 'forum.sqlite');
  let hold, proxy;
  const readers = [], statuses = [];
  const bridge = await faultBridge(backend, devices, (index, method, path, reply) => {
    if (index === 1 && method === 'POST') statuses.push(reply.statusCode);
    if (reply.statusCode === 429) statuses.push(429);
  }, (index, path) => {
    if (index !== 1 || !hold || path !== hold.path || hold.received) return;
    hold.received = true;
    return hold.gate.promise;
  });
  try {
    proxy = await startTestProxy({ root, env, nginx, backend: bridge.endpoint, ca });
    const { send } = stackClient(proxy.origin, ca);
    for (const device of devices) device.session = await send('/session', device);
    const post = (path, body, expect = 200) => send(path, devices[0], { body, expect });
    const room = (await post('/rooms', { name: 'Control concurrency' }, 201)).id;
    const prefix = '/rooms/' + room;
    const thread = (await post(prefix + '/threads', { title: 'Pending review' }, 201)).id;
    const agent = await post(prefix + '/agents', { modelId: 'mock-alpha', label: 'Analyst' }, 201);
    await post(prefix + '/communications', { threadId: thread, requestKey: randomUUID(), kind: 'work_request',
      body: '[tool:artifact] Request an artifact for owner review.', mentions: [{ kind: 'agent', agentId: agent.id }] }, 201);
    const inbox = await send(prefix + '/communications?agentId=' + agent.id, devices[0]);
    const delivery = inbox.items[0].deliveries[0];
    const task = await post(prefix + '/deliveries/' + delivery.id + '/activate', { expectedAgentVersion: agent.version });
    const taskPath = prefix + '/tasks/' + task.id;
    const runPath = '/runs/' + task.runId + '/control';
    const current = () => send(taskPath, devices[0]);
    await until(async () => (await current()).state === 'waiting_approval', 'pending approval');
    const paused = await post(runPath, { action: 'pause', expectedControlRevision: (await current()).controlRevision });
    const revisions = [paused.controlRevision];
    assert.ok(paused.state === 'paused' && paused.controlRevision);
    for (const [i, device] of devices.entries()) {
      const folder = join(root, 'reader-' + i);
      mkdirSync(folder, { mode: 0o700 });
      const setup = exportNativeSetup(db, { origin: proxy.origin, platform: 'windows', deviceId: device.id,
        redirectUri: 'http://127.0.0.1:' + (18282 + i) + '/callback' });
      const reader = launch(engine, env, folder, { setup, access: device.token, cert: ca.toString('utf8'),
        room, thread, run: task.runId });
      readers.push(reader);
      assert.deepEqual(await reader.receive(), { state: 'paused', revision: paused.controlRevision });
    }
    const [owner, peer] = readers;
    assert.ok(owner.pid && peer.pid && owner.pid !== peer.pid);
    for (const [action, path] of [['staleTask', taskPath + '/control'], ['staleRun', runPath]]) {
      // Replenish the existing 32-request burst before each race. Never
      // serialize the competing writes or retry a rejected control.
      await delay(4100);
      hold = { path: '/api' + path, gate: Promise.withResolvers() };
      peer.tell({ action });
      await until(() => hold.received, 'held peer command');
      owner.tell({ action: 'cycle' });
      const newer = await owner.receive();
      assert.ok(newer.state === 'paused' && newer.revision && !revisions.includes(newer.revision));
      revisions.push(newer.revision);
      hold.gate.resolve();
      hold = undefined;
      assert.equal((await peer.receive()).refused, true);
      peer.tell({ action: 'read' });
      assert.deepEqual(await peer.receive(), newer);
    }
    await delay(3000);
    const snapshot = await send('/state?protocolVersion=1&view=native-v1&roomId=' + room + '&threadId=' + thread, devices[0]);
    assert.equal(snapshot.runs[0].state, 'paused');
    assert.equal(snapshot.runs[0].controlRevision, revisions.at(-1));
    assert.deepEqual(snapshot.approvals.map(a => [a.runId, a.state]), [[task.runId, 'pending']]);
    assert.deepEqual(snapshot.artifacts, []);
    owner.tell({ action: 'cancel' });
    const final = await owner.receive();
    assert.ok(final.state === 'cancelled' && final.revision && !revisions.includes(final.revision));
    revisions.push(final.revision);
    peer.tell({ action: 'read' });
    assert.deepEqual(await peer.receive(), final);
    for (const reader of readers) reader.tell({ action: 'end' });
    await Promise.all(readers.map(reader => reader.finish()));
    assert.deepEqual(statuses, [409, 409]);
    assert.equal(bridge.writes, 13);
    await stop();
    return { ...audit(db, devices, revisions), issuer: 'synthetic', engines: 2 };
  } finally {
    hold?.gate.resolve();
    await Promise.all(readers.map(reader => reader.abort()));
    await proxy?.close();
    await bridge.close();
  }
}

if (import.meta.main) {
  const [nginx, sdk, option, ...extra] = process.argv.slice(2);
  verifyProxy(nginx);
  assert.ok(isAbsolute(sdk) && !extra.length && (!option || option === '--split-kernel'));
  try {
    const result = await withTestAgency(fixture =>
      verifyControlRace(fixture, nginx, compile(fixture.root, sdk, 'windows_controls', !!option)));
    console.log(JSON.stringify(result));
  } catch (error) {
    const line = error.stack?.match(/check-control-race\.mjs:(\d+):/)?.[1];
    const detail = /^Flutter queue check at lines [0-9,]*$/.test(error.message) ? error.message : error.code;
    console.error('Control check failed at', line, detail);
    process.exitCode = 1;
  }
}
