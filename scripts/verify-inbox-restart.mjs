// Run from a trusted built checkout or verified extracted server package.
// Uses the actual local-mode entrypoint, a fresh private data directory and mock models.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const directory = mkdtempSync(join(tmpdir(), 'polyloquy-inbox-restart-'));
const dbPath = join(directory, 'forum.sqlite');
const host = '127.0.0.1';
const pids = [];
let origin;
let child;
let exited;

async function start() {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  origin = 'http://' + host + ':' + port;
  const env = { FORUM_AUTH_MODE: 'local', FORUM_PORT: String(port), FORUM_DATA_DIR: directory };
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const launched = Date.now();
  child = spawn(process.execPath, ['--max-old-space-size=128', 'dist/server/main.js'], {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  exited = once(child, 'exit');
  // Only the launch wait changes on an emulated CPU. Keep the API deadlines.
  const launchMs = process.argv[2] === '--emulated' ? 75000 : 15000;
  const timeout = AbortSignal.timeout(launchMs);
  const [message] = await Promise.race([
    once(child.stdout, 'data', { signal: timeout }),
    exited.then(() => { throw new Error('Server exited before readiness'); }),
  ]);
  assert.equal(String(message).trim(), 'Polyloquy: ' + origin + ' (local only)');
  assert.equal(readFileSync(dbPath + '.lock', 'utf8'), String(child.pid));
  console.error(JSON.stringify({ launchMs, elapsedMs: Date.now() - launched }));
  pids.push(child.pid);
  assert.equal((await api('/health')).scheduler, true);
}

async function stop() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) assert.ok(child.kill('SIGKILL'));
  await exited;
  child = undefined;
}

async function api(path, data, status = 200, method = data ? 'POST' : 'GET') {
  const response = await fetch(origin + '/api' + path, {
    method, headers: { connection: 'close', ...(data && { 'content-type': 'application/json' }) },
    body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  const value = await response.json();
  assert.equal(response.status, status, path);
  return value;
}

function rows(table) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(row => JSON.parse(row.data));
  } finally { db.close(); }
}

// Exercise a dropped job-to-approval mapping without modifying a live database.
// Only this script's newly created fixture ever receives the fault trigger.
async function verifyFailedBatch(roomId, threadId, agent) {
  const base = '/rooms/' + roomId;
  const sent = await api(base + '/communications', {
    threadId, kind: 'work_request', requestKey: randomUUID(),
    body: '[tool:artifact] Hold the action for review', mentions: [{ kind: 'agent', agentId: agent.id }],
  }, 201);
  const inbox = await api(base + '/communications?agentId=' + agent.id);
  const delivery = inbox.items.find(item => item.communication.id === sent.id).deliveries[0];
  const activate = base + '/deliveries/' + delivery.id + '/activate';
  const input = { expectedAgentVersion: agent.version };
  await stop();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`CREATE TRIGGER reject_incomplete_mapping AFTER UPDATE ON jobs
      WHEN json_extract(NEW.data,'$.state')='waiting_approval' AND EXISTS (
        SELECT 1 FROM approvals WHERE run_id=NEW.run_id AND json_extract(data,'$.jobId')=NEW.id
      ) BEGIN SELECT RAISE(ABORT, 'Failed to save the pending batch'); END`);
  } finally { db.close(); }
  await start();
  const task = await api(activate, input);
  assert.equal(task.state, 'running');
  const inRun = item => item.runId === task.runId;
  const deadline = Date.now() + 12000;
  while (rows('agent_tasks').find(inRun).state !== 'failed') {
    assert.ok(Date.now() < deadline, 'The failed batch did not reach its task');
    await delay(50);
  }
  const statePath = '/state?protocolVersion=1&roomId=' + roomId + '&threadId=' + threadId;
  const before = await api(statePath);
  await stop();
  await start();
  const retries = await Promise.all([api(activate, input), api(activate, input)]);
  for (const retry of retries) {
    assert.equal(retry.id, task.id);
    assert.equal(retry.runId, task.runId);
    assert.equal(retry.state, 'failed');
    assert.equal(retry.responseCommunicationId, undefined);
  }
  const [left, right] = await Promise.all([api(statePath), api(statePath)]);
  assert.deepEqual(left, right);
  for (const key of ['messages', 'runs', 'jobs', 'usage', 'approvals', 'artifacts']) {
    assert.deepEqual(left[key], before[key], key + ' changed across restart');
  }
  const replay = await api('/events/replay?protocolVersion=1&limit=100&roomId=' + roomId);
  assert.equal(replay.hasMore, false);
  const events = replay.events.filter(inRun);
  const states = events.filter(e => e.type === 'task.updated').map(e => e.data.state);
  const invocationCount = rows('runs').find(r => r.id === task.runId).invocations;
  const usage = rows('usage').filter(inRun);
  const approvals = rows('approvals').filter(inRun);
  const completed = events.filter(e => e.type === 'message.updated' && e.data.origin === 'agent' && e.data.status === 'complete');
  const report = {
    states, retries: retries.length, invocationCount, charges: usage.length,
    approvals: approvals.length, approvalEvents: events.filter(e => e.type === 'approval.updated').length,
    completedReplies: completed.length, artifacts: rows('artifacts').filter(inRun).length,
    results: rows('communications').filter(item => item.taskId === task.id).length,
  };
  console.log(JSON.stringify({ failedBatch: report }));
  assert.deepEqual(states, ['queued', 'running', 'failed']);
  assert.equal(invocationCount, 1);
  assert.deepEqual(usage.map(row => row.estimated), [false]);
  assert.deepEqual(left.messages.filter(m => inRun(m) && m.origin === 'agent').map(m => m.status), ['interrupted']);
  assert.deepEqual(left.jobs.filter(inRun).map(j => [j.state, j.error]), [['failed', 'Provider failure: ERR_SQLITE_ERROR']]);
  assert.deepEqual(left.usage.filter(inRun).map(row => row.id), [usage[0].id]);
  assert.equal(left.approvals.filter(inRun).length, 0);
  assert.equal(left.artifacts.filter(inRun).length, 0);
  assert.equal(events.filter(e => e.type === 'artifact.created').length, 0);
  assert.deepEqual([report.approvals, report.approvalEvents, report.completedReplies, report.artifacts, report.results], [0, 0, 0, 0, 0]);
}

console.error('Synthetic restart evidence retained in ' + directory);
try {
  await start();
  const room = await api('/rooms', { name: 'Restart fixture' }, 201);
  const base = '/rooms/' + room.id;
  const thread = await api(base + '/threads', { title: 'Recover once' }, 201);
  const { credentialConfigured, ...model } = (await api('/models')).find(m => m.id === 'mock-alpha');
  assert.equal(model.provider, 'mock');
  assert.equal(credentialConfigured, true);
  await api('/models/mock-alpha', { ...model, latencyMs: 1800 }, 200, 'PUT');
  const agent = await api(base + '/agents', { modelId: model.id, label: 'Reviewer' }, 201);
  const sent = await api(base + '/communications', {
    threadId: thread.id, requestKey: randomUUID(), kind: 'work_request',
    body: 'Keep one result after restart', mentions: [{ kind: 'agent', agentId: agent.id }],
  }, 201);
  const inbox = await api(base + '/communications?agentId=' + agent.id);
  assert.equal(inbox.items[0].communication.id, sent.id);
  assert.equal(rows('runs').length, 0);
  const activate = base + '/deliveries/' + inbox.items[0].deliveries[0].id + '/activate';
  const input = { expectedAgentVersion: agent.version };
  const task = await api(activate, input);
  const control = base + '/tasks/' + task.id + '/control';
  assert.equal(task.state, 'running');
  assert.equal((await api(control, { action: 'pause' })).state, 'paused');
  // The HTTP clients disconnect. Observe settlement independently through SQLite.
  const deadline = Date.now() + 12000;
  while (rows('artifacts').length === 0) {
    assert.ok(Date.now() < deadline, 'The paused invocation did not settle');
    await delay(50);
  }
  assert.equal(rows('jobs')[0].state, 'completed');
  assert.equal(rows('runs')[0].state, 'paused');
  assert.equal(rows('communications').length, 1);
  await stop();
  await start();
  const completed = await api(control, { action: 'resume' });
  assert.equal(completed.state, 'completed');
  await api(control, { action: 'resume' }, 409);
  await stop();
  await start();
  assert.deepEqual(await api(activate, input), completed);
  const results = (await api(base + '/communications')).items;
  const replay = await api('/events/replay?protocolVersion=1&roomId=' + room.id);
  assert.equal(replay.hasMore, false);
  const states = replay.events.filter(e => e.type === 'task.updated').map(e => e.data.state);
  const invocations = rows('runs')[0].invocations;
  const usage = rows('usage').length;
  const artifacts = rows('artifacts').length;
  console.log(JSON.stringify({ pids, states, invocations, usage, artifacts, results: results.length }));
  assert.equal(new Set(pids).size, 3);
  assert.deepEqual(states, ['queued', 'running', 'paused', 'queued', 'completed']);
  assert.deepEqual(results.map(item => item.communication.id), [completed.responseCommunicationId]);
  assert.equal(results[0].communication.parentId, sent.id);
  assert.deepEqual([invocations, usage, artifacts], [1, 1, 1]);
  assert.deepEqual(rows('agent_tasks'), [completed]);
  assert.equal(rows('communications').length, 2);
  assert.equal(rows('deliveries').length, 2);
  await verifyFailedBatch(room.id, thread.id, agent);
} finally {
  await stop();
}
