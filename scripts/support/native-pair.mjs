// Explicit Windows lab only. No production overrides or external listeners.
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { createApp } from '../../dist/server/app.js';
import { Store } from '../../dist/server/storage.js';
import { bootstrapOwner, enrollOperatorDevice } from '../../dist/server/security.js';
import { installationClient } from '../keycloak-profile.mjs';
import { bodyHash, reopenAgency } from './reopened-agency.mjs';
import { compileWindowsLab } from './windows-kernel.mjs';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { startTestProxy, until } from './loopback-proxy.mjs';
import { nativeCallback, nativeFixture, nativeRequest } from './native-identity.mjs';
import { invitationForPeer, prepareEnrollment, verifyConsumption } from './enrollment-lab.mjs';

const digest = input => createHash('sha256').update(input).digest('hex');

export function compilePair(root, sourceRoot, check) {
  const id = randomBytes(16).toString('hex');
  // Keep the longest cache staging path within the Win32 file API limit.
  const cwd = join(realpathSync(tmpdir()), 'pair-' + id);
  check(join(cwd, 'Polyloquy.test.' + id + '-owner.offline-cache-v1', 'discussions.v1.gcm.tmp').length < 260,
    'Shorter per-user temporary directory required');
  mkdirSync(cwd);
  const kernel = join(root, 'pair-' + id + '.dill');
  const executable = compileWindowsLab(sourceRoot, kernel, 'windows_pair', check);
  return { id, cwd, kernel, executable, kernelSha256: digest(readFileSync(kernel)) };
}

// Launch a new engine for every cold start. Never import its error text into a
// receipt. The form driver sees a public PKCE challenge, never the verifier.
export function cleanupDiagnostic(value) {
  const match = typeof value === 'string' && /^(idle|remove|readback|cleared|residual)\/([01?]{3})$/.exec(value);
  if (!match) return 'Invalid cleanup diagnostic';
  const [session, key, files] = [...match[2]].map(bit => ({ '1': 'present', '0': 'absent', '?': 'unknown' })[bit]);
  return 'Logout cleanup failed (' + match[1] + '). Session ' + session + ', key ' + key + ', files ' + files;
}

function runner(config, fixture, devices) {
  const { check, issuer, redirect, authorize, cluster, compiled } = config;
  const { id, cwd, kernel, executable } = compiled;
  const owned = new Set();
  const env = { ...fixture.env, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT };
  const issuerCert = readFileSync(join(cluster.folder, 'issuer.crt'), 'utf8');
  const launches = [];
  async function launch(phase, device, history, invitation) {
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
      if (frame.kind === 'cleanup_failed' && phase === 'logout') {
        check(false, cleanupDiagnostic(frame.value));
      }
      if (frame.kind === 'failed' && /^[0-9,]{0,25}$/.test(frame.value)) {
        check(false, phase + ' Flutter assertion lines ' + frame.value);
      }
      check(frame.kind === kind, phase + ' unexpected client response');
      return frame.value;
    }
    try {
      proc.stdin.end(JSON.stringify({ id, phase, deviceId: device.id, peer: device === devices[1],
        setup: device.setup, issuerCert, cert: fixture.cert, enroll: config.enroll,
        revokePending: config.revokePending, invitation }) + '\n');
      if (first) {
        await expect('vacant');
        owned.add(device);
        const url = nativeRequest(await expect('authorization'), { issuer, clientId: device.clientId, redirect }, check);
        await nativeCallback(await authorize(url), redirect, check);
      }
      const handoff = config.enroll && phase === 'prepare' ? await expect('invitation') : undefined;
      if (history) check(await expect('history') === history, phase + ' history differs from committed agency');
      const unconfirmed = phase === 'pending' ? await expect('unconfirmed') : undefined;
      await expect('done');
      check(await closed === 0, phase + ' client shutdown failed');
      launches.push({ phase, pid: proc.pid, started, exited: Date.now() });
      if (['logout', 'cleanup', config.revokePending ? 'purged' : 'denied'].includes(phase)) owned.delete(device);
      return handoff ?? unconfirmed;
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

function sameBody(attempt, original) {
  return attempt.hash ? attempt.hash === bodyHash(original.body) : isDeepStrictEqual(attempt.body, original.body);
}

function inspect(path, observations, exitTime, reopenTime, check) {
  const { attempts, deliveries } = observations;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(r => JSON.parse(r.data));
    const one = table => {
      const records = rows(table);
      check(records.length === 1, 'Unexpected ' + table + ' count');
      return records[0];
    };
    const run = one('runs'), job = one('jobs'), usage = one('usage'), artifact = one('artifacts');
    const records = rows('requests');
    const request = records.find(r => r.runId === run.id);
    const message = one('communications'), delivery = one('deliveries'), agent = one('agents');
    const mailKey = 'communication:' + run.roomId + ':' + deliveries[0].body.requestKey;
    check(records.length === 2 && request && records.some(r => r.id === mailKey && r.communicationId === message.id) &&
      message.kind === 'work_request' && message.sender.kind === 'human' && message.threadId === run.threadId &&
      message.body === deliveries[0].body.body && isDeepStrictEqual(message.recipientAgentIds, [agent.id]) &&
      delivery.communicationId === message.id && delivery.agentId === agent.id && delivery.status === 'delivered' &&
      !delivery.taskId && rows('agent_tasks').length === 0, 'Mail was duplicated, misaddressed or activated');
    check(deliveries.every(a => a.status === 201 && a.id === message.id && sameBody(a, deliveries[0])),
      'Retry changed the admitted delivery');
    const messages = rows('messages');
    const [prompt, answer] = messages;
    check(run.state === 'completed' && run.invocations === 1 && job.state === 'completed' &&
      job.attempts === 1 && job.accountedAttempt === 1 && usage.estimated === false && usage.costUsd === 0,
      'Invocation accounting mismatch');
    check(messages.length === 2 && prompt.id === run.promptMessageId && answer.jobId === job.id &&
      usage.jobId === job.id && artifact.content === answer.content && answer.content.length > 0 &&
      !JSON.stringify(messages).includes(' draft ') && request.id === run.requestKey &&
      [request, job, usage, artifact, answer].every(row => row.runId === run.id), 'Broken transcript linkage');
    check(attempts.every(a => a.status === 201 && a.id === run.id && sameBody(a, attempts[0])),
      'Retry changed the admitted command or run');
    const completed = Date.parse(run.updatedAt);
    check(exitTime < completed && completed < reopenTime, 'Task did not finish between client processes');
    return { history: digest(JSON.stringify([run.id, ...messages.map(m => [m.id, m.content])])),
      exitToCompletionMs: completed - exitTime, completionToReopenMs: reopenTime - completed,
      invocations: run.invocations, attempts: job.attempts, messages: messages.length, mockCostUsd: usage.costUsd,
      mailHistory: digest(JSON.stringify([message.id, delivery.id, agent.id, message.body])) };
  } finally { db.close(); }
}

async function exercise(config, fixture, devices, app, proxy, observations, enrollment, restart) {
  const { attempts, deliveries, responseCodes, mailCodes, authenticatedSessions } = observations;
  const { check, redirect, postgres, revokePending } = config;
  check(!revokePending || (restart && enrollment), 'Pending revocation requires enrollment and restart');
  const { dbPath } = fixture;
  for (const device of devices) {
    device.setup = exportNativeSetup(dbPath, { origin: proxy.origin, deviceId: device.id, platform: 'windows', redirectUri: redirect });
  }
  const owner = devices[0];
  const { launch, launches, clear } = runner(config, fixture, devices);
  const record = () => {
    const rows = app.store.db.prepare('SELECT data FROM security_enrollments').all();
    check(rows.length === 1, 'Expected one enrollment record');
    return JSON.parse(rows[0].data);
  };
  const bothSignedIn = async () => {
    const clientIds = devices.map(d => d.idpClientId);
    const rows = await postgres.clientSessionCounts(clientIds);
    return clientIds.every(id => rows.some(r => r.clientId === id && r.sessions === 1));
  };
  try {
    const handoff = await launch('prepare', owner);
    check(attempts.length === 0 && deliveries.length === 0, 'Opening the project submitted work');
    let invitation;
    if (enrollment) {
      const pending = record();
      invitation = invitationForPeer(handoff, pending, check);
      const setup = exportNativeSetup(dbPath, { origin: proxy.origin, enrollmentId: pending.id });
      check(isDeepStrictEqual(setup, JSON.parse(handoff).setup), 'Owner setup differs from the agency export');
      check(setup.clientId === pending.clientId && pending.actorDeviceId === owner.id &&
        app.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get().n === 1,
        'Premature device access');
      devices.push({ id: pending.deviceId, clientId: pending.clientId, idpClientId: pending.idpClientId, setup });
    }
    const peer = devices[1];
    await launch('submit', peer, undefined, invitation);
    if (enrollment) verifyConsumption(record(), devices, config.enrollmentTrace, observations.invitationCodes, check);
    const exited = launches.at(-1).exited;
    check(attempts.length === 1 && deliveries.length === 1 && attempts[0].status === 201, 'First admission missing');
    await until(bothSignedIn, 'two independent provider sessions');
    await until(() => app.store.get('runs', attempts[0].id)?.state === 'completed', 'disconnected completion');
    // Use the start of the first independent read as a conservative bound.
    const reopened = Date.now();
    const counts = inspect(dbPath, observations, exited, reopened, check);
    const stopReplacement = restart ? await restart() : null;
    let agencyRestart, pendingRevocation;
    try {
      if (revokePending) {
        const keyDigest = await launch('pending', peer, counts.history);
        check(keyDigest === digest(JSON.stringify([attempts[0].body.requestKey, deliveries[0].body.requestKey])),
          'The restored pending requests differ from the admitted requests');
        pendingRevocation = { keyDigest };
      } else {
        await launch('retry', peer, counts.history);
      }
      await launch('revoke', owner, counts.history);
      await launch('denied', peer);
      check(await bothSignedIn(), 'Expected local denial before provider retirement');
      if (revokePending) await launch('purged', peer);
      await launch('logout', owner, counts.history);
    } finally {
      if (stopReplacement) agencyRestart = await stopReplacement();
    }
    // The replacement returns its observations only after closing the database.
    check(isDeepStrictEqual(authenticatedSessions, [200, 200, 200, 200, 200, 200, 401, 200]),
      'Unexpected session status or missing local denial');
    const peerRestore = authenticatedSessions[6];
    const expectedCodes = revokePending ? [503] : [503, 201];
    check(attempts.length === expectedCodes.length && deliveries.length === expectedCodes.length &&
      isDeepStrictEqual(inspect(dbPath, observations, exited, reopened, check), counts),
      'History or accounting changed after reopening');
    check(isDeepStrictEqual(responseCodes, expectedCodes) && isDeepStrictEqual(mailCodes, expectedCodes),
      'Unexpected final submission status codes');
    const readback = new DatabaseSync(dbPath, { readOnly: true });
    let retired;
    try { retired = readback.prepare('SELECT data FROM security_devices').all().map(r => JSON.parse(r.data)); }
    finally { readback.close(); }
    check(retired.length === 2 && retired.every(d => d.state === 'revoked' && d.idpCleanup === 'pending'),
      'Local device retirement did not persist');
    return { agency: basename(fixture.directory), kernelSha256: config.compiled.kernelSha256,
      nginxSha256: fixture.nginxSha256, launches, ...counts, providerSessions: [1, 1],
      ...(agencyRestart ? { agencyRestart } : {}),
      ...(pendingRevocation ? { pendingRevocation } : {}),
      ...(enrollment ? { enrollment: { ...enrollment.evidence, codes: observations.invitationCodes } } : {}),
      pkce: 'S256', otpLogins: 2, rejectedUntrustedTLS: true, responseCodes, mailCodes, authenticatedSessions,
      separateDrafts: true, rotatedBoth: true, peerRestore, ownerStillAuthorized: true,
      vaultCleanup: true, localRevocations: 2, providerRetirement: 'pending until disposable realm removal' };
  } finally { await clear(); }
}

export async function verifyPair(config) {
  const { root, admin, realm, issuer, ownerId, clientId, clientInternalId, apiSecret, apiClientId, redirect, check } = config;
  const fixture = nativeFixture(root, check);
  const { directory, dbPath, env, nginx, cert } = fixture;
  const enrollment = config.enroll ? await prepareEnrollment(config) : null;
  let second;
  if (!enrollment) {
    const secondId = 'polyloquy-device-' + randomUUID();
    const clients = 'realms/' + realm + '/clients';
    await admin(clients, 'POST', installationClient(secondId, redirect));
    [second] = await admin(clients + '?clientId=' + secondId);
    check(second.clientId === secondId && second.id !== clientInternalId, 'Second registration missing');
  }
  const store = new Store(dbPath);
  let devices;
  try {
    bootstrapOwner(store, { issuer, subject: ownerId });
    devices = [enrollOperatorDevice(store, { clientId, idpClientId: clientInternalId, label: 'First Windows lab' })];
    if (second) devices.push(enrollOperatorDevice(store,
      { clientId: second.clientId, idpClientId: second.id, label: 'Second Windows lab' }));
  } finally { store.close(); }
  const app = await createApp({ dbPath, workspaceRoot: join(directory, 'tools'), startScheduler: 'after-listen',
    enrollmentFactory: enrollment?.factory,
    oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret } });
  let proxy, closed = false;
  try {
    const observations = { attempts: [], deliveries: [], responseCodes: [], mailCodes: [], authenticatedSessions: [],
      invitationCodes: [] };
    const routes = new Map([
      ['/api/threads/:id/runs', { sends: observations.attempts, codes: observations.responseCodes }],
      ['/api/rooms/:roomId/communications', { sends: observations.deliveries, codes: observations.mailCodes }],
    ]);
    const submission = req => req.method === 'POST' ? routes.get(req.routeOptions.url) : undefined;
    app.app.addHook('onResponse', async (req, reply) => {
      submission(req)?.codes.push(reply.statusCode);
      if (req.routeOptions.url?.startsWith('/api/enrollments')) observations.invitationCodes.push(reply.statusCode);
      if (req.url === '/api/session' && req.headers.authorization) {
        observations.authenticatedSessions.push(reply.statusCode);
      }
    });
    app.registry.save({ ...app.registry.get('mock-alpha'), latencyMs: 4000 });
    // Fault each command's first receipt only after its handler has committed.
    app.app.addHook('onSend', async (req, reply, payload) => {
      const operation = submission(req);
      if (operation) {
        operation.sends.push({ body: req.body, status: reply.statusCode, id: JSON.parse(payload).id });
        if (operation.sends.length === 1 && reply.statusCode === 201) {
          reply.code(503);
          return '{"error":"Receipt unavailable"}';
        }
      }
      return payload;
    });
    const backend = new URL(await app.app.listen({ port: 0, host: '127.0.0.1' }));
    app.startRuntime();
    proxy = await startTestProxy({ root: directory, env, nginx, backend, ca: cert });
    const restart = config.restart ? async () => {
      await app.app.close();
      closed = true;
      return reopenAgency(config, fixture, proxy, backend, observations);
    } : null;
    return await exercise(config, fixture, devices, app, proxy, observations, enrollment, restart);
  } finally {
    try { await proxy?.close(); } finally { if (!closed) await app.app.close(); }
  }
}
