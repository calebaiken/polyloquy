// Opt-in real-IdP protocol lab. Never runs as part of the mock/component suite.
// Uses HTTP forms as a reference driver; this does NOT prove system-browser/native acceptance.
import { randomBytes, randomUUID, createHash, createHmac } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { jwtVerify, createRemoteJWKSet } from 'jose';
import { realmProfile, ownerScope, installationClient, introspectionClient, apiClientId, keycloakVersion } from './keycloak-profile.mjs';

const check = (condition, message) => { if (!condition) { const error = Error(message); error.safeMessage = message; throw error; } };
const nativeTls = process.argv[2] === '--postgres-https-native';
const recovery = process.argv[2] === '--postgres-https-recovery';
const tls = nativeTls || recovery || process.argv[2] === '--postgres-https-retirement';
check((tls || ['--loopback-lab', '--postgres-lab', '--postgres-retirement-lab'].includes(process.argv[2])) && process.argv.length === 4, 'Explicit lab mode and bootstrap credential file required');
const retirementMode = ['--postgres-retirement-lab', '--postgres-https-retirement'].includes(process.argv[2]);
const postgresMode = process.argv[2] === '--postgres-lab' || retirementMode || nativeTls || recovery;
const base = tls ? 'https://127.0.0.1:18181' : 'http://127.0.0.1:18181';
const root = dirname(resolve(process.argv[3]));
if (tls) {
  const record = JSON.parse(readFileSync(join(root, 'process.json'), 'utf8'));
  check(process.platform === 'win32' && (!nativeTls || !process.stdin.isTTY && !process.stdout.isTTY) &&
    record.transport === 'https' && record.bind === '127.0.0.1' && record.port === 18181 &&
    record.postgresStarted && (recovery ? record.finishedAt && record.postgresStopped : !record.finishedAt) && !process.env.NODE_TLS_REJECT_UNAUTHORIZED &&
    resolve(process.env.NODE_EXTRA_CA_CERTS ?? '') === join(root, 'issuer.crt'), 'Use the opt-in Windows TLS test');
}
const credentials = JSON.parse(readFileSync(resolve(process.argv[3]), 'utf8'));
check(typeof credentials.username === 'string' && typeof credentials.password === 'string', 'Invalid local bootstrap credential file');
check(postgresMode ? credentials.database?.mode === 'postgresql' : !credentials.database, 'Lab mode does not match bootstrap database binding');
const postgres = postgresMode ? (await import('./postgres-lab.mjs')).postgresLab(resolve(process.argv[3])) : undefined;
const realm = `polyloquy-e1-${randomUUID()}`;
const issuer = `${base}/realms/${realm}`;
const redirect = 'http://127.0.0.1:18282/callback';
const logoutRedirect = 'http://127.0.0.1:18282/logout-callback';
const clientId = `polyloquy-device-${randomUUID()}`;
const receiptRoot = resolve('docs/local', `keycloak-lab-${new Date().toISOString().replaceAll(/[:.]/g, '-')}`);
mkdirSync(receiptRoot, { recursive: false });
const report = { startedAt: new Date().toISOString(), realm, version: keycloakVersion,
  evidenceClass: 'actual Keycloak with HTTP form driver and real Polyloquy API; not native or production',
  transport: tls ? 'loopback HTTPS issuer, process-only test trust, local PostgreSQL' : 'loopback HTTP', database: postgresMode ? 'actual isolated PostgreSQL18.6, verified by SQL realm/pool readback; not production' : 'isolated H2 dev-file; PostgreSQL acceptance OPEN',
  sourceFiles: Object.fromEntries(['scripts/keycloak-profile.mjs', 'scripts/verify-keycloak.mjs', 'server/security.ts', 'server/app.ts', ...(postgresMode ? ['scripts/postgres-lab.mjs', 'scripts/start-keycloak-postgres-lab.ps1'] : []),...(retirementMode?['scripts/support/retirement-lab.mjs','scripts/keycloak-retirement-profile.mjs','scripts/verify-device-retirement.mjs','server/device-cleanup.ts','server/keycloak-device-admin.ts','server/storage.ts']:[])].map(file => [file, createHash('sha256').update(readFileSync(file)).digest('hex')])),
  checks: [], cleanup: 'not attempted', remaining: [...(postgresMode ? ['production PostgreSQL operations, TLS and backup/restore'] : ['PostgreSQL']), 'trusted HTTPS', 'system browser and native client', 'OS credential/cache storage', 'iPhone', 'isolated Linux operations'] };
if (nativeTls) {
  report.evidenceClass = 'Windows Flutter native session with automated Keycloak forms and real API, isolated credentials';
  report.transport = 'loopback HTTPS for issuer and nginx, process-only test trust, HTTP callback and local PostgreSQL';
  report.remaining = ['installed system browser', 'deployment trust', 'production database', 'iPhone', 'isolated Linux'];
  for (const file of ['scripts/stage-windows-identity.py', 'scripts/export-native-setup.mjs', 'packaging/linux/loopback-https.conf',
    'scripts/support/native-identity.mjs', 'scripts/support/loopback-proxy.mjs',
    'scripts/support/retirement-lab.mjs', 'scripts/keycloak-retirement-profile.mjs',
    'dist/server/device-cleanup.js', 'dist/server/keycloak-device-admin.js',
    'clients/polyloquy/integration_lab/live_identity_test.dart', 'dist/server/app.js', 'dist/server/security.js',
    'clients/polyloquy/lib/oidc_transport.dart', 'clients/polyloquy/lib/offline_discussions.dart', 'clients/polyloquy/lib/agency_api.dart',
    'clients/polyloquy/lib/native_oidc.dart', 'clients/polyloquy/lib/native_session.dart', 'clients/polyloquy/lib/credential_store.dart']) {
    report.sourceFiles[file] = createHash('sha256').update(readFileSync(file)).digest('hex');
  }
}
if (recovery) {
  report.evidenceClass = 'Windows two-database restore, isolated PostgreSQL cluster, real Keycloak and compiled agency, automated forms';
  report.remaining = ['Linux service restart and restore', 'installed clients', 'production key custody and configuration', 'trusted deployment'];
  for (const file of ['scripts/support/identity-cluster.mjs', 'scripts/support/identity-restore.mjs',
    'dist/server/agency-backup.js', 'dist/server/identity-backup.js', 'dist/server/workspace-backup.js',
    'dist/server/app.js', 'dist/server/security.js']) {
    report.sourceFiles[file] = createHash('sha256').update(readFileSync(file)).digest('hex');
  }
}
function save() { writeFileSync(join(receiptRoot, 'report.json'), JSON.stringify(report, null, 2)); }
save();
async function caseOf(name, method) {
  const started = Date.now();
  try { const details = await method(); report.checks.push({ name, status: 'PASS', durationMs: Date.now() - started, ...(details ? { details } : {}) }); console.log(`PASS ${name}`); }
  catch (error) { report.checks.push({ name, status: 'FAIL', durationMs: Date.now() - started, reason: error.safeMessage ?? 'Assertion or protocol operation failed; no credential-bearing response recorded' }); save(); throw Error(`Lab failed: ${name}`); }
  save();
}
async function request(url, options = {}) {
  const parsed = new URL(url);
  check(parsed.origin === base, 'Lab refuses non-local identity endpoint');
  const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const reader = response.body?.getReader(); const parts = []; let bytes = 0;
  if (reader) { try { for (;;) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; check(bytes <= 524288, 'Lab response byte limit'); parts.push(part.value); } } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); } }
  const text = Buffer.concat(parts).toString('utf8');
  return { status: response.status, headers: response.headers, text,
    json() { return JSON.parse(text); } };
}
const formPost = body => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
let adminToken, adminUntil = 0;
async function renewAdmin() {
  // Temporary local test operator only; the native owner client cannot use this grant.
  const response = await request(`${base}/realms/master/protocol/openid-connect/token`, formPost({ grant_type: 'password', client_id: 'admin-cli', username: credentials.username, password: credentials.password }));
  check(response.status === 200, 'Temporary local administrator login failed');
  const value = response.json(); check(typeof value.access_token === 'string' && value.expires_in > 5, 'Temporary admin session missing');
  adminToken = value.access_token; adminUntil = Date.now() + value.expires_in * 1000;
}
async function admin(path, method = 'GET', body) {
  if (Date.now() >= adminUntil - 5000) await renewAdmin();
  const response = await request(`${base}/admin/${path}`, { method, headers: {
    authorization: `Bearer ${adminToken}`, ...(body ? { 'content-type': 'application/json' } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
  check(response.status >= 200 && response.status < 300, `Local admin operation failed (${response.status})`);
  return response.text ? response.json() : undefined;
}
const unescape = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>');
function tracePage(stage, page) {
  const allowed = new Set(['username','password','otp','totp','totpSecret','userLabel','email','firstName','lastName','credentialId']);
  (report.formTrace ??= []).push({ stage, status: page.status ?? 'callback', callbackCode: !!page.callback?.searchParams.has('code'), callbackError: page.callback?.searchParams.has('error') ?? false,
    fieldNames: [...new Set([...String(page.text ?? '').matchAll(/<input\b([^>]*)>/g)].map(m => attributes(m[1]).name).filter(n => allowed.has(n)))] });
}
function attributes(source) {
  return Object.fromEntries([...source.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(match => [match[1], unescape(match[2] ?? match[3])]));
}
function form(html, predicate) {
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
    const attrs = attributes(match[1]); const inputs = [...match[2].matchAll(/<input\b([^>]*)>/g)].map(m => attributes(m[1]));
    if (!predicate(attrs, inputs)) continue;
    const action = new URL(attrs.action, issuer);
    check(action.origin === base && action.pathname.startsWith(`/realms/${realm}/login-actions/`), 'Untrusted form action');
    return { action: action.href, body: Object.fromEntries(inputs.filter(i => i.name && i.type === 'hidden').map(i => [i.name, i.value ?? ''])), inputs };
  }
  check(false, 'Expected identity form unavailable');
}
class FormSession {
  cookies = new Map();
  async request(url, options = {}) {
    check(new URL(url).origin === base, 'Form driver refuses foreign origin');
    const response = await request(url, { ...options, headers: { ...options.headers,
      ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
    } });
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(';', 1)[0]; const split = pair.indexOf('='); const name = pair.slice(0, split); const value = pair.slice(split + 1);
      if (/max-age=0(?:;|$)/i.test(raw)) this.cookies.delete(name); else this.cookies.set(name, value);
    }
    return response;
  }
  async follow(response) {
    for (let hops = 0; hops < 12 && [302, 303].includes(response.status); hops++) {
      const target = new URL(response.headers.get('location'), base);
      if (target.origin === new URL(redirect).origin) {
        check(target.pathname === '/callback' && !target.hash, 'Unexpected callback'); return { callback: target };
      }
      check(target.origin === base, 'Unexpected external redirect'); response = await this.request(target.href);
    }
    return response;
  }
  async submit(page, predicate, values) {
    const parsed = form(page.text, predicate); return this.follow(await this.request(parsed.action, formPost({ ...parsed.body, ...values })));
  }
}
function totp(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  // Keycloak's hidden enrollment field is the raw secret, unlike the displayed base32 QR seed.
  const digest = createHmac('sha1', Buffer.from(secret, 'utf8')).update(counter).digest(); const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}
check(totp('12345678901234567890', 1) === '287082', 'RFC6238 reference-vector mismatch');
let otpSecret, lastOtpStep = -1;
async function nextOtp() {
  let step = Math.floor(Date.now() / 30000);
  if (step <= lastOtpStep) { const wait = (lastOtpStep + 1) * 30000 - Date.now() + 250; console.log('Waiting for next one-use MFA code'); await new Promise(r => setTimeout(r, wait)); step = Math.floor(Date.now() / 30000); }
  lastOtpStep = step; return totp(otpSecret, step);
}
const ownerPassword = randomBytes(32).toString('base64url');
async function authorization(extra = {}, invalidOtp = false, native) {
  const verifier = randomBytes(48).toString('base64url'); const state = randomBytes(32).toString('base64url'); const nonce = randomBytes(32).toString('base64url');
  const params = { client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid polyloquy:owner',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state, nonce, prompt: 'login', max_age: '0', ...extra };
  const target = native ?? new URL(issuer + '/protocol/openid-connect/auth?' + new URLSearchParams(params));
  const browser = new FormSession();
  let page = await browser.follow(await browser.request(target.href));
  tracePage('authorization', page);
  check(!page.callback, 'Authorization completed without human factors');
  page = await browser.submit(page, (_attrs, inputs) => inputs.some(i => i.name === 'password'), { username: 'owner', password: ownerPassword });
  tracePage('after-password', page);
  check(!page.callback, 'Password alone completed authorization');
  const hasSeed = /name=["']totpSecret["']/.test(page.text);
  if (hasSeed) {
    const parsed = form(page.text, (_attrs, inputs) => inputs.some(i => i.name === 'totpSecret'));
    check(!otpSecret, 'Unexpected MFA reset during login'); otpSecret = parsed.body.totpSecret;
    check(typeof otpSecret === 'string' && otpSecret.length > 10, 'MFA enrollment seed missing');
    page = await browser.follow(await browser.request(parsed.action, formPost({ ...parsed.body, totp: await nextOtp(), userLabel: 'Disposable protocol lab' })));
  } else {
    check(otpSecret, 'Owner OTP was not enrolled');
    if (invalidOtp) {
      const step = Math.floor(Date.now() / 30000);
      const valid = new Set([step - 1, step, step + 1].map(n => totp(otpSecret, n)));
      const bad = ['000000','111111','222222','333333'].find(code => !valid.has(code));
      page = await browser.submit(page, (_attrs, inputs) => inputs.some(i => i.name === 'otp'), { otp: bad });
      check(!page.callback && /name=["']otp["']/.test(page.text), 'Invalid OTP bypassed second factor');
    }
    page = await browser.submit(page, (_attrs, inputs) => inputs.some(i => i.name === 'otp'), { otp: await nextOtp() });
  }
  tracePage('after-otp', page);
  check(page.callback?.searchParams.get('code') && !page.callback.searchParams.has('error'), 'MFA authorization did not return a code');
  check(page.callback.searchParams.get('state') === target.searchParams.get('state') && page.callback.searchParams.get('iss') === issuer, 'Issuer/state callback mismatch');
  if (native) return page.callback;
  return { code: page.callback.searchParams.get('code'), verifier, nonce };
}
async function token(body) { return request(`${issuer}/protocol/openid-connect/token`, formPost({ client_id: clientId, ...body })); }
async function exchange(auth, extra = {}) { return token({ grant_type: 'authorization_code', code: auth.code, redirect_uri: redirect, code_verifier: auth.verifier, ...extra }); }
async function refreshed(refreshToken) { return token({ grant_type: 'refresh_token', refresh_token: refreshToken }); }
let createdRealm = false, app, ownerId, clientInternalId, apiSecret, session, cluster;
async function removeRealm() {
  check(/^polyloquy-e1-[a-f0-9-]{36}$/.test(realm), 'Refuse nonfixture realm cleanup');
  await admin(`realms/${realm}`, 'DELETE');
  const after = await request(`${base}/admin/realms/${realm}`, { headers: { authorization: `Bearer ${adminToken}` } });
  check(after.status === 404, 'Fixture deletion not confirmed');
}
try {
  if (recovery) {
    await caseOf('fresh isolated PostgreSQL cluster and owned HTTPS issuer', async () => {
      const { recoveryCluster } = await import('./support/identity-cluster.mjs');
      cluster = recoveryCluster(root, credentials, report, check);
      await cluster.start();
    });
  }
  await caseOf('pinned real server and dedicated hardened realm', async () => {
    await renewAdmin();
    const info = await admin('serverinfo'); check(info.systemInfo.version === keycloakVersion, 'Unexpected identity-server version');
    const profile = realmProfile(realm);
    // The legacy reference driver alone uses an HTTP exception.
    await admin('realms', 'POST', tls ? profile : { ...profile, sslRequired: 'none' }); createdRealm = true;
    await admin(`realms/${realm}/client-scopes`, 'POST', ownerScope());
    await admin(`realms/${realm}/clients`, 'POST', introspectionClient());
    const api = (await admin(`realms/${realm}/clients?clientId=${apiClientId}`))[0];
    apiSecret = (await admin(`realms/${realm}/clients/${api.id}/client-secret`)).value;
    check(typeof apiSecret === 'string' && apiSecret.length >= 24, 'Server introspection credential missing');
    await admin(`realms/${realm}/clients`, 'POST', installationClient(clientId, redirect));
    const client = (await admin(`realms/${realm}/clients?clientId=${clientId}`))[0]; clientInternalId = client.id;
    const actual = await admin(`realms/${realm}`);
    if (tls) check(actual.sslRequired === 'all', 'TLS policy did not persist');
    check(actual.registrationAllowed === false && actual.resetPasswordAllowed === false && actual.revokeRefreshToken === true && actual.refreshTokenMaxReuse === 0, 'Realm policy did not persist');
    check(actual.accessTokenLifespan === 300 && actual.ssoSessionIdleTimeout === 86400 && actual.ssoSessionMaxLifespan === 2592000, 'Realm lifetime mismatch');
    check(client.attributes['minimum.acr.value'] === '2' && client.attributes['pkce.code.challenge.method'] === 'S256' && client.directAccessGrantsEnabled === false && client.implicitFlowEnabled === false && client.serviceAccountsEnabled === false && client.optionalClientScopes.length === 0, 'Native client policy mismatch');
    await admin(`realms/${realm}/users`, 'POST', { username: 'owner', enabled: true, firstName: 'Disposable', lastName: 'Owner', email: 'disposable-owner@invalid.example', emailVerified: true, credentials: [{ type: 'password', value: ownerPassword, temporary: false }] });
    ownerId = (await admin(`realms/${realm}/users?username=owner&exact=true`))[0].id;
    return { observedVersion: info.systemInfo.version, registration: false, accessSeconds: 300, idleSeconds: 86400, absoluteSeconds: 2592000, refreshReuse: 0, nativeClient: 'public, exact callback, S256, minimum ACR2, no alternate grants' };
  });
  if (postgres) {
    await caseOf('actual PostgreSQL realm persistence, constrained role and bounded JDBC pool', () => postgres.inspect(realm, 1));
    if (!nativeTls) await caseOf('actual PostgreSQL rejects wrong password and cluster role creation', () => postgres.refusedAuthority());
  }
  if (recovery) {
    const { verifyIdentityRestore } = await import('./support/identity-restore.mjs');
    await verifyIdentityRestore({ cluster, issuer, realm, ownerId, clientId, clientInternalId, apiSecret, apiClientId,
      redirect, check, caseOf, admin, renewAdmin, authorization, exchange, refreshed, request, formPost });
  } else if (nativeTls) {
    await caseOf('Windows PKCE, MFA, credential rotation, draft, local revocation and provider retirement over TLS', async () => {
      const { verifyNative } = await import('./support/native-identity.mjs');
      return verifyNative({ root, admin, realm, issuer, ownerId, clientId, clientInternalId, apiSecret, apiClientId, redirect, postgres, check,
        authorize: url => authorization({}, false, url) });
    });
  } else await referenceChecks();
  report.result = 'PASS';
} catch (error) { report.result = 'FAIL'; console.error(/^Lab failed:/.test(error.message) ? error.message : 'Local identity lab failed; see redacted report'); process.exitCode = 1; }
finally {
  if (app) { try { await app.app.close(); report.runtimeCleanup = 'PASS'; } catch { report.runtimeCleanup = 'FAIL'; report.result = 'FAIL'; process.exitCode = 1; } }
  if (createdRealm) {
    try {
      if (cluster && cluster.current === cluster.target) {
        await renewAdmin();
        await removeRealm();
        const rows = cluster.sql(cluster.target, "SELECT count(*) FROM public.realm WHERE name='" + realm + "';");
        check(rows === '0', 'Restored realm cleanup not confirmed');
        report.restoredRealmRowsAfterCleanup = 0;
        await cluster.stopIdentity();
      }
      if (cluster && !cluster.running) {
        await cluster.startIdentity(cluster.source);
        await renewAdmin();
      }
      await removeRealm();
      if (postgres) report.postgresCleanup = await postgres.inspect(realm, 0);
      report.cleanup = 'PASS: created disposable realm deleted; absence confirmed' + (postgres ? ' through HTTP and PostgreSQL SQL readback' : '');
    } catch (error) { report.cleanup = 'FAIL: temporary fixture realm retained or absence unconfirmed; trusted operator cleanup required'; report.cleanupFailure = error.safeMessage ?? 'Identity transport/response unavailable; no credential-bearing details recorded'; report.result = 'FAIL'; process.exitCode = 1; }
  }
  if (cluster) {
    try { await cluster.close(); report.clusterCleanup = 'PASS'; }
    catch { report.clusterCleanup = 'FAIL'; report.result = 'FAIL'; process.exitCode = 1; }
  }
  report.finishedAt = new Date().toISOString(); save(); console.log(JSON.stringify({ result: report.result, checks: report.checks.map(({ name, status }) => ({ name, status })), cleanup: report.cleanup, report: join(receiptRoot, 'report.json') }));
}

async function referenceChecks() {
  let first;
  await caseOf('actual password plus TOTP enrollment, PKCE code, signed nonce and MFA claims', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Code exchange failed'); first = response.json();
    const keys = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    const access = await jwtVerify(first.access_token, keys, { issuer, audience: apiClientId, algorithms: ['RS256'] });
    const id = await jwtVerify(first.id_token, keys, { issuer, audience: clientId, algorithms: ['RS256'] });
    check(id.payload.nonce === auth.nonce && id.payload.acr === '2' && access.payload.acr === '2' && access.payload.sub === ownerId && access.payload.azp === clientId && access.payload.exp - access.payload.iat === 300 && Number.isInteger(access.payload.auth_time) && access.payload.scope.split(' ').includes('polyloquy:owner'), 'Signed identity claims differ from enforced policy');
    check(access.protectedHeader.typ === 'JWT' && access.payload.typ === 'Bearer', 'Access-token format incompatible with boundary');
    return { passwordAlone: 'no code', otpEnrollment: 'completed through real Keycloak form', accessSignature: 'RS256 verified with actual JWKS', idNonce: 'matched', achievedAcr: '2' };
  });
  await caseOf('actual token is admitted by the Polyloquy boundary', async () => {
    const { Store } = await import('../server/storage.ts');
    const { bootstrapOwner, enrollOperatorDevice } = await import('../server/security.ts');
    const { createApp } = await import('../server/app.ts');
    const dbPath = join(receiptRoot, 'agency.sqlite'); const store = new Store(dbPath);
    const identity = bootstrapOwner(store, { issuer, subject: ownerId }); enrollOperatorDevice(store, { clientId, label: 'Disposable Windows protocol reference' }); store.close();
    app = await createApp({ dbPath, workspaceRoot: join(receiptRoot, 'tools'), oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret, testLoopback: !tls } });
    session = { authorization: `Bearer ${first.access_token}`, 'x-polyloquy-agency': identity.id, 'x-polyloquy-epoch': identity.epoch, 'x-polyloquy-workspace': identity.workspaceId };
    check((await app.app.inject({ url: '/api/session', headers: session })).statusCode === 200, 'Real token not admitted');
    check((await app.app.inject({ method: 'POST', url: '/api/rooms', headers: session, payload: { name: 'Real IdP authorized room' } })).statusCode === 201, 'Real owner command denied');
    check((await app.app.inject({ url: '/api/state', headers: { ...session, authorization: `Bearer ${first.id_token}` } })).statusCode === 401, 'Real ID token accepted as API authority');
    return { actualJwksAndIntrospection: true, authorizedCommand: 201, idTokenAsAuthority: 401 };
  });
  await caseOf('rotation replaces refresh token; replay invalidates the client session', async () => {
    const response = await refreshed(first.refresh_token); check(response.status === 200, 'Refresh failed'); const second = response.json();
    check(second.refresh_token !== first.refresh_token, 'Refresh token did not rotate');
    const replay = await refreshed(first.refresh_token); check(replay.status === 400 && replay.json().error === 'invalid_grant', 'Consumed refresh token replay accepted');
    check((await refreshed(second.refresh_token)).status === 400, 'Replay did not invalidate rotated session');
    check((await app.app.inject({ url: '/api/state', headers: session })).statusCode === 401, 'API still accepts server-revoked family');
    return { rotation: true, oldRefresh: 400, replacementAfterReplay: 400, apiAfterReplay: 401 };
  });
  await caseOf('authorization-code replay rejects the code and invalidates its real API session', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Code-replay setup exchange failed'); const initial = response.json();
    const headers = { ...session, authorization: `Bearer ${initial.access_token}` };
    check((await app.app.inject({ url: '/api/state', headers })).statusCode === 200, 'Code-replay setup token not admitted');
    check((await exchange(auth)).status === 400, 'Authorization code replay accepted');
    check((await app.app.inject({ url: '/api/state', headers })).statusCode === 401, 'Code replay left API session active');
    return { beforeReplay: 200, codeReplay: 400, apiAfterReplay: 401 };
  });
  await caseOf('S256 mandatory, altered redirect and forbidden grants fail closed', async () => {
    const params = { client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid', state: 'nonsecret-negative-case' };
    for (const patch of [{}, { code_challenge: 'a'.repeat(64), code_challenge_method: 'plain' }, { code_challenge: 'a'.repeat(64), code_challenge_method: 'S256', redirect_uri: 'http://127.0.0.1:18282/foreign' }]) {
      const response = await request(`${issuer}/protocol/openid-connect/auth?${new URLSearchParams({ ...params, ...patch })}`);
      const location = response.headers.get('location'); check(response.status === 400 || (location && new URL(location).searchParams.has('error')), 'Invalid authorization request accepted');
    }
    for (const body of [{ grant_type: 'password', username: 'owner', password: ownerPassword }, { grant_type: 'client_credentials' }, { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: first.access_token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token' }]) {
      const response = await token(body); check(response.status >= 400 && response.status < 500, 'Disabled grant accepted');
    }
    const dynamic = await request(`${issuer}/clients-registrations/openid-connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Forbidden anonymous enrollment', redirect_uris: [redirect] }) });
    check([401, 403].includes(dynamic.status), 'Anonymous dynamic registration accepted');
    return { missingPkce: 'rejected', plainPkce: 'rejected', alteredRedirect: 'rejected', passwordGrant: 'rejected', serviceAccount: 'rejected', tokenExchange: 'rejected', anonymousRegistration: dynamic.status };
  });
  await caseOf('minimum MFA survives requested ACR downgrade; invalid OTP and wrong verifier fail', async () => {
    const auth = await authorization({ acr_values: '1' }, true);
    const response = await exchange(auth, { code_verifier: randomBytes(48).toString('base64url') });
    check(response.status === 400 && response.json().error === 'invalid_grant', 'Incorrect PKCE verifier accepted');
    return { requestedAcr: '1', passwordAlone: 'no code', invalidOtp: 'no code', wrongVerifier: 400 };
  });
  await caseOf('concurrent refresh admits at most one exchange and fails the raced family closed', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Concurrent-refresh setup login failed'); const initial = response.json();
    const raced = await Promise.all([refreshed(initial.refresh_token), refreshed(initial.refresh_token)]);
    check(raced.filter(r => r.status === 200).length === 1 && raced.filter(r => r.status === 400).length === 1, 'Concurrent refresh did not enforce one use');
    const winner = raced.find(r => r.status === 200).json(); check((await refreshed(winner.refresh_token)).status === 400, 'Raced family remained refreshable');
    return { statuses: raced.map(r => r.status).sort(), winnerRefreshAfterReplay: 400 };
  });
  await caseOf('discarded refresh response makes the old token unusable', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Logout setup login failed'); const initial = response.json();
    const lost = await refreshed(initial.refresh_token); check(lost.status === 200, 'Lost-response setup refresh failed');
    // Reference driver deliberately discards the replacement to model an uncertain response.
    check((await refreshed(initial.refresh_token)).status === 400, 'Lost-response replay accepted');
    return { oldRefreshAfterDiscardedResponse: 400, nativeRecoveryPolicy: 'NOT YET IMPLEMENTED; this proves IdP behavior only' };
  });
  await caseOf('standard RP-initiated POST logout denies API access and closes a live stream within five seconds', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Stream/logout setup exchange failed'); const initial = response.json();
    const headers = { ...session, authorization: `Bearer ${initial.access_token}` };
    const room = app.store.list('rooms')[0]; check(room, 'Authorized room missing');
    const address = await app.app.listen({ host: '127.0.0.1', port: 0 }); const abort = new AbortController();
    const stream = await fetch(`${address}/api/events?roomId=${room.id}&after=${app.store.cursor()}`, { headers, signal: abort.signal });
    check(stream.status === 200, 'Actual token stream rejected'); const reader = stream.body.getReader(); await reader.read();
    const started = performance.now();
    try {
      const invalidRedirect = await request(`${issuer}/protocol/openid-connect/logout`, formPost({ client_id: clientId, id_token_hint: initial.id_token, post_logout_redirect_uri: 'https://foreign.invalid/logout' }));
      check(invalidRedirect.status === 400, 'Foreign post-logout redirect accepted');
      const state = randomBytes(32).toString('base64url');
      const logout = await request(`${issuer}/protocol/openid-connect/logout`, formPost({ client_id: clientId, id_token_hint: initial.id_token, post_logout_redirect_uri: logoutRedirect, state }));
      check(logout.status === 302, 'Standard IdP logout failed');
      const callback = new URL(logout.headers.get('location'));
      check(callback.origin + callback.pathname === logoutRedirect && callback.searchParams.get('state') === state && !callback.searchParams.has('code'), 'Logout callback/state mismatch');
      check((await app.app.inject({ url: '/api/state', headers })).statusCode === 401, 'IdP logout left API authority active');
      let timer; const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Stream logout deadline')), 5500); });
      let ended = false;
      try { await Promise.race([(async () => { try { for (;;) { const part = await reader.read(); if (part.done) { ended = true; break; } } } catch { ended = true; } })(), deadline]); }
      finally { clearTimeout(timer); }
      const elapsed = performance.now() - started; check(ended && elapsed <= 5000, 'Actual logout stream exceeded five-second boundary');
      return { logoutProtocol: 'OIDC RP-initiated POST with id_token_hint in body', idpLogout: 302, postLogoutState: 'matched', foreignLogoutRedirect: 400, apiAfterLogout: 401, streamClosedMs: Math.ceil(elapsed), thresholdMs: 5000 };
    } finally { abort.abort(); reader.releaseLock(); }
  });
  if(retirementMode){
    const {verifyDeviceRetirement}=await import('./verify-device-retirement.mjs');
    app=await verifyDeviceRetirement({app,setApp:next=>{app=next;},issuer,realm,ownerId,clientId,clientInternalId,apiSecret,session,receiptRoot,redirect,admin,request,authorization,exchange,token,caseOf,check,postgres});
  }
  await caseOf('actual client disable rejects still-signed access tokens through live introspection', async () => {
    const auth = await authorization(); const response = await exchange(auth); check(response.status === 200, 'Disable setup login failed'); const initial = response.json();
    const headers = { ...session, authorization: `Bearer ${initial.access_token}` };
    check((await app.app.inject({ url: '/api/state', headers })).statusCode === 200, 'Fresh real login not admitted');
    await admin(`realms/${realm}/clients/${clientInternalId}`, 'PUT', { ...installationClient(clientId, redirect), enabled: false });
    check((await app.app.inject({ url: '/api/state', headers })).statusCode === 401, 'Disabled client token remains usable');
    return { beforeDisable: 200, afterDisable: 401, signedAccessTokenNotExpired: true };
  });
}
