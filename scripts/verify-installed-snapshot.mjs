// Local Windows release exercise. Only the installer verifier owns the client.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
const [directory, ...extra] = process.argv.slice(2);
assert.ok(directory && !extra.length, 'Supply a new evidence directory');
for (const name of Object.keys(process.env)) {
  if (!/^(SystemRoot|WINDIR|TEMP|TMPDIR|TMP|PATH)$/i.test(name)) delete process.env[name];
}
const { createApp } = await import('../dist/server/app.js');
const root = resolve(directory);
mkdirSync(root);
const result = join(root, 'installation', 'result.json');
const save = (name, value) => writeFileSync(join(root, name), JSON.stringify(value, null, 2), {flag: 'wx'});
const { app, store, engine, broker } = await createApp({
  dbPath: join(root, 'forum.sqlite'), workspaceRoot: join(root, 'workspace'), startScheduler: false,
});
try {
  const createdAt = new Date().toISOString();
  const roomId = randomUUID(), small = randomUUID(), archive = randomUUID();
  store.put('rooms', {id: roomId, name: 'Snapshot lab', context: '', createdAt});
  for (const [id, title] of [[small, 'Orbit notes'], [archive, 'Report archive']]) {
    store.put('threads', {id, roomId, title, createdAt});
  }
  const start = (id, prompt, schedule) => engine.create(id, {
    requestKey: randomUUID(), prompt, mode: 'manual',
    participants: [{id: 'lead', label: 'Reviewer', role: 'Worker', modelId: 'mock-alpha'}],
  }, schedule);
  const old = start(archive, 'Review the archived reports', false);
  engine.control(old.id, 'pause');
  for (let i = 0; i < 23; i++) {
    const action = broker.request(old, 'artifact.create', {
      name: 'Report ' + (i + 1), content: String.fromCharCode(65 + i).repeat(96000),
    });
    assert.equal(broker.decide(action.id, 'approve').state, 'executed');
  }
  const pending = broker.request(old, 'artifact.create', {name: 'Pending report', content: 'Keep pending'});
  const current = start(small, 'Check the orbital period', true);
  const deadline = Date.now() + 15000;
  while (store.require('runs', current.id).state !== 'completed') {
    assert.ok(Date.now() < deadline, 'Mock response did not complete');
    await delay(50);
  }
  const cursor = store.cursor();
  const reads = [];
  const allowed = new Set(['/api/health', '/api/state', '/api/events', '/api/events/replay']);
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'GET' || req.headers.authorization || !allowed.has(req.routeOptions.url)) {
      return reply.code(403).send({error: 'Read-only exercise'});
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.routeOptions.url === '/api/state' && reply.statusCode === 200 && req.query.roomId === roomId) {
      const scope = req.query.threadId === small ? 'small' : req.query.threadId === archive ? 'archive' : 'directory';
      reads.push({time: Date.now(), scope, native: req.query.view === 'native-v1' && req.query.protocolVersion === '1'});
    }
  });
  const path = '/api/state?protocolVersion=1&roomId=' + roomId + '&threadId=';
  const fetchState = async suffix => {
    const response = await app.inject(path + suffix);
    assert.equal(response.statusCode, 200);
    return response.rawPayload.length;
  };
  const sizes = {
    legacy: await fetchState(small),
    small: await fetchState(small + '&view=native-v1'),
    archive: await fetchState(archive + '&view=native-v1'),
  };
  assert.ok(sizes.legacy > 4194304 && sizes.small < 16384 && sizes.archive < 4194304);
  reads.length = 0; // Exclude in-process preparation from the installed-client evidence.
  await app.listen({host: '127.0.0.1', port: 4317});
  save('ready.json', {pid: process.pid, sizes, roomId, small, archive, cursor, pending: pending.id});
  const until = Date.now() + 15 * 60 * 1000;
  while (!existsSync(result) && !existsSync(join(root, 'stop')) && Date.now() < until) await delay(300);
  assert.ok(existsSync(result), 'Missing installation result');
  const receipt = JSON.parse(readFileSync(result, 'utf8').replace(/^\uFEFF/, ''));
  const during = reads.filter(r => r.time >= Date.parse(receipt.startedUtc) && r.time <= Date.parse(receipt.exitedUtc));
  const order = during.filter((r, i) => i === 0 || during[i - 1].scope !== r.scope).map(r => r.scope);
  save('observed.json', {sizes, reads, order, msi: receipt.msiSha256, cursor: store.cursor()});
  assert.equal(receipt.result, 'PASS_START_LAUNCH');
  assert.equal(receipt.windowExitCode, 0);
  assert.equal(receipt.verifiedFiles, 18);
  assert.equal(receipt.finalProductState, -1);
  assert.ok(during.every(r => r.native));
  assert.deepEqual(order, ['directory', 'small', 'archive', 'small']);
  assert.equal(store.cursor(), cursor);
  assert.equal(store.list('runs').length, 2);
  assert.equal(store.require('runs', current.id).invocations, 1);
  assert.equal(store.require('runs', old.id).invocations, 0);
  assert.equal(store.list('usage').length, 1);
  assert.equal(store.require('approvals', pending.id).state, 'pending');
  const reports = store.list('artifacts', {runId: old.id});
  assert.equal(reports.length, 23);
  for (const [i, report] of reports.entries()) {
    assert.equal(report.content, String.fromCharCode(65 + i).repeat(96000));
  }
  save('verified.json', {sizes, order, reports: reports.length, cursor, pending: pending.id,
    invocations: 1, additionalInvocations: 0, msi: receipt.msiSha256});
  console.log('Verified scoped reads during the launch window and unchanged agency state.');
} finally {
  await app.close();
}
