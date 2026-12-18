// Test-only loopback fault between nginx and the isolated compiled agency.
// All runtime credentials and cache keys are synthetic and stay in pipes/memory.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as http } from 'node:http';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy, until } from '../support/loopback-proxy.mjs';
import { stackClient } from './stack-api.mjs';
import { activateBatch, retry, setup } from './queue-client.mjs';
import { auditSnapshot, drain, verifyProxy } from './check-queue.mjs';

const host = '127.0.0.1';
const hash = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

export async function faultBridge(backend, devices, observe = () => {}, beforeWrite = () => {}) {
  assert.equal(backend.hostname, host);
  assert.equal(backend.protocol, 'http:');
  let armed, dropped, repeat, writes = 0;
  const streams = devices.map(() => new Set());
  const server = createServer((req, res) => {
    const path = req.url;
    if (!path.startsWith('/api/')) return res.destroy();
    const authorization = req.headers.authorization;
    const index = !authorization ? -1 : devices.findIndex(d =>
      d.fingerprint ? d.fingerprint === hash(authorization) : d.token && authorization === 'Bearer ' + d.token);
    const drop = armed && index === armed.index && req.method === 'POST' && path === armed.path;
    const retrying = repeat && index === repeat.index && req.method === 'POST' && path === repeat.path;
    if (req.method !== 'GET') writes++;
    if (drop) armed = null;
    const outgoing = http({ hostname: host, port: backend.port, path, method: req.method, agent: false,
      headers: { ...req.headers, host: backend.host, connection: 'close' } });
    const body = [];
    if (drop || retrying) req.on('data', chunk => body.push(chunk));
    if (retrying) req.once('end', () => { repeat.digest = hash(JSON.parse(Buffer.concat(body))); });
    outgoing.on('error', () => res.destroy());
    res.once('close', () => outgoing.destroy());
    outgoing.on('response', reply => {
      reply.on('error', () => res.destroy());
      const hold = observe(index, req.method, path, reply, res);
      if (drop && reply.statusCode === 201) {
        const data = [];
        reply.on('data', chunk => data.push(chunk));
        reply.on('end', () => {
          // Lose only the successful reply. nginx returns a gateway failure.
          dropped = { message: JSON.parse(Buffer.concat(body)), sent: JSON.parse(Buffer.concat(data)) };
          res.destroy();
        });
        return;
      }
      if (index >= 0 && path.startsWith('/api/events?') && reply.statusCode === 200) {
        const after = Number(new URL(path, backend).searchParams.get('after'));
        streams[index].add(after);
        res.once('close', () => streams[index].delete(after));
      }
      function forward() {
        if (res.destroyed) return;
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      }
      if (hold) hold.then(forward, () => res.destroy());
      else forward();
    });
    // Hold an already transmitted command before the agency sees it. Never
    // change its body, inject a result or retry after a downstream close.
    const wait = req.method === 'POST' && beforeWrite(index, path);
    if (wait) wait.then(() => {
      if (!res.destroyed && !outgoing.destroyed) req.pipe(outgoing);
    }, () => res.destroy());
    else req.pipe(outgoing);
  });
  server.listen(0, host);
  await once(server, 'listening');
  return {
    endpoint: new URL('http://' + host + ':' + server.address().port),
    streams,
    get writes() { return writes; },
    expectRetry(index, path) { repeat = { index, path: '/api' + path + '/communications' }; },
    checkRetry() {
      assert.ok(repeat.digest === hash(dropped.message), 'Retry changed the original request');
      repeat = undefined;
    },
    armPost(index, path) {
      assert.ok(!armed);
      armed = { index, path: '/api' + path };
      dropped = undefined;
    },
    receipt() { assert.ok(dropped && !armed); return dropped; },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

export function compile(root, sdk, entry = 'windows_queue', split = false) {
  assert.ok(['windows_queue', 'windows_revocation', 'windows_controls'].includes(entry));
  const cache = join(sdk, 'bin/cache'), engine = join(cache, 'artifacts/engine');
  const win = join(engine, 'windows-x64'), kernel = join(root, 'queue.dill');
  const source = resolve('clients/polyloquy');
  const application = join(source, 'integration_lab', entry + '.dart');
  function build(input, output, limit, imports = []) {
    execFileSync(join(cache, 'dart-sdk/bin/dartaotruntime.exe'), [
      ...(limit ? ['--old_gen_heap_size=' + limit, '--new_gen_semi_max_size=4', '--no-profiler'] : []),
      join(win, 'frontend_server_aot.dart.snapshot'),
      '--sdk-root', join(engine, 'common/flutter_patched_sdk') + '/', '--target=flutter', '--no-link-platform',
      ...(limit ? ['--no-embed-source-text'] : []), ...imports,
      '--packages', '.dart_tool/package_config.json', '--output-dill', output, input,
    ], { cwd: source, timeout: 120000, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  if (split) {
    assert.notEqual(entry, 'windows_queue');
    // Compile the locked Win32 bindings separately to reduce the compiler
    // high-water mark. No prior application libraries enter this build.
    const main = join(root, 'bindings.dart'), bindings = join(root, 'bindings.dill');
    writeFileSync(main, "import 'package:win32/win32.dart';\nvoid main() => throw StateError(ERROR_NOT_FOUND.toString());\n",
      { flag: 'wx' });
    build(main, bindings, 416);
    build(application, kernel, 500, ['--import-dill', bindings]);
    // The engine executes the first component's main. The second supplies
    // its imported libraries. A dependency-only launch must fail loudly.
    appendFileSync(kernel, readFileSync(bindings));
  } else build('integration_lab/' + entry + '.dart', kernel);
  return { tester: join(win, 'flutter_tester.exe'), kernel };
}

export function launch({ tester, kernel }, env, folder, config) {
  const child = spawn(tester, ['--disable-vm-service', '--disable-vm-service-publication',
    '--enable-software-rendering', kernel], { cwd: folder, env, windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'], timeout: 85000 });
  const stopped = new Promise(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', code => resolve(code));
  });
  const output = createInterface({ input: child.stdout, terminal: false })[Symbol.asyncIterator]();
  child.stdin.on('error', () => {});
  const tell = data => child.stdin.write(JSON.stringify(data) + '\n');
  async function receive() {
    const line = await output.next();
    if (line.done) throw new Error('Flutter ended before acknowledgement');
    let value;
    try { value = JSON.parse(line.value); } catch { throw new Error('Invalid Flutter acknowledgement'); }
    if (value.failed) throw new Error('Flutter queue check at lines ' + value.failed.filter(x => /^\d+$/.test(x)).join(','));
    return value;
  }
  tell(config);
  return { tell, receive, pid: child.pid,
    async finish() {
      assert.equal((await receive()).done, true);
      assert.equal(await stopped, 0);
    },
    async abort() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await stopped;
    } };
}

async function exercise(fixture, nginx, sdk) {
  const { root, source, env, start, stop, certificate, enroll } = fixture;
  const engine = compile(root, sdk);
  const devices = [await enroll(source), await enroll(source)];
  const backend = new URL(await start(source));
  const ca = readFileSync(certificate('agency').cert);
  const bridge = await faultBridge(backend, devices);
  let proxy, readers = [];
  try {
    proxy = await startTestProxy({ root, env, nginx, backend: bridge.endpoint, ca });
    const { send } = stackClient(proxy.origin, ca);
    for (const device of devices) device.session = await send('/session', device);
    const { scope, record } = await setup(send, ...devices);
    const requests = devices.map(device => (path, options) => send(path, device, options));
    const profiles = devices.map((device, index) => {
      const folder = join(root, 'reader-' + index);
      mkdirSync(folder, { mode: 0o700 });
      const setup = exportNativeSetup(join(source, 'forum.sqlite'), { origin: proxy.origin, platform: 'windows',
        deviceId: device.id, redirectUri: 'http://127.0.0.1:' + (18282 + index) + '/callback' });
      return { folder, config: { setup, device: device.id, access: device.token, cert: ca.toString('utf8'),
        key: randomBytes(32).toString('base64'), room: scope.room, thread: scope.thread, agents: scope.agents,
        draft: 'Unsent draft ' + randomBytes(16).toString('hex') } };
    });
    const rounds = [];
    let prior = record.cursor, interval, batch, starts = 0;
    for (let turn = 0; turn <= 4; turn++) {
      const sender = turn % 2, owner = 1 - sender, before = bridge.writes;
      console.error('Opening two Flutter clients after', turn, 'batches');
      for (const [i, { folder, config }] of profiles.entries()) {
        readers.push(launch(engine, env, folder, { ...config, prior, turn, head: interval?.last,
          pending: turn > 0 && i === owner }));
        starts++;
      }
      assert.ok(readers[0].pid && readers[1].pid && readers[0].pid !== readers[1].pid);
      if (turn) {
        const reads = await Promise.all(readers.map(c => c.receive()));
        assert.deepEqual(reads[0], reads[1]);
        assert.equal(reads[0].head, interval.last);
        assert.equal(reads[0].prior, prior);
        prior = interval.last;
        rounds.push({ ...interval, reads });
        if (turn === 3) {
          await until(() => bridge.streams.every(s => s.has(prior)), 'Streams before outage');
          await stop();
          const offline = await Promise.all(readers.map(c => c.receive()));
          assert.ok(offline.every(o => o.offline));
          assert.equal(bridge.writes, before, 'Automatic write during outage');
          assert.equal(await start(source, Number(backend.port)), backend.origin);
          const resumed = await Promise.all(readers.map(c => c.receive()));
          assert.ok(resumed.every(o => o.resumed));
          for (const { config } of profiles) config.draft += ' edited offline';
        }
        assert.equal(bridge.writes, before, 'Automatic write on restore');
        bridge.expectRetry(owner, scope.path);
        readers.forEach((c, i) => c.tell({ retry: i === owner }));
      }
      const ready = await Promise.all(readers.map(c => c.receive()));
      assert.ok(ready.every(r => r.ready && r.cursor === prior));
      await until(() => bridge.streams.every(s => s.has(prior)), 'Flutter room subscriptions');
      assert.equal(bridge.writes, before + Number(turn > 0), 'Wrong explicit retry count');
      if (turn) {
        bridge.checkRetry();
        await retry(requests[sender], scope, batch);
      }
      const finished = turn === 4, beforeSend = bridge.writes;
      if (!finished) {
        await delay(4100);
        bridge.armPost(sender, scope.path + '/communications');
      }
      readers.forEach((c, i) => c.tell(finished ? { finish: true } : { send: i === sender }));
      const observed = finished ? [] : await Promise.all(readers.map(c => c.receive()));
      await Promise.all(readers.map(c => c.finish()));
      readers = [];
      await until(() => bridge.streams.every(s => !s.size), 'Closed room streams');
      assert.equal(bridge.writes, beforeSend + Number(!finished), 'Unrequested write before activation');
      if (finished) break;
      const { message, sent } = bridge.receipt();
      assert.equal(message.body, 'Independent bounded batch ' + (turn + 1));
      assert.ok(observed.every(o => o.observed === sent.id));
      assert.equal(observed[sender].keyHash, hash(message.requestKey));
      assert.equal(observed[owner].keyHash, null);
      for (const { folder, config } of profiles) {
        const file = readFileSync(join(folder, 'discussions.v1.gcm'));
        assert.ok(file.length > 28 && ![config.draft, config.access, config.key, message.body, message.requestKey]
          .some(s => file.includes(s)), 'Unsealed data in discussion file');
      }
      batch = await activateBatch(requests[sender], scope, message, sent);
      interval = await drain(source, turn + 1);
      if (turn === 1) {
        await stop();
        assert.equal(await start(source, Number(backend.port)), backend.origin);
      }
    }
    assert.equal(starts, 10);
    const report = await auditSnapshot(fixture, record, rounds, true);
    return { ...report, flutterStarts: starts, lostConfirmations: rounds.length, automaticWrites: 0,
      suspendedRetriesRefused: rounds.length, newerDraftsRetained: rounds.length / 2,
      resumedAfterLiveRestart: profiles.length, offlineEditsRestored: profiles.length };
  } finally {
    await Promise.all(readers.map(c => c.abort()));
    await proxy?.close();
    await bridge.close();
  }
}

if (import.meta.main) {
  const [nginx, sdk] = process.argv.slice(2);
  verifyProxy(nginx);
  assert.ok(isAbsolute(sdk));
  try {
    const result = await withTestAgency(fixture => exercise(fixture, nginx, sdk));
    console.log(JSON.stringify(result));
  } catch (error) {
    // Never echo process arguments, bodies, or device credentials.
    const where = error.stack?.match(/check-flutter-queue\.mjs:(\d+):/)?.[1];
    const detail = /^Flutter queue check at lines [0-9,]*$/.test(error.message) ? error.message : error.code;
    console.error('Flutter queue check failed at', where, detail);
    process.exitCode = 1;
  }
}
