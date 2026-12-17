// Only the isolated restore exercise imports this module. The child deliberately
// exits during a committed stream update. No bearer or secret goes in argv.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../dist/server/app.js';

const exitAtDelta = 86;

async function worker() {
  const { directory, issuer, audience, secret, bearer, binding, path, body } =
    JSON.parse(readFileSync(0, 'utf8'));
  assert.equal(realpathSync.native(directory), directory);
  const parent = dirname(directory);
  assert.equal(basename(directory), 'agency');
  assert.ok(process.platform === 'win32'
    ? /^dr-[\w-]{6}$/.test(basename(parent)) &&
      /^keycloak-postgres-runtime-[0-9a-f-]{36}$/.test(basename(dirname(parent)))
    : process.platform === 'linux' && parent === '/var/lib/pqlive');
  assert.match(issuer, /^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[a-f0-9-]{36}$/);
  assert.match(path, /^\/rooms\/[0-9a-f-]{36}\/deliveries\/[0-9a-f-]{36}\/activate$/);
  const dbPath = join(directory, 'forum.sqlite');
  assert.ok(existsSync(dbPath) && !existsSync(dbPath + '.lock'));
  const app = await createApp({ dbPath, workspaceRoot: join(directory, 'workspaces'),
    oidc: { issuer, audience, introspectionClientId: audience, introspectionSecret: secret } });
  try {
    assert.equal(app.registry.get('mock-alpha').provider, 'mock');
    assert.deepEqual(app.store.list('agents').map(a => a.modelId), ['mock-alpha']);
    assert.deepEqual(app.store.list('runs').map(r => r.state), ['completed']);
    app.store.events.on('event', event => {
      if (event.type === 'message.updated' && event.data.status === 'streaming' && event.data.content) {
        process.exit(exitAtDelta);
      }
    });
    const result = await app.app.inject({ method: 'POST', url: '/api' + path, payload: body, headers: {
      authorization: 'Bearer ' + bearer, 'x-polyloquy-agency': binding.id, 'x-polyloquy-epoch': binding.epoch,
      'x-polyloquy-workspace': binding.workspaceId,
    } });
    assert.equal(result.statusCode, 200);
    await delay(15000);
    throw Error('Missed the committed stream');
  } finally { await app.app.close(); }
}

if (import.meta.main) {
  try { await worker(); } catch { process.exitCode = 1; }
}

export async function prepareWork({ peer, send, api, app, binding, before, agent, room, thread }) {
  const other = api(app, peer.session.access_token, binding);
  const device = await other('/session');
  assert.notEqual(device.deviceId, (await send('/session')).deviceId);
  const { credentialConfigured, ...model } = before.models.find(m => m.id === 'mock-alpha');
  assert.ok(credentialConfigured && model.provider === 'mock');
  await send('/models/mock-alpha', { ...model, latencyMs: 1500,
    pricing: { inputPerMillion: 1, outputPerMillion: 2 } }, 200, 'PUT');
  const base = '/rooms/' + room.id;
  const message = { requestKey: randomUUID(), kind: 'work_request', threadId: thread.id,
    body: 'Inspect a saved partial reply. '.repeat(60).trim(), mentions: [{ kind: 'agent', agentId: agent.id }] };
  const sent = await other(base + '/communications', message, 201);
  const [item] = (await send(base + '/communications?agentId=' + agent.id)).items;
  assert.equal(item.communication.id, sent.id);
  assert.ok(!item.deliveries[0].taskId);
  const revoke = await send('/devices/' + device.deviceId + '/revoke', {});
  assert.ok(revoke.revoked && revoke.idpCleanup === 'pending');
  await other('/session', undefined, 401);
  return { base, message, sent, path: base + '/deliveries/' + item.deliveries[0].id + '/activate',
    body: { expectedAgentVersion: agent.version } };
}

export function interruptWork({ directory, issuer, audience, secret, bearer, binding, work, check }) {
  const env = { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS ?? join(dirname(directory), 'issuer.crt') };
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LANG']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--v8-pool-size=1', fileURLToPath(import.meta.url)], {
    input: JSON.stringify({ directory, issuer, audience, secret, bearer, binding, path: work.path, body: work.body }),
    env, windowsHide: true, timeout: 90000, stdio: ['pipe', 'ignore', 'ignore'],
  });
  check(result.status === exitAtDelta, 'Recovery worker missed committed output');
  const source = join(directory, 'forum.sqlite');
  assert.equal(readFileSync(source + '.lock', 'utf8'), String(result.pid));
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const [task] = db.prepare('SELECT data FROM agent_tasks').all().map(row => JSON.parse(row.data));
    const row = (table, id) => JSON.parse(db.prepare('SELECT data FROM ' + table + ' WHERE id=?').get(id).data);
    const run = row('runs', task.runId);
    const job = JSON.parse(db.prepare('SELECT data FROM jobs WHERE run_id=?').get(run.id).data);
    const partial = row('messages', job.messageId);
    assert.ok(task.communicationId === work.sent.id && task.state === 'running' &&
      run.state === 'running' && run.invocations === 1 && run.reservedUsd > 0 && job.attempts === 1 &&
      job.state === 'running' && job.reservedUsd === run.reservedUsd &&
      partial.status === 'streaming' && partial.content && partial.runId === run.id);
    return { task, partial, job, run };
  } finally { db.close(); }
}

export async function checkWork({ send, work, interrupted, before, state }) {
  const { task, partial, job, run } = interrupted;
  const taskPath = work.base + '/tasks/' + task.id;
  const result = await send(taskPath);
  assert.ok(result.state === 'interrupted' && result.runId === run.id && !result.responseCommunicationId);
  assert.deepEqual(result.resultMessageIds, [partial.id]);
  const settled = await send(state);
  for (const key of ['agents', 'messages', 'usage', 'runs', 'jobs', 'approvals', 'artifacts']) {
    assert.deepEqual(settled[key].slice(0, before[key].length), before[key]);
  }
  const charge = settled.usage.at(-1), stopped = settled.runs.at(-1), attempt = settled.jobs.at(-1);
  const saved = settled.messages.find(m => m.id === partial.id);
  assert.ok(settled.usage.length === 3 && settled.runs.length === 2 && settled.jobs.length === before.jobs.length + 1 &&
    settled.approvals.length === 1 && settled.artifacts.length === 1 &&
    stopped.id === run.id && stopped.state === 'interrupted' && stopped.invocations === 1 &&
    attempt.id === job.id && attempt.attempts === 1 && attempt.accountedAttempt === 1 &&
    attempt.state === 'interrupted' && attempt.reservedUsd === 0 && stopped.reservedUsd === 0 &&
    charge.estimated && charge.jobId === job.id && charge.runId === run.id &&
    charge.costUsd === run.reservedUsd && stopped.spentUsd === charge.costUsd &&
    saved.status === 'interrupted' && saved.content === partial.content);
  const path = work.base + '/communications';
  assert.deepEqual(await send(path, work.message, 201), work.sent);
  assert.deepEqual(await send(work.path, work.body), result);
  await send(path, { ...work.message, body: 'Changed request' }, 409);
  await send(work.path, { expectedAgentVersion: work.body.expectedAgentVersion + 1 }, 409);
  await delay(2000);
  assert.deepEqual(await send(taskPath), result);
  const after = await send(state);
  for (const key of ['rooms','threads','agents','messages','usage','runs','jobs','approvals','artifacts']) {
    assert.deepEqual(after[key], settled[key]);
  }
  return { interrupted: 1, partialBytes: Buffer.byteLength(saved.content), charges: 1,
    estimated: true, remainingReservation: 0, exactRetries: 2, conflicts: 2, extraInvocations: 0 };
}
