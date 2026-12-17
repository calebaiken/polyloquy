// Opt-in Windows lab. Only the system browser is substituted in the native flow.
// The verifier never receives the PKCE verifier, refresh token or API bearer.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../dist/server/app.js';
import { Store } from '../../dist/server/storage.js';
import { agencyIdentity, bootstrapOwner, enrollOperatorDevice } from '../../dist/server/security.js';
import { DeviceCleanupWorker, cleanupJob } from '../../dist/server/device-cleanup.js';
import { KeycloakDeviceAdmin } from '../../dist/server/keycloak-device-admin.js';
import { provisionLabRetirement } from './retirement-lab.mjs';
import { openSslExecutable } from '../../dist/server/agency-backup.js';
import { exportNativeSetup } from '../export-native-setup.mjs';
import { startTestProxy, until } from './loopback-proxy.mjs';

export function nativeRequest(raw, { issuer, clientId, redirect }, check) {
  check(typeof raw === 'string' && raw.length <= 8192, 'Invalid native request size');
  const url = new URL(raw);
  check(url.origin + url.pathname === issuer + '/protocol/openid-connect/auth' &&
    !url.username && !url.password && !url.hash, 'Unexpected native endpoint');
  const p = url.searchParams;
  const exact = { response_type: 'code', redirect_uri: redirect, client_id: clientId,
    code_challenge_method: 'S256', scope: 'openid polyloquy:owner', prompt: 'login', acr_values: '2', max_age: '300' };
  const allowed = new Set([...Object.keys(exact), 'state', 'nonce', 'code_challenge', 'response_mode']);
  check([...p.keys()].every(k => allowed.has(k) && p.getAll(k).length === 1) &&
    (!p.has('response_mode') || p.get('response_mode') === 'query'), 'Unexpected native request fields');
  for (const [key, value] of Object.entries(exact)) check(p.get(key) === value, 'Incorrect native ' + key);
  check(['state', 'nonce'].every(k => p.get(k)?.length >= 16) && p.get('state') !== p.get('nonce') &&
    /^[\w-]{43}$/.test(p.get('code_challenge') ?? ''), 'Invalid native PKCE or state');
  return url;
}

async function receive(reader, check) {
  let timer;
  try {
    const line = await Promise.race([reader.next(), new Promise(resolve => {
      timer = setTimeout(() => resolve({ done: true }), 60000);
    })]);
    check(!line.done && line.value.length < 16384, 'No bounded client reply');
    return JSON.parse(line.value);
  } finally { clearTimeout(timer); }
}

function inspect(dbPath, device, expected, check) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('BEGIN');
    const row = db.prepare('SELECT data FROM security_devices WHERE id = ?').get(device.id);
    const { state, idpCleanup } = JSON.parse(row.data);
    check(state === 'revoked' && idpCleanup === expected, 'Missing durable device retirement');
    const counts = db.prepare('SELECT (SELECT count(*) FROM rooms) rooms, (SELECT count(*) FROM threads) threads, ' +
      '(SELECT count(*) FROM messages) messages, (SELECT count(*) FROM runs) runs, (SELECT count(*) FROM usage) usage').get();
    check(counts.rooms === 1 && counts.threads === 1 && !counts.messages && !counts.runs && !counts.usage,
      'Draft reopened with unexpected server writes');
    return { state, idpCleanup, ...counts };
  } finally { db.close(); }
}

async function finishRetirement(config, dbPath, device) {
  const { admin, realm, issuer, clientInternalId, clientId, postgres, check } = config;
  const managementId = 'polyloquy-retirement-' + randomUUID();
  const { managementSecret } = await provisionLabRetirement({
    admin, realm, issuer, managementId, retiringInternalId: clientInternalId, check,
  });
  const adapter = new KeycloakDeviceAdmin({
    issuer, clientId: managementId, secret: managementSecret, allowPermanentRetirement: true,
  });
  const reopened = new Store(dbPath);
  const worker = new DeviceCleanupWorker(reopened, adapter, () => agencyIdentity(reopened));
  try {
    for (const phase of ['verify_binding', 'disable', 'retire', 'verify_absence']) {
      const job = cleanupJob(reopened, device.id);
      check(job?.phase === phase && job.clientId === clientId && job.idpClientId === clientInternalId &&
        job.issuer === issuer && job.state === 'pending', 'Disposable retirement binding or phase changed');
      check(await worker.runOne(), 'Retirement step did not run');
    }
    check(cleanupJob(reopened, device.id)?.state === 'complete', 'Retirement incomplete after provider readback');
  } finally {
    const stopped = await worker.stop();
    reopened.close();
    check(stopped.pendingOperations === 0, 'Unsettled retirement operation');
  }
  await until(async () => (await postgres.clientSessionCounts([clientInternalId]))[0].sessions === 0, 'provider session removal');
  check((await admin('realms/' + realm + '/clients?clientId=' + clientId)).length === 0, 'Disposable provider client still present');
  check((await postgres.inspect(realm, 1)).realmRows === 1, 'Provider realm disappeared too early');
  return inspect(dbPath, device, 'complete', check);
}

export async function nativeCallback(callback, redirect, check) {
  check(callback.origin + callback.pathname === redirect && !callback.username && !callback.password &&
    !callback.hash && !callback.searchParams.has('error') && callback.searchParams.get('code') &&
    callback.searchParams.getAll('code').length === 1, 'Unexpected authorization redirect');
  const result = await fetch(callback, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  await result.arrayBuffer();
  check(result.status === 200 && result.headers.get('cache-control') === 'no-store', 'Native callback refused');
}

export function nativeFixture(root, check) {
  const nginx = process.env.POLYLOQUY_TEST_NGINX;
  check(nginx && isAbsolute(nginx), 'Absolute nginx executable required');
  const nginxSha256 = createHash('sha256').update(readFileSync(nginx)).digest('hex');
  check(nginxSha256 === '74889462ac1791524003f914dcc1a21c6aa257f32879417d556723a100ed0d01', 'Unexpected Windows nginx build');
  const directory = mkdtempSync(join(root, 'api-'));
  const dbPath = join(directory, 'agency.sqlite');
  const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: directory, TMP: directory };
  execFileSync(openSslExecutable(), ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
    '-subj', '/CN=Disposable agency', '-addext', 'subjectAltName=IP:127.0.0.1', '-out', 'agency.crt', '-keyout', 'agency.key'],
  { windowsHide: true, env, cwd: directory, timeout: 15000, stdio: 'ignore' });
  const cert = readFileSync(join(directory, 'agency.crt'), 'utf8');
  return { directory, dbPath, env, nginx, nginxSha256, cert };
}

export async function verifyNative(config) {
  const { root, issuer, ownerId, clientId, clientInternalId, apiSecret, apiClientId, redirect, postgres, check, authorize } = config;
  const { directory, dbPath, env, nginx, nginxSha256, cert } = nativeFixture(root, check);
  const store = new Store(dbPath);
  let device;
  try {
    bootstrapOwner(store, { issuer, subject: ownerId });
    device = enrollOperatorDevice(store, { clientId, idpClientId: clientInternalId, label: 'Disposable Windows lab' });
  } finally { store.close(); }
  const app = await createApp({ dbPath, workspaceRoot: join(directory, 'tools'), startScheduler: 'after-listen',
    oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret } });
  let proxy, input, reply, pending;
  try {
    const backend = new URL(await app.app.listen({ port: 0, host: '127.0.0.1' }));
    app.startRuntime();
    proxy = await startTestProxy({ root: directory, env, nginx, backend, ca: cert });
    const setup = exportNativeSetup(dbPath, { origin: proxy.origin, deviceId: device.id, platform: 'windows', redirectUri: redirect });
    input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const reader = input[Symbol.asyncIterator]();
    console.log(JSON.stringify({ type: 'setup', setup, cert }));
    const request = await receive(reader, check);
    const callback = await authorize(nativeRequest(request.authorization, config, check));
    await nativeCallback(callback, redirect, check);
    reply = await receive(reader, check);
    check(reply.phase === 'complete' && Number.isInteger(reply.profileBytes) && reply.profileBytes > 0 &&
      reply.profileBytes <= 2560, 'Native client did not finish');
    await until(async () => (await postgres.clientSessionCounts([clientInternalId]))[0].sessions === 1, 'one provider session');
    check(reply.before === 200 && reply.after === 401 && reply.untrustedRefused === true, 'Missing TLS and logout observations');
    pending = inspect(dbPath, device, 'pending', check);
  } finally {
    input?.close();
    process.stdin.pause();
    try { await proxy?.close(); } finally { await app.app.close(); }
  }
  const retired = await finishRetirement(config, dbPath, device);
  return { nginxSha256, callback: 200, pkce: 'S256', passwordAlone: 'no code', otp: 'enrolled',
    untrustedRefused: reply.untrustedRefused, profileBytes: reply.profileBytes, rotated: true, draftReopened: true, vaultCleared: true,
    sameBearerBeforeAndAfterLogout: [reply.before, reply.after], providerSessionsBeforeAndAfterWorker: [1, 0],
    providerRealmPresentAfterWorker: true, sqliteBeforeClose: pending, sqliteAfterReopen: retired };
}
