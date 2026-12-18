// Opt-in real-IdP protocol lab. Never runs as part of the mock/component suite.
// Uses HTTP forms as a reference driver; this does NOT prove system-browser/native acceptance.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jwtVerify, createRemoteJWKSet } from 'jose';
import { identityForms } from './support/identity-forms.mjs';
import { installationClient, apiClientId, keycloakVersion } from './keycloak-profile.mjs';

const check = (condition, message) => { if (!condition) { const error = Error(message); error.safeMessage = message; throw error; } };
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const digest = file => createHash('sha256').update(readFileSync(join(sourceRoot, file))).digest('hex');
const revokePending = process.argv[2] === '--postgres-https-native-revoke-pending';
const restart = revokePending || process.argv[2] === '--postgres-https-native-restart';
const enroll = restart || process.argv[2] === '--postgres-https-native-enrollment';
const pair = enroll || process.argv[2] === '--postgres-https-native-pair';
const nativeTls = pair || process.argv[2] === '--postgres-https-native';
const restoreWork = process.argv[2] === '--postgres-https-recovery-work';
const recovery = restoreWork || process.argv[2] === '--postgres-https-recovery';
const abrupt = process.argv[2] === '--postgres-https-registration-crash';
const registrationFaults = abrupt || process.argv[2] === '--postgres-https-registration-faults';
const stack = process.argv[2] === '--postgres-https-stack';
const connected = ['--postgres-https-native-live', '--postgres-https-native-live-timer'].includes(process.argv[2]);
const freshCluster = pair || recovery || registrationFaults || stack || connected;
const tls = nativeTls || freshCluster || process.argv[2] === '--postgres-https-retirement';
check((tls || ['--loopback-lab', '--postgres-lab', '--postgres-retirement-lab'].includes(process.argv[2])) && process.argv.length === 4, 'Explicit lab mode and bootstrap credential file required');
const retirementMode = ['--postgres-retirement-lab', '--postgres-https-retirement'].includes(process.argv[2]);
const postgresMode = process.argv[2] === '--postgres-lab' || retirementMode || tls;
const base = tls ? 'https://127.0.0.1:18181' : 'http://127.0.0.1:18181';
const root = dirname(resolve(process.argv[3]));
if (tls) {
  const record = JSON.parse(readFileSync(join(root, 'process.json'), 'utf8'));
  check(process.platform === 'win32' && (!nativeTls || pair || !process.stdin.isTTY && !process.stdout.isTTY) &&
    record.transport === 'https' && record.bind === '127.0.0.1' && record.port === 18181 &&
    record.postgresStarted && (freshCluster ? record.finishedAt && record.postgresStopped : !record.finishedAt) && !process.env.NODE_TLS_REJECT_UNAUTHORIZED &&
    (freshCluster ? !process.env.NODE_EXTRA_CA_CERTS :
      resolve(process.env.NODE_EXTRA_CA_CERTS ?? '') === join(root, 'issuer.crt')), 'Use the opt-in Windows TLS test');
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
  sourceFiles: Object.fromEntries(['scripts/keycloak-profile.mjs', 'scripts/support/identity-forms.mjs', 'scripts/verify-keycloak.mjs', 'server/security.ts', 'server/app.ts', ...(postgresMode ? ['scripts/postgres-lab.mjs', 'scripts/start-keycloak-postgres-lab.ps1'] : []),...(retirementMode?['scripts/support/retirement-lab.mjs','scripts/keycloak-retirement-profile.mjs','scripts/verify-device-retirement.mjs','server/device-cleanup.ts','server/keycloak-device-admin.ts','server/storage.ts']:[])].map(file => [file, digest(file)])),
  checks: [], cleanup: 'not attempted', remaining: [...(postgresMode ? ['production PostgreSQL operations, TLS and backup/restore'] : ['PostgreSQL']), 'trusted HTTPS', 'system browser and native client', 'OS credential/cache storage', 'iPhone', 'isolated Linux operations'] };
if (stack) {
  report.evidenceClass = 'Windows HTTPS protocol clients, Keycloak forms, mock tasks and interrupted agency process';
  report.remaining = ['installed clients', 'system browser', 'production trust', 'Linux service recovery'];
  for (const file of ['scripts/support/identity-cluster.mjs', 'scripts/support/oidc-agency.mjs',
    'scripts/support/loopback-proxy.mjs', 'packaging/linux/loopback-https.conf',
    ...['guest-stack.mjs', 'stack-api.mjs', 'check-stack-api.mjs', 'check-stack-snapshot.py',
      'audit-stack.py', 'audit.py', 'check-stack-retries.mjs'].map(name => 'scripts/linux-rehearsal/' + name),
    ...['app', 'main', 'operator', 'security', 'storage', 'event-delivery', 'communications', 'orchestration',
      'providers/mock'].map(name => 'dist/server/' + name + '.js')]) report.sourceFiles[file] = digest(file);
}
if (registrationFaults) {
  report.evidenceClass = 'Disposable Keycloak registration faults, real HTTPS issuer, separate Fastify injection processes';
  report.remaining = ['production issuer', 'operator resolution of missing credentials', 'installed clients',
    abrupt ? 'power loss during local database writes' : 'ungraceful termination'];
  const modules = ['app', 'storage', 'security', 'enrollment', 'enrollment-http', 'enrollment-state',
    'enrollment-vault', 'enrollment-profile', 'enrollment-coordinator', 'enrollment-claim', 'keycloak-enrollment'];
  for (const file of ['scripts/support/registration-faults.mjs', 'scripts/support/registration-worker.mjs',
    'scripts/support/identity-cluster.mjs', 'scripts/support/enrollment-lab.mjs',
    ...modules.map(name => 'dist/server/' + name + '.js')]) report.sourceFiles[file] = digest(file);
}
if (nativeTls || connected) {
  report.evidenceClass = 'Windows Flutter native session with automated Keycloak forms and real API, isolated credentials';
  report.transport = 'loopback HTTPS for issuer and nginx, process-only test trust, HTTP callback and local PostgreSQL';
  report.remaining = ['installed system browser', 'deployment trust', 'production database', 'iPhone', 'isolated Linux'];
  if (connected) report.connectedReconnect = process.argv[2] === '--postgres-https-native-live' ? 'foreground' : 'timer';
  if (restart) report.restartRequired = true;
  if (revokePending) report.pendingRevocationRequired = true;
  const harness = connected ? [
    'scripts/support/identity-cluster.mjs', 'scripts/support/oidc-agency.mjs', 'scripts/support/connected-retirement.mjs',
    ...['check-flutter-queue.mjs', 'check-stack-api.mjs', 'check-live-revocation.mjs',
      'audit-live-revocation.py', 'check-queue.mjs'].map(name => 'scripts/linux-rehearsal/' + name),
    ...['windows_pair', 'windows_queue', 'windows_revocation'].map(name => 'clients/polyloquy/integration_lab/' + name + '.dart'),
    ...['agency_model', 'agency_inbox', 'agency_devices', 'agency_pairing', 'inbox_local_state',
      'session_authorization'].map(name => 'clients/polyloquy/lib/' + name + '.dart'),
    ...['main', 'operator', 'storage', 'event-delivery', 'communications', 'orchestration', 'providers/mock']
      .map(name => 'dist/server/' + name + '.js'),
  ] : pair ? ['scripts/support/native-pair.mjs', 'scripts/support/identity-cluster.mjs',
    'scripts/support/reopened-agency.mjs', 'scripts/support/windows-kernel.mjs',
    'clients/polyloquy/integration_lab/windows_pair.dart', 'clients/polyloquy/lib/agency_devices.dart',
    'clients/polyloquy/lib/owner_enrollment.dart',
    'clients/polyloquy/lib/agency_inbox.dart', 'clients/polyloquy/lib/inbox_local_state.dart',
    'dist/server/communications.js',
    'clients/polyloquy/lib/agency_model.dart', 'dist/server/orchestration.js', 'dist/server/storage.js'] :
    ['scripts/stage-windows-identity.py', 'clients/polyloquy/integration_lab/live_identity_test.dart'];
  if (enroll) {
    report.enrollmentTrace = [];
    harness.push('scripts/support/enrollment-lab.mjs', 'clients/polyloquy/lib/native_enrollment.dart',
      ...['enrollment', 'enrollment-state', 'enrollment-coordinator', 'enrollment-claim', 'enrollment-profile',
        'enrollment-http', 'enrollment-vault', 'keycloak-enrollment'].map(name => 'dist/server/' + name + '.js'));
  }
  for (const file of [...harness, 'scripts/export-native-setup.mjs', 'packaging/linux/loopback-https.conf',
    'scripts/support/native-identity.mjs', 'scripts/support/loopback-proxy.mjs',
    'scripts/support/retirement-lab.mjs', 'scripts/keycloak-retirement-profile.mjs',
    'dist/server/device-cleanup.js', 'dist/server/keycloak-device-admin.js',
    'dist/server/app.js', 'dist/server/security.js',
    'clients/polyloquy/lib/oidc_transport.dart', 'clients/polyloquy/lib/offline_discussions.dart', 'clients/polyloquy/lib/agency_api.dart',
    'clients/polyloquy/lib/native_oidc.dart', 'clients/polyloquy/lib/native_session.dart', 'clients/polyloquy/lib/credential_store.dart']) {
    report.sourceFiles[file] = digest(file);
  }
}
if (recovery) {
  report.evidenceClass = 'Windows two-database restore, isolated PostgreSQL cluster, real Keycloak and compiled agency, automated forms';
  report.remaining = ['Linux service restart and restore', 'installed clients', 'production key custody and configuration', 'trusted deployment'];
  if (restoreWork) report.recoveryScenario = 'interrupted-inbox';
  for (const file of ['scripts/support/identity-cluster.mjs', 'scripts/support/identity-restore.mjs',
    ...(restoreWork ? ['scripts/support/recovery-work.mjs', 'dist/server/communications.js',
      'dist/server/storage.js', 'dist/server/orchestration.js'] : []),
    'dist/server/agency-backup.js', 'dist/server/identity-backup.js', 'dist/server/workspace-backup.js',
    'dist/server/app.js', 'dist/server/security.js']) {
    report.sourceFiles[file] = digest(file);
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
const driver = identityForms({ base, issuer, realm, redirect, clientId, credentials, report, check });
const { removeRealm, request, admin, renewAdmin, authorization, exchange, refreshed, token, formPost, ownerPassword } = driver;
let app, ownerId, clientInternalId, apiSecret, session, cluster, compiled;
try {
  if (freshCluster) {
    await caseOf('fresh isolated PostgreSQL cluster and owned HTTPS issuer', async () => {
      const { recoveryCluster } = await import('./support/identity-cluster.mjs');
      cluster = recoveryCluster(root, credentials, report, check);
      if (connected) {
        const cwd = process.cwd();
        try {
          process.chdir(sourceRoot);
          const { compile } = await import('./linux-rehearsal/check-flutter-queue.mjs');
          compiled = compile(cluster.folder, process.env.FLUTTER_ROOT, 'windows_revocation');
        } finally { process.chdir(cwd); }
      } else if (pair) {
        const { compilePair } = await import('./support/native-pair.mjs');
        compiled = compilePair(root, sourceRoot, check);
      }
      await cluster.start();
    });
  }
  await caseOf('pinned real server and dedicated hardened realm', driver.provision);
  ({ ownerId, clientInternalId, apiSecret } = driver);
  if (postgres) {
    await caseOf('actual PostgreSQL realm persistence, constrained role and bounded JDBC pool', () => postgres.inspect(realm, 1));
    if (!nativeTls) await caseOf('actual PostgreSQL rejects wrong password and cluster role creation', () => postgres.refusedAuthority());
  }
  if (recovery) {
    const { verifyIdentityRestore } = await import('./support/identity-restore.mjs');
    const cwd = process.cwd();
    try {
      process.chdir(sourceRoot);
      const recoveryWork = restoreWork ? await import('./support/recovery-work.mjs') : undefined;
      await verifyIdentityRestore({ cluster, issuer, realm, ownerId, clientId, clientInternalId, apiSecret, apiClientId,
        redirect, check, caseOf, admin, renewAdmin, authorization, exchange, request, formPost, recoveryWork });
    } finally { process.chdir(cwd); }
  } else if (connected) {
    await caseOf('Two connected Windows clients, live revocation and provider retirement', async () => {
      const cwd = process.cwd();
      try {
        process.chdir(sourceRoot);
        const { verifyConnectedKeycloak } = await import('./linux-rehearsal/check-live-revocation.mjs');
        return await verifyConnectedKeycloak({ cluster, issuer, realm, redirect, forms: driver, first: clientId,
          report, check, compiled, postgres, resume: report.connectedReconnect === 'foreground' });
      } finally { process.chdir(cwd); }
    });
  } else if (stack) {
    await caseOf('Two MFA grants, interruption during streaming, retries, revocation and issuer recovery', async () => {
      // Resolve the compiled entry points from this exact checkout. The
      // private cluster and receipt paths were bound before changing cwd.
      const cwd = process.cwd();
      try {
        process.chdir(sourceRoot);
        const { verifyWindowsStack } = await import('./linux-rehearsal/check-stack-api.mjs');
        return await verifyWindowsStack({ cluster, issuer, realm, redirect, forms: driver, first: clientId, report });
      } finally { process.chdir(cwd); }
    });
  } else if (registrationFaults) {
    await caseOf(abrupt ? 'Abrupt registration process exit and blocked retries' :
      'Registration loss, cancellation, restart and orphan retirement', async () => {
      const { verifyRegistrationFaults } = await import('./support/registration-faults.mjs');
      return verifyRegistrationFaults({ abrupt, cluster, admin, realm, issuer, ownerId, clientId, clientInternalId,
        apiSecret, apiClientId, redirect, request, check, authorization, exchange, renewAdmin });
    });
  } else if (pair) {
    const scenario = revokePending
      ? 'Two Windows installations, MFA, pending requests, offline revocation and owner continuity'
      : 'Two Windows installations, MFA, disconnected completion, retry and peer revocation';
    await caseOf(scenario, async () => {
      const { verifyPair } = await import('./support/native-pair.mjs');
      return verifyPair({ root, compiled, cluster, admin, realm, issuer, ownerId, clientId, clientInternalId,
        enroll, restart, revokePending, enrollmentTrace: report.enrollmentTrace, request,
        apiSecret, apiClientId, redirect, postgres, check, authorize: url => authorization({}, false, url) });
    });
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
  if (driver.createdRealm) {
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
      if (pair || registrationFaults || stack || connected) await renewAdmin();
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
