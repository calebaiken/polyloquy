// Explicit Windows lab only. No production overrides or external listeners.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { createApp } from '../../dist/server/app.js';
import { Store } from '../../dist/server/storage.js';
import { bootstrapOwner, enrollOperatorDevice } from '../../dist/server/security.js';
import { installationClient } from '../keycloak-profile.mjs';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { startTestProxy, until } from './loopback-proxy.mjs';
import { nativeCallback, nativeFixture, nativeRequest } from './native-identity.mjs';

const digest = input => createHash('sha256').update(input).digest('hex');

export function compilePair(root, sourceRoot, check) {
  const id = randomBytes(16).toString('hex');
  // Keep the longest cache staging path within the Win32 file API limit.
  const cwd = join(realpathSync(tmpdir()), 'pair-' + id);
  check(join(cwd, 'Polyloquy.test.' + id + '-owner.offline-cache-v1', 'discussions.v1.gcm.tmp').length < 260,
    'Shorter per-user temporary directory required');
  mkdirSync(cwd);
  const kernel = join(root, 'pair-' + id + '.dill');
  check(isAbsolute(process.env.FLUTTER_ROOT ?? ''), 'Local Flutter SDK required');
  const sdk = join(process.env.FLUTTER_ROOT, 'bin/cache');
  const engine = join(sdk, 'artifacts/engine');
  const win = join(engine, 'windows-x64');
  const result = spawnSync(join(sdk, 'dart-sdk/bin/dartaotruntime.exe'), [
    join(win, 'frontend_server_aot.dart.snapshot'),
    '--sdk-root', join(engine, 'common/flutter_patched_sdk') + '/',
    '--target=flutter', '--no-link-platform', '--packages', '.dart_tool/package_config.json',
    '--output-dill', kernel, 'integration_lab/windows_pair.dart',
  ], { cwd: join(sourceRoot, 'clients/polyloquy'), windowsHide: true, timeout: 120000, stdio: 'ignore' });
  check(result.status === 0, 'Windows pair kernel compilation failed');
  return { id, cwd, kernel, executable: join(win, 'flutter_tester.exe'), kernelSha256: digest(readFileSync(kernel)) };
}

// Launch a new engine for every cold start. Never import its error text into a
// receipt. The form driver sees a public PKCE challenge, never the verifier.
function runner(config, fixture, devices) {
  const { check, issuer, redirect, authorize, cluster, compiled } = config;
  const { id, cwd, kernel, executable } = compiled;
  const owned = new Set();
  const env = { ...fixture.env, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT };
  const issuerCert = readFileSync(join(cluster.folder, 'issuer.crt'), 'utf8');
  const launches = [];
  async function launch(phase, device, history) {
    const first = phase === 'prepare' || phase === 'submit';
    check(first !== owned.has(device), 'Unexpected credential target state');
    const started = Date.now();
    const proc = spawn(executable, [
      '--disable-vm-service', '--disable-vm-service-publication', '--enable-software-rendering', kernel,
    ], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 125000 });
    const closed = new Promise(resolve => {
      proc.once('error', () => resolve(null));
      proc.once('close', code => resolve(code));
    });
    proc.stdin.on('error', () => {});
    const reader = createInterface({ input: proc.stdout, terminal: false })[Symbol.asyncIterator]();
    async function expect(kind) {
      const { value } = await reader.next();
      check(value && value.length <= 16384, phase + ' engine exited before ' + kind);
      const frame = JSON.parse(value);
      if (frame.kind === 'failed' && /^[0-9,]{0,25}$/.test(frame.value)) {
        check(false, phase + ' Flutter assertion lines ' + frame.value);
      }
      check(frame.kind === kind, phase + ' unexpected client response');
      return frame.value;
    }
    try {
      proc.stdin.end(JSON.stringify({ id, phase, peer: device === devices[1],
        setup: device.setup, issuerCert, cert: fixture.cert }) + '\n');
      if (first) {
        await expect('vacant');
        owned.add(device);
        const url = nativeRequest(await expect('authorization'), { issuer, clientId: device.clientId, redirect }, check);
        await nativeCallback(await authorize(url), redirect, check);
      }
      if (history) check(await expect('history') === history, phase + ' history differs from committed agency');
      await expect('done');
      check(await closed === 0, phase + ' client shutdown failed');
      launches.push({ phase, pid: proc.pid, started, exited: Date.now() });
      if (['denied', 'logout', 'cleanup'].includes(phase)) owned.delete(device);
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      await closed;
    }
  }
  async function clear() {
    for (const device of [...owned]) {
      try { await launch('cleanup', device); } catch { /* attempt both isolated targets */ }
    }
    check(owned.size === 0, 'Test credential cleanup unconfirmed');
  }
  return { launch, launches, clear };
}

function inspect(path, attempts, exitTime, reopenTime, check) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(r => JSON.parse(r.data));
    const one = table => {
      const records = rows(table);
      check(records.length === 1, 'Unexpected ' + table + ' count');
      return records[0];
    };
    const run = one('runs'), request = one('requests'), job = one('jobs'), usage = one('usage'), artifact = one('artifacts');
    const messages = rows('messages');
    const [prompt, answer] = messages;
    check(run.state === 'completed' && run.invocations === 1 && job.state === 'completed' &&
      job.attempts === 1 && job.accountedAttempt === 1 && usage.estimated === false && usage.costUsd === 0,
      'Invocation accounting mismatch');
    check(messages.length === 2 && prompt.id === run.promptMessageId && answer.jobId === job.id &&
      usage.jobId === job.id && artifact.content === answer.content && answer.content.length > 0 &&
      !JSON.stringify(messages).includes(' draft ') && request.id === run.requestKey &&
      [request, job, usage, artifact, answer].every(row => row.runId === run.id), 'Broken transcript linkage');
    check(attempts.every(a => a.status === 201 && a.run === run.id && isDeepStrictEqual(a.body, attempts[0].body)),
      'Retry changed the admitted command or run');
    const completed = Date.parse(run.updatedAt);
    check(exitTime < completed && completed < reopenTime, 'Task did not finish between client processes');
    return { history: digest(JSON.stringify([run.id, ...messages.map(m => [m.id, m.content])])),
      exitToCompletionMs: completed - exitTime, completionToReopenMs: reopenTime - completed,
      invocations: run.invocations, attempts: job.attempts, messages: messages.length, mockCostUsd: usage.costUsd };
  } finally { db.close(); }
}

async function exercise(config, fixture, devices, app, proxy, observations) {
  const { attempts, responseCodes, authenticatedSessions } = observations;
  const { check, redirect, postgres } = config;
  const { dbPath } = fixture;
  for (const device of devices) {
    device.setup = exportNativeSetup(dbPath, { origin: proxy.origin, deviceId: device.id, platform: 'windows', redirectUri: redirect });
  }
  const [owner, peer] = devices;
  const { launch, launches, clear } = runner(config, fixture, devices);
  const clientIds = devices.map(d => d.idpClientId);
  const bothSignedIn = async () => {
    const rows = await postgres.clientSessionCounts(clientIds);
    return clientIds.every(id => rows.some(r => r.clientId === id && r.sessions === 1));
  };
  try {
    await launch('prepare', owner);
    check(attempts.length === 0, 'Opening the project submitted work');
    await launch('submit', peer);
    const exited = launches.at(-1).exited;
    check(attempts.length === 1 && attempts[0].status === 201, 'First admission missing');
    await until(bothSignedIn, 'two independent provider sessions');
    await until(() => app.store.get('runs', attempts[0].run)?.state === 'completed', 'disconnected completion');
    // Use the start of the first independent read as a conservative bound.
    const reopened = Date.now();
    const counts = inspect(dbPath, attempts, exited, reopened, check);
    await launch('retry', peer, counts.history);
    check(attempts.length === 2, 'Explicit retry missing');
    await launch('revoke', owner, counts.history);
    // Restore and the two device-directory reads all check the current binding.
    check(isDeepStrictEqual(authenticatedSessions, [200, 200, 200, 200, 200, 200]),
      'Unexpected session status before peer reconnect');
    await launch('denied', peer);
    const peerRestore = authenticatedSessions.at(-1);
    check(peerRestore === 401, 'Peer was not denied by the agency');
    check(await bothSignedIn(), 'Expected local denial before provider retirement');
    await launch('logout', owner, counts.history);
    check(attempts.length === 2 && isDeepStrictEqual(inspect(dbPath, attempts, exited, reopened, check), counts),
      'History or accounting changed after retry');
    check(isDeepStrictEqual(responseCodes, [503, 201]), 'Unexpected final submission status codes');
    check(authenticatedSessions.length === 8 && authenticatedSessions.at(-1) === 200,
      'Revoking installation did not retain authority');
    const retired = app.store.db.prepare('SELECT data FROM security_devices').all().map(r => JSON.parse(r.data));
    check(retired.length === 2 && retired.every(d => d.state === 'revoked' && d.idpCleanup === 'pending'),
      'Local device retirement did not persist');
    return { agency: basename(fixture.directory), kernelSha256: config.compiled.kernelSha256,
      nginxSha256: fixture.nginxSha256, launches, ...counts, providerSessions: [1, 1],
      pkce: 'S256', otpLogins: 2, rejectedUntrustedTLS: true, responseCodes, authenticatedSessions,
      separateDrafts: true, rotatedBoth: true, peerRestore, ownerStillAuthorized: true,
      vaultCleanup: true, localRevocations: 2, providerRetirement: 'pending until disposable realm removal' };
  } finally { await clear(); }
}

export async function verifyPair(config) {
  const { root, admin, realm, issuer, ownerId, clientId, clientInternalId, apiSecret, apiClientId, redirect, check } = config;
  const fixture = nativeFixture(root, check);
  const { directory, dbPath, env, nginx, cert } = fixture;
  const secondId = 'polyloquy-device-' + randomUUID();
  const clients = 'realms/' + realm + '/clients';
  await admin(clients, 'POST', installationClient(secondId, redirect));
  const [second] = await admin(clients + '?clientId=' + secondId);
  check(second.clientId === secondId && second.id !== clientInternalId, 'Second registration missing');
  const store = new Store(dbPath);
  let devices;
  try {
    bootstrapOwner(store, { issuer, subject: ownerId });
    devices = [
      enrollOperatorDevice(store, { clientId, idpClientId: clientInternalId, label: 'First Windows lab' }),
      enrollOperatorDevice(store, { clientId: secondId, idpClientId: second.id, label: 'Second Windows lab' }),
    ];
  } finally { store.close(); }
  const app = await createApp({ dbPath, workspaceRoot: join(directory, 'tools'), startScheduler: 'after-listen',
    oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret } });
  let proxy;
  try {
    const observations = { attempts: [], responseCodes: [], authenticatedSessions: [] };
    const { attempts } = observations;
    const submission = req => req.method === 'POST' && req.routeOptions.url === '/api/threads/:id/runs';
    app.app.addHook('onResponse', async (req, reply) => {
      if (submission(req)) observations.responseCodes.push(reply.statusCode);
      if (req.url === '/api/session' && req.headers.authorization) {
        observations.authenticatedSessions.push(reply.statusCode);
      }
    });
    app.registry.save({ ...app.registry.get('mock-alpha'), latencyMs: 4000 });
    // Fault only the first HTTP receipt, after the normal handler has committed.
    app.app.addHook('onSend', async (req, reply, payload) => {
      if (submission(req)) {
        attempts.push({ body: req.body, status: reply.statusCode, run: JSON.parse(payload).id });
        if (attempts.length === 1 && reply.statusCode === 201) {
          reply.code(503);
          return '{"error":"Receipt unavailable"}';
        }
      }
      return payload;
    });
    const backend = new URL(await app.app.listen({ port: 0, host: '127.0.0.1' }));
    app.startRuntime();
    proxy = await startTestProxy({ root: directory, env, nginx, backend, ca: cert });
    return await exercise(config, fixture, devices, app, proxy, observations);
  } finally {
    try { await proxy?.close(); } finally { await app.app.close(); }
  }
}
