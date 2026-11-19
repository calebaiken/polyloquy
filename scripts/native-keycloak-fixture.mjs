// Opt-in disposable provider fixture. Never imported by production startup.
import { randomBytes, randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { realmProfile, ownerScope, installationClient, introspectionClient, apiClientId, keycloakVersion } from './keycloak-profile.mjs';
import { exportNativeSetup } from './export-native-setup.mjs';
import { postgresLab } from './postgres-lab.mjs';
import { nativeSessionSql } from './native-keycloak-sql.mjs';
import { ownerOtpCredentialId, parseNativeLoginForm } from './native-keycloak-forms.mjs';
import { retirementName, bootstrapBindingFlags, boundTemporaryId, checkBootstrapCounts } from './native-bootstrap-retirement.mjs';
import { bootstrapIssuer, verifyBootstrapGrant } from './native-bootstrap-grant.mjs';
import { copyFreshRecoveryAgency } from './native-owner-recovery-copy.mjs';
import { withStoppedRecoveryFence } from './native-owner-recovery-fence.mjs';
import { createApp } from '../dist/server/app.js';
import { Store } from '../dist/server/storage.js';
import { agencyIdentity, bootstrapOwner, enrollOperatorDevice } from '../dist/server/security.js';
import { mock } from '../dist/server/providers/mock.js';
const base = 'http://127.0.0.1:18181';
const ensure = (condition, code) => {
    if (!condition)
        throw new Error(`Native fixture refused: ${code}`);
};
const formPost = body => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const jsonBytes = value => Buffer.from(JSON.stringify(value));
const osEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'COMSPEC', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE'].includes(name.toUpperCase())));
export { osEnvironment };
async function unusedCallbackPort() {
    const socket = createTcpServer();
    await new Promise((ok, fail) => { socket.once('error', fail); socket.listen({ host: '127.0.0.1', port: 0, exclusive: true }, ok); });
    const port = socket.address().port;
    await new Promise((ok, fail) => socket.close(error => error ? fail(error) : ok()));
    return port;
}
function totp(secret, step) { const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step)); const digest = createHmac('sha1', Buffer.from(secret, 'utf8')).update(counter).digest(), offset = digest.at(-1) & 15; return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0'); }
ensure(totp('12345678901234567890', 1) === '287082', 'totp_reference');
/** The caller must supply a fresh launcher-owned runtime and run binding.
 * Secrets remain in this closure; the native child receives public pairing plus
 * an explicitly separate private fixture-control capability, never an IdP/API secret.
 */
export async function openNativeKeycloakFixture({ bootstrapFile, expectedRuntimeRoot, expectedWrapperPid, runId, bootstrapRetirement = false }) {
    ensure(process.platform === 'win32' && /^[a-f0-9-]{36}$/.test(runId), 'explicit_windows_run');
    const root = realpathSync(expectedRuntimeRoot), bootstrapPath = realpathSync(bootstrapFile);
    ensure(/^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(root.split(/[\\/]/).at(-1)) && dirname(bootstrapPath) === root, 'fresh_runtime_path');
    const within = file => { const path = realpathSync(file), tail = relative(root, path); ensure(tail && !tail.startsWith('..') && !isAbsolute(tail), 'fixture_path'); return path; };
    const credentials = JSON.parse(readFileSync(within(bootstrapPath), 'utf8'));
    const expectedName = bootstrapRetirement ? retirementName(runId) : 'polyloquy-local-test';
    ensure(credentials.scope === 'Disposable loopback lab only; never a real owner credential' && credentials.username === expectedName && /^[a-f0-9]{64}$/.test(credentials.password), 'synthetic_bootstrap_only');
    const processRecord = JSON.parse(readFileSync(within(join(root, 'process.json')), 'utf8'));
    const binding = JSON.parse(readFileSync(within(join(root, 'native-parent-binding.json')), 'utf8'));
    ensure(processRecord.wrapperPid === expectedWrapperPid && processRecord.postgresStarted === true && processRecord.version === keycloakVersion && binding.runId === runId && binding.wrapperPid === expectedWrapperPid, 'parent_runtime_binding');
    const pg = postgresLab(bootstrapPath), secrets = new Set([credentials.password]);
    const remember = value => {
        if (typeof value === 'string' && value.length >= 8)
            secrets.add(value);
        return value;
    };
    const ownerPassword = remember(randomBytes(32).toString('base64url')), control = remember(randomBytes(32).toString('base64url'));
    const realm = `polyloquy-e1-${randomUUID()}`, issuer = `${base}/realms/${realm}`;
    const roles = new Map(), releases = new Set(), jobs = new Set(), launchControllers = new Set();
    let adminToken, adminUntil = 0, ownerId, otpSecret, enrolledOtpId, lastOtpStep = -1, createdRealm = false, runtime, bridge, closed = false, seedStore, loginBusy = false, closing, cleanupComplete = false, apiInternalId, realmId, sqlObserver;
    const counters = { adminRequests: 0, authorizations: 0, passwordPosts: 0, otpPosts: 0, callbackDeliveries: 0, badStateResponses: 0, nonceMutations: 0, bridgeRefusals: 0 };
    const report = { runId, realm, keycloakVersion, scope: 'Actual provider/Windows SDK fixture; injected HTTP forms, not OS browser/native installation', counters, checks: [], cleanup: 'NOT_ATTEMPTED' };
    let retirementId, retirementAttempted = false, bootstrapIdentity, recoveryScope, recoveryCopy;
    const originalMockInvoke = mock.invoke;
    let releaseMock;
    const mockGate = new Promise(ok => { releaseMock = ok; });
    // Delay only the response to already admitted mock work. No direct dispatch,
    // worker resume, new authorization or real inference is supplied by the fixture.
    const heldMockInvoke = async function (request) {
        report.checks.push({ mock: 'ENTERED_RESPONSE_BARRIER', at: performance.now() });
        await Promise.race([mockGate, new Promise((_, fail) => {
                if (request.signal.aborted) {
                    fail(Error('aborted'));
                    return;
                }
                request.signal.addEventListener('abort', () => fail(Error('aborted')), { once: true });
            })]);
        return originalMockInvoke.call(mock, request);
    };
    function safeSave() { const text = JSON.stringify(report, null, 2) + '\n'; ensure(![...secrets].some(s => text.includes(s)) && !/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/.test(text), 'diagnostic_secret_leak'); writeFileSync(join(root, 'native-fixture-report.json'), text); }
    async function request(url, options = {}) {
        const parsed = new URL(url);
        ensure(parsed.origin === base && !parsed.username && !parsed.password && !parsed.hash, 'identity_origin');
        const response = await fetch(parsed, { ...options, redirect: 'manual', signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
        const parts = [];
        let bytes = 0;
        const reader = response.body?.getReader();
        if (reader) {
            try {
                for (;;) {
                    const part = await reader.read();
                    if (part.done)
                        break;
                    bytes += part.value.length;
                    ensure(bytes <= 524288, 'identity_body_bound');
                    parts.push(part.value);
                }
            }
            finally {
                await reader.cancel().catch(() => { });
                reader.releaseLock();
            }
        }
        const text = Buffer.concat(parts).toString('utf8');
        return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
    }
    async function renewAdmin(requestIdentity = false) {
        const grant = {grant_type:'password', client_id:'admin-cli', username:credentials.username, password:credentials.password};
        if (requestIdentity) grant.scope = 'openid';
        const response = await request(base + '/realms/master/protocol/openid-connect/token', formPost(grant));
        ensure(response.status === 200, 'temporary_admin_login');
        const token = response.json();
        ensure(typeof token.access_token === 'string' && token.expires_in > 5, 'temporary_admin_response');
        adminToken = remember(token.access_token);
        adminUntil = Date.now() + token.expires_in * 1000;
        if (requestIdentity) {
            ensure(typeof token.id_token==='string' && token.id_token.length<=16384, 'missing_bootstrap_id_token');
            return remember(token.id_token);
        }
    }
    async function admin(path, method = 'GET', body) {
        ensure(!retirementAttempted, 'bootstrap_use_after_retirement');
        if (!adminToken || Date.now() > adminUntil - 30000)
            await renewAdmin();
        counters.adminRequests++;
        const response = await request(`${base}/admin/${path}`, { method, headers: { authorization: `Bearer ${adminToken}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        ensure(response.status >= 200 && response.status < 300, 'fixture_admin_operation');
        return response.text ? response.json() : undefined;
    }
    function assertBoundOwner() {
        const actual = agencyIdentity(runtime.store);
        ensure(bootstrapIdentity && actual?.subject === ownerId && actual.issuer === issuer &&
            ['accountId','id','epoch','workspaceId'].every(k => actual[k] === bootstrapIdentity[k]), 'bound_owner_changed');
    }
    async function retireBootstrap() {
        ensure(bootstrapRetirement === true && !retirementAttempted && report.setupReady &&
            enrolledOtpId && counters.otpPosts === 1 && counters.callbackDeliveries === 1, 'fixture_bootstrap_retirement_required');
        assertBoundOwner();
        const identityToken = await renewAdmin(true);
        const retirementBearer = adminToken;
        const found = await admin('realms/master/users?username=' + encodeURIComponent(expectedName) + '&exact=true');
        ensure(Array.isArray(found) && found.length === 1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(found[0]?.id),
            'single_temporary_master_account');
        const detail = await admin('realms/master/users/' + found[0].id);
        // The same bearer has just been accepted by this fixture's admin endpoint.
        // Its claims are an additional identity cross-check; SQL verifies the marker.
        ensure(adminToken === retirementBearer, 'bootstrap_bearer_changed');
        const claims = JSON.parse(Buffer.from(retirementBearer.split('.')[1], 'base64url').toString('utf8'));
        const keys = await request(bootstrapIssuer + '/protocol/openid-connect/certs');
        ensure(keys.status===200,'bootstrap_master_keys_unavailable');
        const grant=await verifyBootstrapGrant({idToken:identityToken,accessToken:retirementBearer,jwks:keys.json()});
        const binding = {runId,username:credentials.username,found,detail,claims,ownerId,grant};
        report.bootstrapBinding = bootstrapBindingFlags(binding);
        safeSave();
        retirementId = boundTemporaryId(binding);
        const args = {runId,realm,ownerId,adminId:retirementId};
        report.bootstrapBefore = await pg.bootstrapCounts(args);
        safeSave();
        checkBootstrapCounts(report.bootstrapBefore, 'before');
        retirementAttempted = true;
        report.bootstrapRetirementIntent = 'ONE_RUN_OWNED_TEMPORARY_ACCOUNT';
        safeSave();
        let removed;
        try {
            removed = await request(base + '/admin/realms/master/users/' + retirementId,
                {method:'DELETE',headers:{authorization:'Bearer ' + retirementBearer}});
        } finally { adminToken = undefined; adminUntil = 0; }
        ensure(removed.status === 204, 'temporary_account_retirement_status');
        // Only count-only reads repeat while the provider finishes its own cleanup.
        for (let i = 0; i < 10; ++i) {
            const current = await pg.bootstrapCounts(args);
            report.bootstrapAfter = current;
            safeSave();
            if (current.masterUsers === 0 && current.adminSessions === 0 && current.masterClientSessions === 0) break;
            await delay(300);
        }
        checkBootstrapCounts(report.bootstrapAfter,'after');
        return {temporaryMarkerVerified:true, status:204, binding:report.bootstrapBinding, before:report.bootstrapBefore, after:report.bootstrapAfter};
    }
    async function confirmBootstrapRetired() {
        ensure(bootstrapRetirement && retirementAttempted && retirementId, 'bootstrap_retirement_missing');
        assertBoundOwner();
        return checkBootstrapCounts(await pg.bootstrapCounts({runId,realm,ownerId,adminId:retirementId}), 'after');
    }
    function parseForm(html, role, stage) {
        return parseNativeLoginForm(html, {issuer, clientId: role.clientId, stage, enrolledOtpId});
    }
    class FormSession {
        cookies = new Map();
        constructor(signal) { this.signal = signal; }
        async request(url, options = {}) {
            const response = await request(url, { ...options, signal: this.signal, headers: { ...options.headers, ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) } });
            for (const raw of response.headers.getSetCookie()) {
                const pair = raw.split(';', 1)[0], split = pair.indexOf('=');
                ensure(split > 0, 'cookie_shape');
                const name = pair.slice(0, split), value = remember(pair.slice(split + 1));
                if (/max-age=0(?:;|$)/i.test(raw))
                    this.cookies.delete(name);
                else
                    this.cookies.set(name, value);
            }
            return response;
        }
        async follow(response, role) {
            for (let hop = 0; hop < 12 && [302, 303].includes(response.status); hop++) {
                const target = new URL(response.headers.get('location'), base);
                if (target.origin === new URL(role.redirectUri).origin) {
                    ensure(target.pathname === '/callback' && !target.hash && !target.username && !target.password, 'callback_target');
                    const fields = target.searchParams;
                    ensure([...fields.keys()].every(k => ['code', 'state', 'iss', 'session_state', 'error', 'error_description'].includes(k)) && [...new Set(fields.keys())].every(k => fields.getAll(k).length === 1), 'callback_fields');
                    return { callback: target };
                }
                ensure(target.origin === base && target.pathname.startsWith(`/realms/${realm}/`) && !target.hash && !target.username && !target.password, 'form_redirect');
                response = await this.request(target);
            }
            return response;
        }
        async submit(form, role, values) {
            return this.follow(await this.request(form.action, formPost({ ...form.body, ...values })), role);
        }
    }
    async function nextOtp(signal) {
        let step = Math.floor(Date.now() / 30000);
        if (step <= lastOtpStep) {
            const wait = (lastOtpStep + 1) * 30000 - Date.now() + 250;
            ensure(wait > 0 && wait <= 31000, 'bounded_otp_wait');
            await delay(wait, undefined, { signal });
            step = Math.floor(Date.now() / 30000);
        }
        lastOtpStep = step;
        return totp(otpSecret, step);
    }
    function authorizationUrl(raw, role) { const url = new URL(raw); ensure(url.origin === base && url.pathname === `/realms/${realm}/protocol/openid-connect/auth` && !url.username && !url.password && !url.hash, 'authorize_target'); const q = url.searchParams, allowed = new Set(['client_id', 'redirect_uri', 'response_type', 'scope', 'code_challenge', 'code_challenge_method', 'state', 'nonce', 'prompt', 'acr_values', 'max_age', 'response_mode']); ensure([...q.keys()].every(k => allowed.has(k)) && [...new Set(q.keys())].every(k => q.getAll(k).length === 1), 'authorize_fields'); ensure(q.get('client_id') === role.clientId && q.get('redirect_uri') === role.redirectUri && q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? ''), 'authorize_binding_pkce'); ensure(q.get('scope')?.split(' ').sort().join(' ') === 'openid polyloquy:owner' && q.get('prompt') === 'login' && q.get('acr_values') === '2' && q.get('max_age') === '300' && (!q.has('response_mode') || q.get('response_mode') === 'query'), 'authorize_policy'); ensure(['state', 'nonce'].every(k => /^[A-Za-z0-9._~-]{16,512}$/.test(q.get(k) ?? '')), 'authorize_correlations'); remember(q.get('state')); remember(q.get('nonce')); return url; }
    async function launch(role, url, signal) {
        counters.authorizations++;
        if (role.variant === 'wrong_nonce') {
            url.searchParams.set('nonce', remember(randomBytes(24).toString('base64url')));
            counters.nonceMutations++;
        }
        const formSession = new FormSession(signal);
        let page = await formSession.follow(await formSession.request(url), role);
        ensure(!page.callback, 'factors_required');
        const passwordForm = parseForm(page.text, role, 'password');
        counters.passwordPosts++;
        page = await formSession.submit(passwordForm, role, { username: 'owner', password: ownerPassword });
        ensure(!page.callback, 'otp_required');
        const enrolling = /name=["']totpSecret["']/.test(page.text);
        if (enrolling) {
            const form = parseForm(page.text, role, 'enrollment');
            ensure(!otpSecret && typeof form.body.totpSecret === 'string' && form.body.totpSecret.length > 10, 'single_otp_enrollment');
            otpSecret = remember(form.body.totpSecret);
            const totpCode = await nextOtp(signal);
            counters.otpPosts++;
            page = await formSession.submit(form, role, { totp: totpCode, userLabel: 'Disposable native library lab' });
        }
        else {
            ensure(otpSecret, 'otp_previously_enrolled');
            const form = parseForm(page.text, role, 'otp');
            const otp = await nextOtp(signal);
            counters.otpPosts++;
            page = await formSession.submit(form, role, { otp });
        }
        ensure(page.callback?.searchParams.get('code') && !page.callback.searchParams.has('error') && page.callback.searchParams.get('iss') === issuer && page.callback.searchParams.get('state') === url.searchParams.get('state'), 'real_code_result');
        const callback = page.callback;
        remember(callback.searchParams.get('code'));
        if (enrolling) {
            // Bind later OTP forms to the sole credential of this fixture's canonical owner.
            const metadata = await admin('realms/' + realm + '/users/' + encodeURIComponent(ownerId) + '/credentials');
            enrolledOtpId = remember(ownerOtpCredentialId(metadata));
        }
        const callbackOptions = { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) };
        if (role.variant === 'bad_state_then_valid') {
            const wrong = new URL(callback);
            wrong.searchParams.set('state', remember(randomBytes(24).toString('base64url')));
            const response = await fetch(wrong, callbackOptions);
            ensure(response.status === 400, 'wrong_state_refused');
            await response.body?.cancel();
            counters.badStateResponses++;
        }
        const response = await fetch(callback, callbackOptions);
        ensure(response.status === 200, 'owned_callback_accepted');
        await response.body?.cancel();
        counters.callbackDeliveries++;
    }
    async function settleJobs() {
        closed = true;
        for (const controller of launchControllers)
            controller.abort();
        await Promise.allSettled([...jobs]);
    }
    async function cleanup({ clientsQuiescent = false } = {}) {
        if (cleanupComplete)
            return;
        if (closing)
            return closing;
        closing = (async () => {
            report.nativeClientsQuiescent = clientsQuiescent === true;
            const failures = [];
            report.cleanupSteps ??= {};
            async function step(name, work) {
                try {
                    await work();
                    report.cleanupSteps[name] = 'CONFIRMED';
                }
                catch {
                    report.cleanupSteps[name] = 'UNCONFIRMED';
                    failures.push(name);
                }
                safeSave();
            }
            await step('jobs', settleJobs);
            releaseMock();
            await step('seedStore', async () => { seedStore?.close(); seedStore = undefined; });
            await step('bridge', async () => {
                if (bridge) {
                    bridge.closeAllConnections();
                    await new Promise(ok => bridge.close(() => ok()));
                    bridge = undefined;
                }
            });
            await step('api', async () => {
                if (runtime) {
                    await runtime.app.close();
                    runtime = undefined;
                }
            });
            if (bootstrapRetirement) {
                report.realmDisposition = 'FRESH_DISPOSABLE_REALM_RETAINED_IN_ACL_PROTECTED_DATABASE';
            } else {
            await step('authSessionControl', async () => {
                if (!report.setupReady) {
                    report.authSessionControl = 'NOT_RUN_PARTIAL_SETUP';
                    return;
                }
                const role = roles.get('pending');
                ensure(role?.internalId, 'control_owned_registration');
                const url = new URL(`${issuer}/protocol/openid-connect/auth`);
                url.search = new URLSearchParams({ client_id: role.clientId, redirect_uri: role.redirectUri, response_type: 'code', scope: 'openid polyloquy:owner', code_challenge: randomBytes(32).toString('base64url'), code_challenge_method: 'S256', state: randomBytes(24).toString('base64url'), nonce: randomBytes(24).toString('base64url'), prompt: 'login', acr_values: '2', max_age: '300' }).toString();
                authorizationUrl(url.href, role);
                const session = new FormSession(AbortSignal.timeout(15000));
                const page = await session.follow(await session.request(url), role);
                ensure(!page.callback, 'incomplete_auth_control_callback');
                parseForm(page.text, role, 'password');
                session.cookies.clear();
                report.authSessionControl = 'ACTUAL_PASSWORD_FORM_FETCHED_NO_CREDENTIAL_OR_CALLBACK';
            });
            // Capture failure must not gate deletion of the already owned realm.
            await step('sessionCapture', async () => {
                if (!createdRealm)
                    return;
                ensure(sqlObserver && realmId, 'capture_binding_unavailable');
                const clients = [...roles.values()].filter(r => r.internalId).map(r => ({ internalId: r.internalId, publicId: r.clientId }));
                if (apiInternalId)
                    clients.push({ internalId: apiInternalId, publicId: apiClientId });
                report.sessionBefore = await sqlObserver.capture({ realmId, realmName: realm, clients, quiescent: report.nativeClientsQuiescent });
            });
            await step('realm', async () => {
                if (!createdRealm)
                    return;
                if (!adminToken || Date.now() > adminUntil - 30000)
                    await renewAdmin();
                const response = await request(`${base}/admin/realms/${realm}`, { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } });
                ensure([204, 404].includes(response.status), 'realm_delete_outcome');
                const absent = await request(`${base}/admin/realms/${realm}`, { headers: { authorization: `Bearer ${adminToken}` } });
                ensure(absent.status === 404, 'created_realm_absent');
                report.databaseAfter = await pg.inspect(realm, 0);
            });
            await step('sessionAbsence', async () => {
                if (!createdRealm)
                    return;
                ensure(sqlObserver, 'observer_unavailable');
                report.sessionAfter = await sqlObserver.verifyAbsent();
                ensure(report.sessionAfter.absent, 'persisted_or_auth_sessions_remain');
            });
            }
            await step('sqlObserverClosed', async () => { sqlObserver?.close(); sqlObserver = undefined; });
            report.sessionProof = report.sessionAfter?.absent && report.sessionAfter?.coverageComplete ? 'COUNTS_ZERO_WITH_ACTUAL_POSITIVE_CONTROLS' : 'INCONCLUSIVE';
            if (mock.invoke === heldMockInvoke)
                mock.invoke = originalMockInvoke;
            cleanupComplete = failures.length === 0;
            report.cleanup = !cleanupComplete ? 'UNCONFIRMED' : bootstrapRetirement ?
                'API_BRIDGE_SQL_CLOSED_DISPOSABLE_REALM_RETAINED' : 'REALM_SQL_API_BRIDGE_CLOSED';
            safeSave();
            if (!cleanupComplete)
                throw Error('Native fixture cleanup unconfirmed');
        })();
        try {
            return await closing;
        }
        finally {
            closing = undefined;
        }
    }
    async function boundedBody(request) {
        const parts = [];
        let size = 0;
        for await (const part of request) {
            size += part.length;
            ensure(size <= 8192, 'rpc_body_bound');
            parts.push(part);
        }
        return JSON.parse(Buffer.concat(parts).toString('utf8'));
    }
    const barriers = new Set(['lease_held', 'cold_start', 'pending_before_refresh', 'clients_closed', 'idp_unavailable']);
    function barrierKey(role, barrier) { ensure(roles.has(role) && barriers.has(barrier), 'fixed_barrier'); return `${role}:${barrier}`; }
    async function startBridge() {
        bridge = createServer(async (req, res) => {
            res.setHeader('cache-control', 'no-store');
            try {
                const auth = Buffer.from(req.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${control}`);
                ensure(!closed && req.method === 'POST' && ['/launch', '/control'].includes(req.url) && req.headers.host === `127.0.0.1:${bridge.address().port}` && auth.length === expected.length && timingSafeEqual(auth, expected), 'private_fixture_rpc');
                const body = await boundedBody(req);
                if (req.url === '/control') {
                    ensure(body && Object.keys(body).sort().join(',') === 'barrier,role', 'rpc_control_shape');
                    const released = releases.has(barrierKey(body.role, body.barrier));
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(jsonBytes({ released }));
                    return;
                }
                ensure(body && Object.keys(body).sort().join(',') === 'role,url' && typeof body.role === 'string' && typeof body.url === 'string' && !loginBusy, 'rpc_launch_shape');
                const role = roles.get(body.role);
                ensure(role && role.loginAllowed, 'registered_fixture_role');
                const url = authorizationUrl(body.url, role);
                loginBusy = true;
                const controller = new AbortController();
                launchControllers.add(controller);
                const job = launch(role, url, AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]))
                    .then(() => report.checks.push({ role: role.name, browserReference: 'COMPLETED' }))
                    .catch(async () => {
                    report.checks.push({ role: role.name, browserReference: 'FAILED' });
                    if (!closed) {
                        const callback = new URL(role.redirectUri);
                        callback.searchParams.set('state', url.searchParams.get('state'));
                        callback.searchParams.set('iss', issuer);
                        callback.searchParams.set('error', 'access_denied');
                        try {
                            await (await fetch(callback, { redirect: 'manual', signal: AbortSignal.timeout(5000) })).body?.cancel();
                        }
                        catch { }
                    }
                }).finally(() => { loginBusy = false; launchControllers.delete(controller); jobs.delete(job); safeSave(); });
                jobs.add(job);
                // The native launcher must return promptly; MFA continues on the owned job.
                res.writeHead(202, { 'content-type': 'application/json' });
                res.end('{"accepted":true}');
            }
            catch {
                counters.bridgeRefusals++;
                res.writeHead(400, { 'content-type': 'application/json' });
                res.end('{"error":"fixture_request_refused"}');
            }
        });
        bridge.requestTimeout = 10000;
        bridge.headersTimeout = 5000;
        await new Promise((ok, fail) => { bridge.once('error', fail); bridge.listen({ host: '127.0.0.1', port: 0, exclusive: true }, ok); });
        ensure(bridge.address().address === '127.0.0.1', 'bridge_loopback');
        return `http://127.0.0.1:${bridge.address().port}`;
    }
    try {
        sqlObserver = nativeSessionSql(bootstrapPath, { runId, wrapperPid: expectedWrapperPid, remember });
        report.sessionSchema = await sqlObserver.discover();
        report.sqlObserverLimits = { connections: 1, statementSeconds: 5, lockSeconds: 1, phaseSeconds: 15, privateResponseKiB: 128, clients: 32, userRootIds: 64, authRootIds: 64, clientRows: 128, authChildren: 128 };
        const info = await admin('serverinfo');
        ensure(info.systemInfo.version === keycloakVersion, 'pinned_keycloak');
        const beforeRealm = await request(`${base}/admin/realms/${realm}`, { headers: { authorization: `Bearer ${adminToken}` } });
        ensure(beforeRealm.status === 404, 'fresh_realm_absent');
        createdRealm = true;
        report.realmCreationIntent = 'RECORDED_BEFORE_POST';
        safeSave();
        await admin('realms', 'POST', { ...realmProfile(realm), sslRequired: 'none' });
        const actualRealm = await admin(`realms/${realm}`);
        ensure(typeof actualRealm.id === 'string' && actualRealm.id.length > 0 && actualRealm.id.length <= 36, 'canonical_realm_id');
        realmId = actualRealm.id;
        ensure(actualRealm.realm === realm && actualRealm.registrationAllowed === false && actualRealm.resetPasswordAllowed === false && actualRealm.revokeRefreshToken === true && actualRealm.refreshTokenMaxReuse === 0 && actualRealm.accessTokenLifespan === 300 && actualRealm.ssoSessionIdleTimeout === 86400 && actualRealm.ssoSessionMaxLifespan === 2592000 && actualRealm.sslRequired === 'none', 'actual_realm_policy');
        await admin(`realms/${realm}/client-scopes`, 'POST', ownerScope());
        await admin(`realms/${realm}/clients`, 'POST', introspectionClient());
        const api = (await admin(`realms/${realm}/clients?clientId=${apiClientId}`))[0];
        ensure(api?.clientId === apiClientId && typeof api.id === 'string', 'api_client_binding');
        apiInternalId = api.id;
        const apiSecret = remember((await admin(`realms/${realm}/clients/${api.id}/client-secret`)).value);
        ensure(typeof apiSecret === 'string' && apiSecret.length >= 24, 'server_introspection_secret');
        await admin(`realms/${realm}/users`, 'POST', { username: 'owner', enabled: true, firstName: 'Disposable', lastName: 'NativeOwner', email: 'native-fixture@invalid.example', emailVerified: true, credentials: [{ type: 'password', value: ownerPassword, temporary: false }] });
        const owners = await admin(`realms/${realm}/users?username=owner&exact=true`);
        ensure(owners.length === 1 && owners[0]?.username === 'owner' &&
            typeof owners[0].id === 'string' && owners[0].id.length === 36 &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(owners[0].id), 'single_owner');
        ownerId = owners[0].id;
        const dbPath = join(root, 'native-agency.sqlite'), store = new Store(dbPath);
        seedStore = store;
        bootstrapIdentity = bootstrapOwner(store, { issuer, subject: ownerId });
        if (existsSync(join(root,'native-owner-recovery-intent.json'))) {
            const purpose=JSON.parse(readFileSync(within(join(root,'native-owner-recovery-intent.json')),'utf8'));
            ensure(bootstrapRetirement&&purpose.kind==='Fresh disposable owner factor recovery'&&purpose.runId===runId&&
                purpose.wrapperPid===expectedWrapperPid&&purpose.recoveryId!==runId&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(purpose.recoveryId),
                'recovery_scope');
            recoveryScope={runId,recoveryId:purpose.recoveryId,issuer,ownerId,agencyId:bootstrapIdentity.id,
                accountId:bootstrapIdentity.accountId,workspaceId:bootstrapIdentity.workspaceId,epoch:bootstrapIdentity.epoch};
            writeFileSync(join(root,'native-owner-recovery-target.json'),JSON.stringify(recoveryScope)+'\n',{flag:'wx'});
        }
        for (const [name, variant] of [['A', 'normal'], ['B', 'normal'], ['state', 'bad_state_then_valid'], ['nonce', 'wrong_nonce'], ['owner', 'wrong_owner'], ['pending', 'normal']]) {
            const clientId = `polyloquy-device-${randomUUID()}`, redirectUri = `http://127.0.0.1:${await unusedCallbackPort()}/callback`;
            await admin(`realms/${realm}/clients`, 'POST', installationClient(clientId, redirectUri));
            const grant = enrollOperatorDevice(store, { clientId, label: `Synthetic native ${name}` });
            roles.set(name, { name, variant, clientId, redirectUri, deviceId: grant.id, loginAllowed: true });
        }
        for (const role of roles.values()) {
            const clients = await admin(`realms/${realm}/clients?clientId=${role.clientId}`);
            ensure(clients.length === 1, 'exact_native_registration');
            const actual = clients[0];
            ensure(actual.publicClient === true && actual.standardFlowEnabled === true && actual.directAccessGrantsEnabled === false && actual.implicitFlowEnabled === false && actual.serviceAccountsEnabled === false && actual.fullScopeAllowed === false && actual.optionalClientScopes.length === 0 && actual.redirectUris.length === 1 && actual.redirectUris[0] === role.redirectUri && actual.attributes['minimum.acr.value'] === '2' && actual.attributes['pkce.code.challenge.method'] === 'S256' && actual.attributes['access.token.lifespan'] === '300', 'actual_native_policy');
            role.internalId = actual.id;
        }
        store.close();
        seedStore = undefined;
        mock.invoke = heldMockInvoke;
        runtime = await createApp({ dbPath, workspaceRoot: join(root, 'native-tools'), startScheduler: true, oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret, testLoopback: true } });
        const origin = await runtime.app.listen({ host: '127.0.0.1', port: 0 });
        const bridgeOrigin = await startBridge();
        const pairings = Object.fromEntries([...roles].map(([name, r]) => [name, exportNativeSetup(dbPath, { origin, deviceId: r.deviceId, platform: 'windows', redirectUri: r.redirectUri }, { testLoopback: true })]));
        report.profile = { source: 'Actual realm/client GET readbacks checked', registrationAllowed: actualRealm.registrationAllowed, passwordGrantOnInstallations: false, minimumAcr: '2', pkce: 'S256', accessLifetime: actualRealm.accessTokenLifespan, refreshMaxReuse: actualRealm.refreshTokenMaxReuse, sslRequiredException: 'none only in this loopback fixture' };
        report.database = await pg.inspect(realm, 1);
        report.setupReady = true;
        safeSave();
        return { root, realm, issuer, origin, pairings, fixtureControl: { origin: bridgeOrigin, capability: control, runId }, report, pg,
            guardArtifact(value) { const text = typeof value === 'string' ? value : JSON.stringify(value); ensure(![...secrets].some(s => text.includes(s)) && !/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/.test(text) && !/\/protocol\/openid-connect\/auth\?/.test(text), 'artifact_guard_refused'); },
            release(role, barrier) { releases.add(barrierKey(role, barrier)); },
            correctNonceControl() { const role = roles.get('nonce'); ensure(role.variant === 'wrong_nonce', 'one_nonce_control'); role.variant = 'normal'; report.checks.push({ role: 'nonce', control: 'RESTORED_ORIGINAL_SDK_NONCE' }); safeSave(); },
            async disableIntrospectionClient() { await admin(`realms/${realm}/clients/${apiInternalId}`, 'PUT', { enabled: false }); const actual = await admin(`realms/${realm}/clients/${apiInternalId}`); ensure(actual.enabled === false, 'actual_introspection_client_disabled'); report.checks.push({ introspection: 'ACTUAL_CONFIDENTIAL_CLIENT_DISABLED', processCrash: false }); safeSave(); },
            releaseMock() { report.checks.push({ mock: 'CLIENTS_OBSERVED_CLOSED_RESPONSE_RELEASE', at: performance.now() }); releaseMock(); safeSave(); },
            async readback() { const rows = [...runtime.store.db.prepare("SELECT json_extract(data,'$.state') AS state,COUNT(*) AS count FROM security_devices GROUP BY state").all()]; const counts = Object.fromEntries(['rooms', 'runs', 'messages', 'usage', 'jobs', 'requests'].map(table => [table, runtime.store.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count])); return { devices: rows, counts, invocations: runtime.store.list('runs').reduce((sum, r) => sum + r.invocations, 0), runs: runtime.store.list('runs').map(r => ({ id: r.id, state: r.state, invocations: r.invocations })) }; },
            retireBootstrap, confirmBootstrapRetired, close: cleanup,
            async recoveryFactorMetadata(){
                ensure(recoveryScope&&enrolledOtpId&&recoveryCopy,'fresh_recovery_factor_readback');
                return pg.ownerFactorMetadata(realm,ownerId,enrolledOtpId);
            },
            async stageLostOwnerCopy(){
                ensure(recoveryScope&&!recoveryCopy&&!loginBusy&&jobs.size===0&&report.setupReady&&counters.callbackDeliveries>=2,
                    'fresh_recovery_baseline');
                await confirmBootstrapRetired();
                const providerBefore=await pg.ownerRecoverySessionCounts(realm,ownerId);
                ensure(providerBefore.owner===1&&providerBefore.realmUsers===1&&providerBefore.ownerOtp===1&&
                    providerBefore.ownerPasswords===1&&providerBefore.userSessions>=2&&providerBefore.clientSessions>=2,
                    'durable_owner_sessions_before_maintenance');
                bridge.closeAllConnections();
                await new Promise((ok,fail)=>bridge.close(err=>err?fail(err):ok()));
                bridge=undefined;
                await runtime.app.close();
                runtime=undefined;
                recoveryCopy=await copyFreshRecoveryAgency(root,recoveryScope);
                return {database:recoveryCopy,providerBefore,expectedAgencyId:recoveryScope.agencyId,expectedAccountId:recoveryScope.accountId,
                    expectedEpoch:recoveryScope.epoch};
            },
            async requestOfflineRecovery(auditEventId){
                ensure(recoveryCopy&&recoveryScope&&!runtime&&!bridge,'recovery_copy_required');
                await withStoppedRecoveryFence(recoveryCopy,auditEventId,async fence=>{
                    ensure(['agencyId','accountId','workspaceId','issuer','ownerId'].every(k=>fence[k]===recoveryScope[k])&&
                        fence.previousEpoch===recoveryScope.epoch&&fence.epoch!==recoveryScope.epoch,'recovery_fence_required');
                    writeFileSync(join(root,'native-owner-recovery-maintenance.json'),JSON.stringify({runId,
                        recoveryId:recoveryScope.recoveryId,auditEventId})+'\n',{flag:'wx'});
                });
            },
        };
    }
    catch {
        try {
            await cleanup({ clientsQuiescent: true }); // Setup never published a client capability or spawned an SDK.
        }
        catch { }
        safeSave();
        throw Error('Native fixture setup failed; inspect safe stage receipt');
    }
}
