// Opt-in, loopback only. The relay observes real agency stream aborts and
// withholds two committed receipts. It never generates a denial.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy, until } from '../support/loopback-proxy.mjs';
import { verifyProxy } from './check-queue.mjs';
import { compile, faultBridge, launch } from './check-flutter-queue.mjs';

const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

function observeConnections(resume) {
  const gate = Promise.withResolvers();
  const streams = [[], []], responses = [];
  const clock = () => performance.now();
  function observe(index, method, path, reply, downstream) {
    const route = path.split('?')[0];
    responses.push({ index, method, route, status: reply.statusCode, time: clock() });
    if (resume && index === 1 && route === '/api/state' && reply.statusCode === 401) {
      return gate.promise;
    }
    if (index < 0 || route !== '/api/events' || reply.statusCode !== 200) return;
    const stream = { ids: [], ready: false };
    streams[index].push(stream);
    // A downstream cancellation can also cause 'aborted'. Record which
    // side closed first and require an upstream abort before owner logout.
    downstream.once('close', () => { stream.clientClosed = clock(); });
    reply.once('aborted', () => {
      if (!downstream.destroyed && !stream.clientClosed) stream.aborted = clock();
    });
    let buffer = '';
    reply.on('data', chunk => {
      buffer += chunk.toString('latin1');
      const frames = buffer.split('\n\n');
      buffer = frames.pop();
      for (const frame of frames) {
        if (frame === ': connected') stream.ready = true;
        const match = /^id: (\d+)\n/.exec(frame);
        if (match) stream.ids.push(Number(match[1]));
      }
    });
  }
  const open = index => streams[index].filter(s => s.ready && !s.aborted && !s.clientClosed);
  return { observe, streams, responses, open, release: gate.resolve };
}

export async function runConnectedClients({ root, source, env, enroll, start, stop, certificate, active, registrations },
  nginx, engine, resume, identity) {
  const devices = registrations ?? [await enroll(source), await enroll(source)];
  assert.equal(Boolean(identity), Boolean(registrations));
  const backend = new URL(await start(source));
  const db = join(source, 'forum.sqlite');
  const ca = readFileSync(certificate('agency').cert);
  const trace = observeConnections(resume);
  const bridge = await faultBridge(backend, devices, trace.observe);
  const readers = [];
  let proxy, failure;
  async function open(index) {
    const id = randomBytes(16).toString('hex'), folder = join(root, 'live-' + id);
    mkdirSync(folder, { mode: 0o700 });
    const device = devices[index];
    const setup = exportNativeSetup(db, { origin: proxy.origin, platform: 'windows', deviceId: device.id,
      redirectUri: identity?.redirect ?? 'http://127.0.0.1:' + (18282 + index) + '/callback' });
    const auth = identity ? { issuerCert: identity.cert } :
      { access: device.token, refresh: randomBytes(32).toString('hex') };
    const client = launch(engine, env, folder, { id, setup, resume, peer: index === 1, ...auth,
      cert: ca.toString('utf8') });
    const record = { client, folder, id, owned: false };
    readers.push(record);
    assert.equal((await client.receive()).vacant, true);
    record.owned = true;
    client.tell({ action: 'login' });
    if (identity) {
      await identity.authorize((await client.receive()).authorization, device.clientId);
      const { fingerprint, expires } = await client.receive();
      assert.match(fingerprint, /^[a-f0-9]{64}$/);
      assert.ok(Number.isSafeInteger(expires) && expires * 1000 > Date.now() &&
        !devices.some(d => d.fingerprint === fingerprint));
      Object.assign(device, { fingerprint, expires });
      client.tell({ action: 'observe' });
    }
    return client;
  }
  async function revisit({ id, folder }, cleanup) {
    const client = launch(engine, env, folder, { id, cleanup, cold: !cleanup });
    try { await client.finish(); } finally { await client.abort(); }
  }
  async function finish(index) {
    await readers[index].client.finish();
    await revisit(readers[index], false);
    readers[index].owned = false;
  }
  try {
    proxy = await startTestProxy({ root, env, nginx, backend: bridge.endpoint, ca });
    const owner = await open(0);
    const scope = await owner.receive();
    const peer = await open(1);
    assert.deepEqual(await peer.receive(), scope);
    assert.ok(owner.pid && peer.pid && owner.pid !== peer.pid);
    await until(() => devices.every((_, i) => trace.open(i).length === 1), 'two room streams');
    const [a, b] = devices.map((_, i) => trace.open(i)[0]);
    // Selecting the thread replaces the owner's room-level subscription.
    // Setup traffic on that earlier stream is legitimate. Require it closed
    // before either submission and reject any new subscriptions from here.
    await until(() => trace.streams.every((list, i) => list.every(s =>
      s === [a, b][i] || s.clientClosed)), 'closed setup subscriptions');
    const subscriptions = trace.streams.map(list => list.length);
    const beforeRevocation = await identity?.provider();
    assert.equal(bridge.writes, 3);
    bridge.armPost(1, '/rooms/' + scope.room + '/communications');
    owner.tell({ action: 'watch' });
    peer.tell({ action: 'mail' });
    const observed = await peer.receive();
    const mail = bridge.receipt();
    assert.equal(observed.mail, mail.sent.id);
    bridge.armPost(1, '/threads/' + scope.thread + '/runs');
    peer.tell({ action: 'run' });
    const [left, right] = await Promise.all([owner.receive(), peer.receive()]);
    const run = bridge.receipt();
    assert.equal(right.keys, hash([run.message.requestKey, mail.message.requestKey]));
    assert.equal(left.history, right.history);
    assert.equal(bridge.writes, 5);
    assert.ok(a.ids.length && b.ids.length && trace.open(0)[0] === a && trace.open(1)[0] === b);
    assert.deepEqual(trace.streams.map(list => list.length), subscriptions);
    const before = performance.now();
    owner.tell({ action: 'revoke' });
    assert.equal((await owner.receive()).revoked, true);
    await until(() => b.aborted && b.clientClosed, 'upstream peer abort');
    assert.ok(b.aborted >= before && trace.open(0)[0] === a && !trace.open(1).length);
    assert.equal(bridge.writes, 6);
    if (resume) {
      assert.equal((await peer.receive()).resuming, true);
      await until(() => trace.responses.some(r => r.index === 1 && r.route === '/api/state' &&
        r.status === 401 && r.time >= b.aborted), 'held peer denial');
      peer.tell({ action: 'denial' });
      assert.equal((await peer.receive()).blocked, true);
      assert.equal(bridge.writes, 6);
    }
    const count = a.ids.length;
    owner.tell({ action: 'continue' });
    assert.equal((await owner.receive()).continued, true);
    await until(() => a.ids.length > count, 'owner event after revocation');
    trace.release();
    assert.equal((await peer.receive()).purged, true);
    const purgeMs = Math.ceil(performance.now() - before);
    peer.tell({ action: 'resume' });
    await finish(1);
    const denied = trace.responses.filter(r => r.index === 1 && r.time >= b.aborted);
    assert.deepEqual(trace.streams.map(list => list.length), subscriptions);
    assert.deepEqual(denied.map(r => [r.method, r.route, r.status]), [['GET', '/api/state', 401]]);
    assert.ok(devices.every(identity ? d => d.expires * 1000 > Date.now() : active) &&
      trace.open(0)[0] === a && trace.streams[1].at(-1) === b);
    assert.equal(bridge.writes, 7);
    owner.tell({ action: 'logout' });
    await finish(0);
    assert.equal(bridge.writes, 8);
    await stop();
    const audit = fileURLToPath(new URL('./audit-live-revocation.py', import.meta.url));
    const evidence = { owner: a.ids, peer: b.ids, history: right.history, keys: right.keys };
    const inspect = (options = []) => JSON.parse(execFileSync('python', ['-I', '-S', '-B', audit, db, ...options], {
      env: { ...env, TMPDIR: root, TMP: root, TEMP: root },
      input: JSON.stringify(evidence), encoding: 'utf8', windowsHide: true, timeout: 15000,
      stdio: ['pipe', 'pipe', 'inherit'],
    }));
    const result = inspect();
    let issuerChecks;
    if (identity) {
      const beforeRetirement = await identity.provider();
      const afterRetirement = await identity.retire(db, registrations);
      const retired = inspect(['--retired']);
      assert.deepEqual(retired, { ...result, pendingRetirements: 0, completedRetirements: 2 });
      Object.assign(result, retired);
      issuerChecks = { beforeRevocation, beforeRetirement, afterRetirement };
    }
    return { ...result, issuer: identity ? 'Keycloak' : 'synthetic', issuerChecks,
      reconnect: resume ? 'foreground' : 'timer',
      simultaneousEngines: 2, coldChecks: 2, windowsVaultsCleared: 2,
      upstreamAbortMs: Math.ceil(b.aborted - before), purgeAcknowledgedMs: purgeMs,
      reconnectStatus: denied[0].status, bothGrantsUnexpired: true };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    trace.release();
    try {
      await Promise.all(readers.map(r => r.client.abort()));
      // Only retry cleanup for a target confirmed vacant before this run.
      let cleanupFailed = false;
      for (const record of readers.filter(r => r.owned)) {
        try { await revisit(record, true); } catch (error) {
          cleanupFailed = true;
          const lines = /^Flutter queue check at lines ([0-9,]*)$/.exec(error.message)?.[1];
          console.error('Fixture credential cleanup failed', record === readers[0] ? 'owner' : 'peer', lines);
        }
      }
      if (cleanupFailed && !failure) throw Error('Fixture credential cleanup failed');
    } finally {
      await Promise.all([proxy?.close(), bridge.close()]);
    }
  }
}

export async function verifyConnectedKeycloak(config) {
  const { keycloakInstallations } = await import('./check-stack-api.mjs');
  const { nativeRequest, nativeCallback } = await import('../support/native-identity.mjs');
  const { providerState, retireConnectedPair } = await import('../support/connected-retirement.mjs');
  const { lab, nginx, nginxSha256 } = await keycloakInstallations(config);
  const { compiled, forms, issuer, redirect, check, resume } = config;
  const identity = {
    redirect, cert: readFileSync(lab.cert, 'utf8'),
    async authorize(raw, clientId) {
      const url = nativeRequest(raw, { issuer, redirect, clientId }, check);
      await nativeCallback(await forms.authorization({}, false, url), redirect, check);
    },
    provider: () => providerState(config, lab, true),
    retire: (db, registrations) => retireConnectedPair(config, lab, db, registrations),
  };
  try {
    const details = await withTestAgency(fixture => runConnectedClients(fixture, nginx, compiled, resume, identity), lab);
    return { ...details, nginxSha256, kernelSha256: createHash('sha256').update(readFileSync(compiled.kernel)).digest('hex'),
      pkce: 'S256', otpLogins: 2 };
  } catch (error) {
    const line = error.stack?.match(/(check-live-revocation|connected-retirement)\.mjs:(\d+):/);
    if (line) config.report.failedAt = line[1] + ':' + line[2];
    if (/^Flutter queue check at lines [0-9,]*$/.test(error.message)) check(false, error.message);
    throw error;
  }
}

if (import.meta.main) {
  const [nginx, sdk, ...options] = process.argv.slice(2);
  assert.ok(new Set(options).size === options.length &&
    options.every(o => o === '--resume' || o === '--split-kernel'));
  verifyProxy(nginx);
  assert.ok(isAbsolute(sdk));
  try {
    const split = options.includes('--split-kernel');
    const result = await withTestAgency(fixture => {
      const engine = compile(fixture.root, sdk, 'windows_revocation', split);
      return runConnectedClients(fixture, nginx, engine, options.includes('--resume'));
    });
    console.log(JSON.stringify({ ...result, split }));
  } catch (error) {
    const where = error.stack?.match(/check-live-revocation\.mjs:(\d+):/)?.[1];
    const safe = /^(Flutter queue check at lines [0-9,]*|Timeout at [a-z ]+|Fixture credential cleanup failed)$/;
    console.error('Live revocation check failed at', where, safe.test(error.message) ? error.message : error.code ?? 'engine');
    process.exitCode = 1;
  }
}
