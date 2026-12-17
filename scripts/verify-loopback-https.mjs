// Run from a trusted build or extracted release. Two real Dart client processes
// use independent synthetic grants. No browser, keychain or installed UI is tested.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { boundary, startTestProxy, until } from './support/loopback-proxy.mjs';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withTestAgency } from './support/oidc-agency.mjs';

const [nginx, dart, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && nginx && dart && isAbsolute(nginx) && isAbsolute(dart),
  'Usage: node scripts/verify-loopback-https.mjs ABSOLUTE_NGINX ABSOLUTE_DART');
const client = fileURLToPath(new URL('./support/https-client.dart', import.meta.url));
const { checkPrivateHttps } = await import(pathToFileURL(resolve('scripts/check-private-https.mjs')).href);
const { exportNativeSetup } = await import(pathToFileURL(resolve('scripts/export-native-setup.mjs')).href);
const host = '127.0.0.1';

async function bounded(promise, stage, ms = 15000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Timeout at ' + stage)), ms);
    })]);
  } finally { clearTimeout(timer); }
}
function inspect(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(r => JSON.parse(r.data));
    return { runs: rows('runs'), tasks: rows('agent_tasks'), usage: rows('usage'), messages: rows('messages'),
      artifacts: rows('artifacts'), communications: rows('communications'), jobs: rows('jobs') };
  } finally { db.close(); }
}

function openClient(env, setup, device, certificate) {
  const packages = fileURLToPath(new URL('../clients/polyloquy/.dart_tool/package_config.json', import.meta.url));
  const child = spawn(dart, ['--packages=' + packages, client], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const exchange = async data => {
    if (data.action !== 'continuation') child.stdin.write(JSON.stringify(data) + '\n');
    const line = await bounded(output.next(), 'Dart ' + data.action);
    assert.ok(!line.done, 'Client exited during ' + data.action);
    return JSON.parse(line.value);
  };
  const run = async data => {
    const reply = await exchange(data);
    assert.ok(Object.hasOwn(reply, 'result'), data.action + ' ' + (data.path || '') + ' failed with ' + reply.status);
    return reply.result;
  };
  return {
    pid: child.pid,
    async login() {
      const id = await run({ action: 'session', setup, access: device.token, cert: certificate });
      assert.equal(id, device.id);
    },
    request: (path, body, method = body ? 'POST' : 'GET') => run({ action: 'request', path: '/api' + path, body, method }),
    snapshot: (room, thread) => run({ action: 'snapshot', room, thread }),
    large: (room, thread) => run({ action: 'large', room, thread }),
    replay: room => run({ action: 'replay', room }),
    event: (room, after, hold) => run({ action: 'event', room, after, hold }),
    continuation: () => run({ action: 'continuation' }),
    denied: () => exchange({ action: 'session' }),
    async close() {
      child.stdin.end();
      const [code] = await bounded(exited, 'Dart shutdown', 5000);
      assert.equal(code, 0);
      assert.equal(child.exitCode, 0);
    },
    async abort() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    },
  };
}

async function exercise({ root, env, source, certificate, enroll, start, stop, issuerCert, introspections, active, stopIssuer }) {
  const db = join(source, 'forum.sqlite');
  const first = await enroll(source), second = await enroll(source);
  assert.notEqual(first.id, second.id);
  const backend = new URL(await start(source));
  const cert = readFileSync(certificate('agency').cert, 'utf8');
  const ca = [cert, readFileSync(issuerCert)];
  const { origin, close } = await startTestProxy({ root, env, nginx, backend, ca });
  const clients = [];
  const setup = (device, port) => exportNativeSetup(db, { origin, deviceId: device.id, platform: 'windows',
    redirectUri: 'http://' + host + ':' + port + '/callback' });
  const connect = async (binding, device) => {
    const agent = openClient(env, binding, device, cert);
    clients.push(agent);
    await agent.login();
    return agent;
  };
  try {
    const a = setup(first, 48001), b = setup(second, 48002);
    assert.notEqual(a.clientId, b.clientId);
    const preflight = await checkPrivateHttps(JSON.stringify(a), { ca });
    assert.deepEqual(preflight, { status: 'PASS', stage: 'complete' });
    const badTrust = await checkPrivateHttps(JSON.stringify(a), { ca: ca[1] });
    assert.equal(badTrust.status, 'FAIL');
    assert.equal(badTrust.stage, 'agency');
    assert.equal(badTrust.reason, 'certificate');
    const probe = (headers, path = '/api/session') => boundary(origin, ca, path, headers);
    await assert.rejects(probe({ host: 'wrong.invalid' }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    assert.equal((await probe({ host: host + ':1' })).status, 421);
    assert.equal((await probe({ origin: 'http://127.0.0.1:5173' })).status, 403);
    assert.equal((await probe({ 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await probe({}, '/')).status, 404);
    const anonymous = await probe({ 'x-forwarded-host': 'localhost', 'x-forwarded-for': '127.0.0.1',
      forwarded: 'for=127.0.0.1', cookie: 'synthetic=true' });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.cache, 'no-store, no-transform');
    const left = await connect(a, first), right = await connect(b, second);
    const models = await left.request('/models');
    const { credentialConfigured, ...mock } = models.find(model => model.id === 'mock-alpha');
    assert.ok(credentialConfigured && mock.provider === 'mock');
    await left.request('/models/mock-alpha', { ...mock, latencyMs: 2000 }, 'PUT');
    const room = (await left.request('/rooms', { name: 'TLS rehearsal' })).id;
    const base = '/rooms/' + room;
    const thread = (await left.request(base + '/threads', { title: 'Unattended execution' })).id;
    const agent = await left.request(base + '/agents', { modelId: mock.id, label: 'Analyst' });
    const initial = await right.snapshot(room, thread);
    assert.equal(initial.agents[0].id, agent.id);
    assert.equal(initial.runs.length, 0);
    const watch = async (peer, after, action) => {
      const calls = introspections();
      const signal = peer.event(room, after, false);
      signal.catch(() => {});
      // Opening and renewing must both succeed before the other client sends.
      await until(() => introspections() >= calls + 2, 'authenticated stream renewal');
      const result = await action();
      return [result, await bounded(signal, 'SSE response', 4000)];
    };
    const marker = 'fixture-' + randomUUID();
    const [sent, cursor] = await watch(right, initial.eventCursor, () => left.request(base + '/communications', {
      requestKey: randomUUID(), threadId: thread, kind: 'work_request', body: marker,
      mentions: [{ kind: 'agent', agentId: agent.id }],
    }));
    assert.ok(Number.isSafeInteger(cursor) && cursor > initial.eventCursor, 'Expected live event before timeout');
    const inbox = await right.request(base + '/communications?agentId=' + agent.id);
    assert.equal(inbox.items[0].communication.id, sent.id);
    assert.equal(inspect(db).runs.length, 0, 'Delivery must be passive');
    const activate = base + '/deliveries/' + inbox.items[0].deliveries[0].id + '/activate';
    const activation = { expectedAgentVersion: agent.version };
    const task = await right.request(activate, activation);
    assert.equal(task.state, 'running');
    await Promise.all([left.close(), right.close()]);
    const running = inspect(db);
    assert.equal(running.tasks[0].state, 'running');
    assert.equal(running.runs[0].invocations, 1);
    assert.equal(running.artifacts.length, 0);
    const detached = performance.now();
    await until(() => inspect(db).tasks[0]?.state === 'completed', 'unattended completion');
    const elapsed = Math.round(performance.now() - detached);
    const completed = inspect(db);
    assert.equal(completed.tasks.length, 1);
    assert.equal(completed.tasks[0].id, task.id);
    assert.equal(completed.runs[0].state, 'completed');
    assert.equal(completed.runs[0].invocations, 1);
    assert.deepEqual([completed.jobs.length, completed.usage.length, completed.artifacts.length], [1, 1, 1]);
    assert.equal(completed.communications.length, 2);
    const result = completed.communications[1];
    assert.equal(result.parentId, sent.id);
    assert.equal(result.id, completed.tasks[0].responseCommunicationId);
    // Both clients are still gone. Exercise a fresh runtime against the
    // durable state, keeping the TLS listener and its trust anchor unchanged.
    await stop();
    assert.equal(await start(source, Number(backend.port)), backend.origin);
    assert.deepEqual(inspect(db), completed, 'Restart changed completed work');
    const reopened = await connect(a, first), peer = await connect(b, second);
    assert.equal(new Set(clients.map(c => c.pid)).size, 4);
    for (const c of [reopened, peer]) {
      const snapshot = await c.snapshot(room, thread);
      for (const field of ['runs', 'messages', 'usage', 'artifacts', 'jobs']) {
        assert.deepEqual(snapshot[field], completed[field], 'Recovered ' + field);
      }
      assert.deepEqual(await c.request(base + '/tasks/' + task.id), completed.tasks[0]);
      const mail = await c.request(base + '/communications');
      assert.deepEqual(mail.items.map(item => item.communication), [result]);
      assert.deepEqual(await c.request(activate, activation), completed.tasks[0]);
    }
    assert.deepEqual(inspect(db), completed, 'Retry must not change execution or result');
    // Replay a known update, wait for renewal, then observe termination of that
    // stream. A failed handshake or an already closed connection cannot pass.
    const terminateStream = async (reader, action) => {
      const latest = await reader.snapshot(room, thread);
      await reopened.request(base, { context: randomUUID() }, 'PATCH');
      const updated = await reader.event(room, latest.eventCursor, true);
      assert.ok(Number.isSafeInteger(updated) && updated > latest.eventCursor);
      const calls = introspections();
      let closed = false;
      const end = reader.continuation();
      end.then(() => { closed = true; }, () => { closed = true; });
      await until(() => introspections() > calls, 'live stream renewal');
      assert.equal(closed, false, 'Stream ended before interruption');
      const start = performance.now();
      await action();
      const outcome = await bounded(end, 'stream termination', 5000);
      assert.ok(outcome === 'end' || outcome === 'interrupted');
      return { outcome, elapsedMs: Math.round(performance.now() - start) };
    };
    const revoked = await terminateStream(peer, () => reopened.request('/devices/' + second.id + '/revoke', {}));
    assert.ok(active(second));
    assert.deepEqual(await peer.denied(), { status: 401, rejected: 401 });
    assert.equal((await reopened.snapshot(room, thread)).runs[0].id, task.runId);
    const outage = await terminateStream(reopened, stopIssuer);
    assert.ok(active(first));
    assert.deepEqual(await reopened.denied(), { status: 401, rejected: 401 });
    await Promise.all([reopened.close(), peer.close()]);
    assert.deepEqual(inspect(db), completed);
    assert.ok(!readdirSync(join(root, 'logs')).includes('access.log'));
    const logs = readFileSync(join(root, 'logs/error.log'), 'utf8');
    for (const value of [marker, first.token, second.token]) assert.ok(!logs.includes(value));
    return { platform: process.platform, scope: 'loopback nginx, compiled OIDC server, synthetic issuer, two Dart API clients',
      preflight: preflight.status, wrongCertificateRefused: true, anonymous: anonymous.status, wrongHost: 421,
      browserOrigin: 403, clients: clients.map(c => c.pid), liveEvent: true, passiveDelivery: true,
      bothExitedWhileRunning: true, unattendedMs: elapsed, completedBeforeReopen: true, serverRestarted: true, matchingReadbacks: 2,
      activationRetries: 2, invocations: completed.runs[0].invocations, usage: completed.usage.length,
      artifacts: completed.artifacts.length, results: 1, revokedStream: revoked, revokedDevice: 401, retainedPeer: true,
      issuerOfflineStream: outage, issuerOfflineSession: 401,
      introspections: introspections(), proxyLogCheck: true };
  } finally {
    await Promise.allSettled(clients.map(c => c.abort()));
    await close();
  }
}

// Keep the large-read fixture independent from the reconnect and usage ledger.
async function largeRead({root, env, source, certificate, enroll, start, issuerCert, introspections}) {
  const device = await enroll(source);
  const db = join(source, 'forum.sqlite');
  const { Store } = await import(pathToFileURL(resolve('dist/server/storage.js')).href);
  const room = randomUUID(), thread = randomUUID(), createdAt = new Date().toISOString();
  const store = new Store(db);
  const expected = [];
  try {
    store.put('rooms', {id: room, name: 'History', context: '', createdAt});
    store.put('threads', {id: thread, roomId: room, title: 'Archive', createdAt});
    store.tx(() => {
      for (let i = 0; i < 80; i++) {
        const message = {id: randomUUID(), roomId: room, threadId: thread, createdAt,
          origin: 'user', kind: 'message', status: 'complete', references: [],
          content: String.fromCharCode(0x4e00 + i).repeat(20000)};
        store.put('messages', message);
        expected.push(store.event('message.updated', message, { roomId: room }).id);
      }
    });
  } finally { store.close(); }
  const backend = new URL(await start(source));
  const cert = readFileSync(certificate('agency').cert, 'utf8');
  const { origin, close } = await startTestProxy({root, env, nginx, backend, ca: [cert, readFileSync(issuerCert)]});
  let reader;
  try {
    const binding = exportNativeSetup(db, {origin, deviceId: device.id, platform: 'windows',
      redirectUri: 'http://' + host + ':48001/callback'});
    reader = openClient(env, binding, device, cert);
    await reader.login();
    const before = introspections();
    const read = await reader.large(room, thread);
    assert.deepEqual(read, {view: 'native-v1', messages: 80, intact: true});
    const checks = introspections() - before;
    assert.equal(checks, 2, 'Each of the two authenticated GETs needs its own active token check');
    const history = await reader.replay(room);
    assert.deepEqual(history.stream, expected);
    assert.deepEqual(history.json, expected);
    assert.equal(history.pages, 2);
    await reader.close();
    return { ...read, introspections: checks,
      replay: { pages: history.pages, streamed: history.stream.length, matched: true } };
  } finally {
    if (reader) await reader.abort();
    await close();
  }
}

const multipart = await withTestAgency(largeRead);
console.log(JSON.stringify({...await withTestAgency(exercise), multipart}));
