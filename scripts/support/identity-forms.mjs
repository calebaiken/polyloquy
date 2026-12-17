// Only the disposable loopback identity lab. Both hosts drive the same Keycloak forms.
import { randomBytes, createHash, createHmac } from 'node:crypto';
import { realmProfile, ownerScope, installationClient, introspectionClient, apiClientId, keycloakVersion } from '../keycloak-profile.mjs';

export function identityForms({ base, issuer, realm, redirect, clientId, credentials, report, check, requestMs = 15000 }) {
  const tls = base === 'https://127.0.0.1:18181';
  check((tls || base === 'http://127.0.0.1:18181') && /^polyloquy-e1-[a-f0-9-]{36}$/.test(realm)
    && issuer === base + '/realms/' + realm && redirect === 'http://127.0.0.1:18282/callback',
    'Expected an isolated loopback identity fixture');
  let createdRealm = false, ownerId, clientInternalId, apiSecret;
  async function request(url, options = {}) {
    const parsed = new URL(url);
    check(parsed.origin === base, 'Lab refuses non-local identity endpoint');
    const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(requestMs) });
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
  async function removeRealm() {
    check(/^polyloquy-e1-[a-f0-9-]{36}$/.test(realm), 'Refuse nonfixture realm cleanup');
    await admin(`realms/${realm}`, 'DELETE');
    const after = await request(`${base}/admin/realms/${realm}`, { headers: { authorization: `Bearer ${adminToken}` } });
    check(after.status === 404, 'Fixture deletion not confirmed');
  }
  async function provision() {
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
  }
  return { provision, removeRealm, request, admin, renewAdmin, authorization, exchange, refreshed,
    token, formPost, ownerPassword, get createdRealm() { return createdRealm; },
    get ownerId() { return ownerId; }, get clientInternalId() { return clientInternalId; },
    get apiSecret() { return apiSecret; } };
}
