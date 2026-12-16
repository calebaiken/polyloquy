// Local Windows release exercise. Only the installer verifier owns the client.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
const [directory, ...extra] = process.argv.slice(2);
const multipart = extra.length === 1 && extra[0] === '--multipart';
assert.ok(directory && (!extra.length || multipart), 'Supply a new evidence directory and optional --multipart');
const part = 4 * 1024 * 1024;
const reportText = i => String.fromCharCode((multipart ? 0x4e00 : 65) + i).repeat(96000);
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
      name: 'Report ' + (i + 1), content: reportText(i),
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
    if (req.routeOptions.url === '/api/state' && req.query.roomId === roomId) {
      const scope = req.query.threadId === small ? 'small' : req.query.threadId === archive ? 'archive' : 'directory';
      reads.push({time: Date.now(), scope, native: req.query.view === 'native-v1' && req.query.protocolVersion === '1',
        status: reply.statusCode, range: req.headers.range, match: req.headers['if-match'],
        contentRange: reply.getHeader('content-range'), etag: reply.getHeader('etag')});
    }
  });
  const path = '/api/state?protocolVersion=1&roomId=' + roomId + '&threadId=';
  let archiveTag;
  const fetchState = async suffix => {
    const response = await app.inject(path + suffix);
    assert.equal(response.statusCode, 200);
    if (suffix.startsWith(archive)) {
      archiveTag = '"' + createHash('sha256').update(response.rawPayload).digest('hex') + '"';
    }
    return response.rawPayload.length;
  };
  const sizes = {
    legacy: await fetchState(small),
    small: await fetchState(small + '&view=native-v1'),
    archive: await fetchState(archive + '&view=native-v1'),
  };
  assert.ok(sizes.legacy > part && sizes.small < 16384);
  assert.ok(multipart ? sizes.archive > part && sizes.archive < 2 * part : sizes.archive < part);
  reads.length = 0; // Exclude in-process preparation from the installed-client evidence.
  await app.listen({host: '127.0.0.1', port: 4317});
  save('ready.json', {pid: process.pid, sizes, roomId, small, archive, cursor, pending: pending.id, multipart, archiveTag});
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
  const parts = during.filter(r => r.scope === 'archive');
  assert.ok(during.every(r => r.status === (multipart && r.scope === 'archive' ? 206 : 200)));
  if (multipart) {
    assert.equal(parts.length % 2, 0);
    for (const [index, r] of parts.entries()) {
      const start = (index % 2) * part;
      assert.equal(r.range, `bytes=${start}-${start + part - 1}`);
      assert.equal(r.match, start ? archiveTag : undefined);
      assert.equal(r.etag, archiveTag);
      assert.equal(r.contentRange, `bytes ${start}-${Math.min(start + part, sizes.archive) - 1}/${sizes.archive}`);
    }
  }
  assert.equal(store.cursor(), cursor);
  assert.equal(store.list('runs').length, 2);
  assert.equal(store.require('runs', current.id).invocations, 1);
  assert.equal(store.require('runs', old.id).invocations, 0);
  assert.equal(store.list('usage').length, 1);
  assert.equal(store.require('approvals', pending.id).state, 'pending');
  const reports = store.list('artifacts', {runId: old.id});
  assert.equal(reports.length, 23);
  for (const [i, report] of reports.entries()) {
    assert.equal(report.content, reportText(i));
  }
  save('verified.json', {sizes, order, reports: reports.length, cursor, pending: pending.id,
    invocations: 1, additionalInvocations: 0, msi: receipt.msiSha256});
  console.log('Verified scoped reads during the launch window and unchanged agency state.');
} finally {
  await app.close();
}
