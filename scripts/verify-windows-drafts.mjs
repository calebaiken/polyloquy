// Local Windows lab only. The installed app, real account and OS trust are untouched.
import assert from 'node:assert/strict';
import {fork, spawn, spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {exportNativeSetup} from './export-native-setup.mjs';
import {claimUrl, enrollmentHttpFixture} from '../tests/enrollment-http.fixture.ts';

const restartAgency = process.argv[3] === '--restart-agency';
const app = resolve('clients/polyloquy');
const nonce = () => randomBytes(16).toString('hex');
const id = nonce();
const root = join(realpathSync(tmpdir()), 'polyloquy-restart-' + id);
const cache = join(root, 'Polyloquy.test.' + id + '.offline-cache-v1');
const sealed = join(cache, 'discussions.v1.gcm');
const peerCache=join(root,'Polyloquy.test.'+id+'-peer.offline-cache-v1');
const kernel = join(root, 'restart.dill');
const sdk = resolve(process.argv[2] ?? '', 'bin/cache');
const engine = join(sdk, 'artifacts/engine');
const win = join(engine, 'windows-x64');
const processes = new Set();
const observations = {};
let step = 'preflight';

function compile() {
  const result = spawnSync(join(sdk, 'dart-sdk/bin/dartaotruntime.exe'), [
    join(win, 'frontend_server_aot.dart.snapshot'),
    '--sdk-root', join(engine, 'common/flutter_patched_sdk') + '/',
    '--target=flutter', '--no-link-platform', '--packages', '.dart_tool/package_config.json',
    '--output-dill', kernel, 'integration_lab/windows_restart.dart',
  ], {cwd: app, timeout: 120000, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true});
  assert.equal(result.status, 0);
}

// Only short phase acknowledgements leave each engine. No tokens in argv or logs.
function start(phase, config) {
  step = phase;
  const env = Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT']
    .filter(k => process.env[k]).map(k => [k,process.env[k]]));
  const proc = spawn(join(win, 'flutter_tester.exe'), [
    '--disable-vm-service', '--disable-vm-service-publication', '--enable-software-rendering', kernel,
  ], {cwd: root, env, windowsHide: true, stdio: ['pipe','pipe','ignore'], timeout: 80000});
  const closed = new Promise(resolve => {
    proc.on('error', () => resolve({code: null}));
    proc.on('close', (code, signal) => resolve({code, signal}));
  });
  processes.add({proc, closed});
  observations[phase] = proc.pid;
  const output = createInterface({input: proc.stdout, terminal: false})[Symbol.asyncIterator]();
  proc.stdin.on('error', () => {}); // An exited process must still acknowledge each step.
  function send(frame) { proc.stdin.write(JSON.stringify(frame) + '\n'); }
  async function expect(name) {
    step = phase + '/' + name;
    const {value} = await output.next();
    if (/^POLYLOQUY:failed-[0-9,]*$/.test(value)) step += ' ' + value;
    assert.ok(value === 'POLYLOQUY:' + name);
  }
  async function finish() {
    await expect('done');
    assert.equal((await closed).code, 0);
  }
  send({phase, id, ...config});
  return {proc, closed, send, expect, finish};
}

async function stopChildren() {
  for (const {proc, closed} of processes) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await closed;
  }
  processes.clear();
}

// Check committed data in a separate read-only SQLite connection.
function inspect(path, run, config, reply, exited, reopened) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const rows = table => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid')
      .all().map(row => JSON.parse(row.data));
    const counts = {};
    const one = table => {
      const records = rows(table);
      counts[table] = records.length;
      assert.equal(records.length, 1);
      return records[0];
    };
    const result = one('runs'), request = one('requests'), job = one('jobs');
    const usage = one('usage'), artifact = one('artifacts');
    assert.equal(result.id, run.id);
    assert.equal(result.state, 'completed');
    assert.equal(result.invocations, 1);
    const messages = rows('messages');
    assert.equal(messages.length, 2);
    const [prompt, answer] = messages;
    for (const entity of [request, job, usage, artifact, answer]) assert.equal(entity.runId, run.id);
    assert.equal(prompt.id, result.promptMessageId);
    assert.equal(prompt.content, config.prompt);
    assert.equal(request.id, result.requestKey);
    assert.equal(job.state, 'completed');
    assert.deepEqual([job.attempts, job.accountedAttempt], [1,1]);
    assert.equal(usage.jobId, job.id);
    assert.equal(answer.jobId, job.id);
    assert.equal(usage.estimated, false);
    assert.equal(usage.costUsd, 0);
    assert.equal(answer.content, reply);
    assert.equal(artifact.content, reply);
    assert.ok(!JSON.stringify(messages).includes(config.draft));
    const completed = Date.parse(result.updatedAt);
    assert.ok(exited < completed && completed < reopened);
    return {counts, exitToCompletionMs: completed - exited, completionToReopenMs: reopened - completed};
  } finally {
    db.close();
  }
}

// One real server per child. The parent remains the synthetic issuer, never the
// database owner during these phases. Commands and credentials stay off argv.
function launchAgency(config) {
  const env = Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT']
    .filter(k => process.env[k]).map(k => [k,process.env[k]]));
  const child = fork(new URL('./support/reopen-windows-agency.mjs',import.meta.url), [], {
    env, windowsHide:true, timeout:120000, stdio:['ignore','ignore','ignore','ipc'],
    execArgv:['--max-old-space-size=160','--import','tsx'],
  });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close',code => resolve(code));
  });
  async function exchange(frame, expected) {
    if (!child.connected) throw Error('Agency disconnected');
    const packet = await new Promise((resolve,reject) => {
      const timer = setTimeout(fail, 25000);
      function clear() {
        clearTimeout(timer);
        child.off('message',receive);
        child.off('exit',fail);
        child.off('error',fail);
      }
      function fail() { clear();reject(Error('No child acknowledgement')); }
      function receive(value){clear();resolve(value);}
      child.once('message',receive);
      child.once('exit',fail);
      child.once('error',fail);
      child.send(frame,error=>{if(error)fail();});
    });
    assert.equal(packet.kind,expected);
    assert.equal(packet.pid,child.pid);
    return packet;
  }
  return {
    pid:child.pid,
    start:()=>exchange({kind:'open',...config},'listening'),
    sample:()=>exchange({kind:'observations'},'observed'),
    async finish(){
      await exchange({kind:'stop'},'stopped');
      assert.equal(await closed,0);
    },
    async abort(){
      if(child.exitCode===null && child.signalCode===null)child.kill();
      await closed;
    },
  };
}

async function exercise(fixture) {
  step = 'isolated enrollment';
  const { api } = fixture;
  let reads = 0,
    writes = 0,
    lost = 0;
  const sessions = [],
    attempts = [];
  let submission;
  // Observe incoming sockets before Fastify can reject a retired device.
  // In-process setup and the other device's revocation use inject(), not HTTP.
  api.app.server.prependListener('request', (request) => {
    if (request.method === 'GET') reads++;
    else writes++;
  });
  api.app.addHook('onSend', async (request, reply, payload) => {
    if (request.url === '/api/session') sessions.push(reply.statusCode);
    if (request.url === submission && request.method === 'POST') {
      attempts.push({ body: request.body, status: reply.statusCode, run: JSON.parse(payload).id });
    }
    // Drop the receipt only after the real storage transaction committed.
    if (request.url === submission && reply.statusCode === 201 && !lost) {
      assert.equal(api.store.list('runs').length, 1);
      lost++;
      reply.code(503);
      return '{"error":"Receipt unavailable"}';
    }
    return payload;
  });
  const invite = await fixture.invite();
  const claim = await api.app.inject({
    method: 'POST',
    url: claimUrl,
    headers: fixture.headers(invite.newToken),
    payload: invite.claim,
  });
  assert.equal(claim.statusCode, 200);
  const deviceId = invite.ready.deviceId;
  assert.equal(claim.json().deviceId, deviceId);
  const admin = async (url, payload) => {
    const response = await api.app.inject({
      method: 'POST',
      url,
      headers: fixture.headers(invite.ownerToken),
      payload,
    });
    assert.ok([200, 201].includes(response.statusCode));
    return response.json();
  };
  const room = (await admin('/api/rooms', { name: 'Windows test' })).id;
  const create = async (title) => (await admin('/api/rooms/' + room + '/threads', { title })).id;
  const thread = await create('Original');
  const other = await create('Unrelated');
  await admin('/api/rooms/' + room + '/agents', { label: 'Observer', modelId: 'mock-alpha' });
  const { credentialConfigured, ...metadata } = api.registry.get('mock-alpha');
  const update = await api.app.inject({
    method: 'PUT',
    url: '/api/models/mock-alpha',
    headers: fixture.headers(invite.ownerToken),
    payload: { ...metadata, latencyMs: 2000 },
  });
  assert.equal(update.statusCode, 200);
  api.engine.start();
  submission = '/api/threads/' + thread + '/runs';
  const revocation = '/api/devices/' + deviceId + '/revoke';
  const origin = await api.app.listen({ host: '127.0.0.1', port: 0 });
  const setup = exportNativeSetup(
    fixture.dbPath,
    {
      origin,
      deviceId,
      platform: 'windows',
      redirectUri: 'http://127.0.0.1:49199/callback',
    },
    { testLoopback: true },
  );
  const config = { setup, room, thread, other, prompt: 'Question ' + nonce(), draft: 'Unsent ' + nonce() };
  const nextAccess = () => fixture.token({ azp: setup.clientId });
  const first = nonce(),
    rotated = nonce();
  const servers = [process.pid];
  let worker;
  const sample = async () => {
    if (!worker) return;
    const stats = await worker.sample();
    reads += stats.reads;
    writes += stats.writes;
    sessions.push(...stats.sessions);
    attempts.push(...stats.attempts);
  };
  const freshServer = async () => {
    if (worker) {
      await sample();
      await worker.finish();
    } else await api.app.close();
    worker = launchAgency({ dbPath: fixture.dbPath, origin, oidc: fixture.oidc, submission });
    const ready = await worker.start();
    assert.equal(ready.origin, origin);
    assert.ok(!servers.includes(worker.pid));
    servers.push(worker.pid);
  };
  async function ownerRead() {
    const url = origin + '/api/state?' + new URLSearchParams({ roomId: room, threadId: thread });
    const response = await fetch(url, { headers: fixture.headers(await fixture.token()), redirect: 'error' });
    assert.equal(response.status, 200);
    const data = await response.json();
    const runState = data.runs.map((r) => [r.id, r.state, r.invocations]);
    const history = data.messages.map((m) => [m.id, m.content]);
    return { runState, history };
  }
  let owned = false,
    peerOwned = false,
    peerConfig,
    peerRefresh;
  const peerOffline = [];
  async function checkPeer(phase, expected) {
    const before = reads + writes;
    const client = start(phase, { ...peerConfig, ...expected });
    await client.expect('offline');
    await sample();
    peerOffline.push(reads + writes - before);
    assert.equal(reads + writes, before);
    const next = nonce();
    client.send({
      previous: peerRefresh,
      next,
      access: await fixture.token({ azp: peerConfig.setup.clientId }),
    });
    await client.expect('converged');
    if (phase === 'peer-final') await client.expect('cleared');
    await client.finish();
    await sample();
    peerRefresh = next;
    assert.equal(writes, 2);
  }
  try {
    const writer = start('write', config);
    await writer.expect('vacant');
    owned = true;
    const rival = start('contend', {});
    await rival.expect('excluded');
    await rival.finish();
    if (restartAgency) {
      step = 'pair separate Windows installation';
      const peer = await fixture.invite();
      const response = await api.app.inject({
        method: 'POST',
        url: claimUrl,
        headers: fixture.headers(peer.newToken),
        payload: peer.claim,
      });
      assert.equal(response.statusCode, 200);
      const pairing = exportNativeSetup(
        fixture.dbPath,
        {
          origin,
          deviceId: peer.ready.deviceId,
          platform: 'windows',
          redirectUri: 'http://127.0.0.1:49199/callback',
        },
        { testLoopback: true },
      );
      assert.notEqual(pairing.clientId, setup.clientId);
      assert.equal(response.json().deviceId, peer.ready.deviceId);
      assert.notEqual(peer.ready.deviceId, deviceId);
      peerConfig = { ...config, peer: true, setup: pairing, draft: 'Peer draft ' + nonce() };
      const reader = start('peer-initial', peerConfig);
      await reader.expect('vacant');
      peerOwned = true;
      peerRefresh = nonce();
      reader.send({ access: peer.newToken, next: peerRefresh });
      await reader.expect('converged');
      await reader.finish();
      assert.equal(writer.proc.exitCode, null);
      assert.deepEqual(sessions, [200]);
      assert.equal(writes, 0);
      assert.equal(api.store.list('runs').length, 0);
      const peerSealed = readFileSync(join(peerCache, 'discussions.v1.gcm'));
      for (const value of [peerConfig.draft, peerRefresh, peer.newToken, pairing.clientId])
        assert.ok(!peerSealed.includes(value));
    }
    writer.send({ access: invite.newToken, next: first });
    await writer.expect('persisted');
    assert.deepEqual([writes, lost], [1, 1]);
    const [run] = api.store.list('runs');
    assert.equal(run.threadId, thread);
    assert.equal(run.state, 'running');
    assert.equal(writer.proc.exitCode, null);
    assert.ok(writer.proc.kill());
    assert.equal((await writer.closed).signal, 'SIGTERM');
    step = 'after writer exit';
    const exited = Date.now();
    const ciphertext = readFileSync(sealed);
    assert.ok(ciphertext.length > 28 && ciphertext.length <= 524288 + 28);
    for (const text of [config.prompt, config.draft, first, invite.newToken, setup.clientId, run.requestKey])
      assert.ok(!ciphertext.includes(text));
    assert.deepEqual(readdirSync(cache), ['discussions.v1.gcm']);
    assert.equal(api.store.require('runs', run.id).state, 'running');
    const atExit = reads + writes;
    const deadline = Date.now() + 15000;
    while (api.store.require('runs', run.id).state !== 'completed' && Date.now() < deadline) await delay(40);
    const final = api.store.require('runs', run.id);
    assert.equal(final.state, 'completed');
    assert.equal(final.invocations, 1);
    const messages = api.store.list('messages');
    assert.equal(messages.length, 2);
    assert.equal(messages[0].content, config.prompt);
    const reply = messages[1].content;
    assert.ok(reply.length > 0);
    if (restartAgency) {
      step = 'restart after offline completion';
      await freshServer();
    }
    await delay(15); // Separate the process boundary from the recorded completion tick.
    const reopened = Date.now();
    const expectedHistory = { reply, run: run.id, messageIds: messages.map((m) => m.id) };
    const second = start('restore', { ...config, ...expectedHistory });
    await second.expect('offline');
    await sample();
    const offlineRequests = [reads + writes - atExit];
    assert.deepEqual(offlineRequests, [0]);
    assert.deepEqual(sessions, restartAgency ? [200, 200] : [200]);
    second.send({ access: await nextAccess(), previous: first, next: rotated });
    // Fresh authentication, scope selection and an explicit reconnect are reads only.
    await second.expect('awaiting-retry');
    await sample();
    assert.equal(writes, 1);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].body.requestKey, run.requestKey);
    assert.equal(attempts[0].body.prompt, config.prompt);
    if (peerConfig) assert.ok(!JSON.stringify(messages).includes(peerConfig.draft));
    assert.equal(attempts[0].run, run.id);
    assert.equal(attempts[0].status, 201);
    second.send({ retry: true });
    await second.expect('converged');
    await second.finish();
    await sample();
    assert.deepEqual(sessions, restartAgency ? [200, 200, 200] : [200, 200]);
    assert.equal(writes, 2);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.ok(!readFileSync(sealed).equals(ciphertext));

    step = 'revoke other installation';
    if (restartAgency) {
      await checkPeer('peer-read', expectedHistory);
      assert.deepEqual(sessions, [200, 200, 200, 200]);
      // The operator registration must see the same work over HTTP. Account for
      // its operator requests separately from the Flutter client's writes.
      const expected = {
        runState: [[run.id, 'completed', 1]],
        history: messages.map((m) => [m.id, m.content]),
      };
      assert.deepEqual(await ownerRead(), expected);
      const response = await fetch(origin + revocation, {
        method: 'POST',
        redirect: 'error',
        headers: { ...fixture.headers(await fixture.token()), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      const operator = await worker.sample();
      assert.deepEqual(
        [operator.reads, operator.writes, operator.attempts.length, operator.sessions.length],
        [1, 1, 0, 0],
      );
      step = 'restart after revocation';
      await freshServer();
      assert.deepEqual(await ownerRead(), expected);
      const survivor = await worker.sample();
      assert.deepEqual(
        [survivor.reads, survivor.writes, survivor.attempts.length, survivor.sessions.length],
        [1, 0, 0, 0],
      );
    } else await admin(revocation, {});
    const before = reads + writes;
    const third = start('revoke', { ...config, reply });
    await third.expect('offline');
    await sample();
    offlineRequests.push(reads + writes - before);
    assert.deepEqual(offlineRequests, [0, 0]);
    third.send({ access: await nextAccess(), previous: rotated, next: nonce() });
    await third.expect('purged');
    assert.deepEqual(readdirSync(cache), []);
    third.send({ signOut: true });
    await third.expect('signed-out');
    await third.finish();
    await sample();
    assert.deepEqual(sessions, restartAgency ? [200, 200, 200, 200, 401] : [200, 200, 401]);
    assert.equal(reads + writes, before + 1);
    assert.deepEqual(readdirSync(cache), []);
    const fourth = start('verify', { setup });
    await fourth.expect('empty');
    await fourth.finish();
    await sample();
    owned = false;
    assert.equal(reads + writes, before + 1);
    assert.equal(writes, 2);
    if (worker) {
      await checkPeer('peer-final', expectedHistory);
      peerOwned = false;
      assert.deepEqual(sessions, [200, 200, 200, 200, 401, 200]);
      assert.deepEqual(peerOffline, [0, 0]);
      assert.deepEqual(readdirSync(peerCache), []);
      await worker.finish();
      worker = undefined;
      assert.equal(servers.length, 3);
      assert.equal(attempts.length, 2);
      assert.ok(!existsSync(fixture.dbPath + '.lock'));
    }
    step = 'independent SQLite readback';
    const inspection = inspect(fixture.dbPath, run, config, reply, exited, reopened);
    return {
      run: run.id,
      sessions,
      lost,
      writes,
      ...inspection,
      ...(restartAgency
        ? {
            agencyProcesses: servers,
            ownerReadbacks: 2,
            peerOffline,
            peerConverged: true,
            revokedAfterReopen: true,
          }
        : {}),
      sealedBytes: ciphertext.length,
      explicitRetries: 1,
      identicalSubmissions: true,
      automaticRetries: 0,
      processes: observations,
      offlineRequests,
      leaseContender: 'excluded',
      afterRevocation: 'empty',
    };
  } finally {
    await stopChildren();
    await worker?.abort();
    const clear = async (config) => {
      const failure = step;
      const cleanup = start('cleanup', config);
      await cleanup.expect('cleared');
      await cleanup.finish();
      step = failure;
    };
    try {
      if (peerOwned) await clear({ setup: peerConfig.setup, peer: true });
    } finally {
      if (owned) await clear({ setup });
    }
  }
}

async function verify() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.argv.length, restartAgency ? 4 : 3);
  assert.ok(existsSync(join(win, 'flutter_tester.exe')));
  mkdirSync(root);
  let fixture;
  try {
    step = 'compile';
    compile();
    step = 'fixture';
    fixture = await enrollmentHttpFixture();
    return await exercise(fixture);
  } finally {
    await stopChildren();
    if (fixture) await fixture.close();
    // Only our temporary compiler output, empty test directory and lock.
    assert.equal(realpathSync(root), root);
    for (const path of [kernel, join(root, 'session.lock'), join(root, 'peer.lock')])
      if (existsSync(path)) unlinkSync(path);
    if (existsSync(cache)) rmdirSync(cache);
    if (existsSync(peerCache)) rmdirSync(peerCache);
    rmdirSync(root);
  }
}

try {
  console.log(JSON.stringify(await verify()));
} catch (error) {
  const line = error.stack?.match(/verify-windows-drafts\.mjs:(\d+)/)?.[1] ?? 'unknown';
  console.error('Windows draft test failed at ' + step + ' (line ' + line + ').');
  process.exitCode = 1;
}
