// Synthetic driver contract tests. The real IdP rehearsal is explicitly opt-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { identityForms } from '../support/identity-forms.mjs';
import { apiClientId, keycloakVersion } from '../keycloak-profile.mjs';

function inputs() {
  const base = 'https://127.0.0.1:18181';
  const realm = 'polyloquy-e1-' + randomUUID();
  return { base, issuer: base + '/realms/' + realm, realm, redirect: 'http://127.0.0.1:18282/callback',
    clientId: 'polyloquy-device-' + randomUUID(), credentials: { username: 'lab', password: randomUUID() },
    report: {}, check: assert.ok };
}

test('fixture refuses foreign origins, unrelated realms and callback changes', async () => {
  const options = inputs();
  for (const change of [{ base: 'https://example.invalid' }, { issuer: options.issuer + '/extra' },
    { realm: 'master' }, { redirect: options.redirect + '?other=1' }]) {
    assert.throws(() => identityForms({ ...options, ...change }), /isolated loopback/);
  }
  const driver = identityForms(options);
  await assert.rejects(driver.request('https://example.invalid'), /refuses non-local/);
  assert.equal(driver.createdRealm, false);
});

test('disposable realm preserves HTTPS, S256, owner and server bindings through cleanup', async t => {
  const options = inputs(), driver = identityForms(options);
  const { realm, base, clientId } = options;
  const ownerId = randomUUID(), apiSecret = randomUUID();
  const clients = new Map();
  let profile;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, base);
    assert.equal(init.redirect, 'manual');
    const path = target.pathname;
    if (path === '/realms/master/protocol/openid-connect/token') {
      assert.equal(init.body.get('password'), options.credentials.password);
      return Response.json({ access_token: 'fixture', expires_in: 60 });
    }
    assert.equal(init.headers.authorization, 'Bearer fixture');
    if (path === '/admin/serverinfo') return Response.json({ systemInfo: { version: keycloakVersion } });
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (path === '/admin/realms') profile = body;
      else if (path.endsWith('/clients')) clients.set(body.clientId, { ...body, id: randomUUID() });
      else if (path.endsWith('/users')) assert.equal(body.credentials[0].value, driver.ownerPassword);
      else assert.equal(path, '/admin/realms/' + realm + '/client-scopes');
      return new Response(null, { status: 201 });
    }
    if (path.endsWith('/clients')) return Response.json([clients.get(target.searchParams.get('clientId'))]);
    if (path.endsWith('/client-secret')) return Response.json({ value: apiSecret });
    if (path.endsWith('/users')) return Response.json([{ id: ownerId }]);
    assert.equal(path, '/admin/realms/' + realm);
    if (init.method === 'DELETE') { profile = undefined; return new Response(null, { status: 204 }); }
    return profile ? Response.json(profile) : new Response(null, { status: 404 });
  });
  await driver.provision();
  assert.equal(profile.sslRequired, 'all');
  assert.equal(profile.revokeRefreshToken, true);
  assert.equal(clients.get(clientId).attributes['pkce.code.challenge.method'], 'S256');
  assert.equal(clients.get(apiClientId).publicClient, false);
  assert.equal(driver.clientInternalId, clients.get(clientId).id);
  assert.equal(driver.apiSecret, apiSecret);
  assert.equal(driver.ownerId, ownerId);
  assert.equal(driver.createdRealm, true);
  await driver.removeRealm();
  assert.equal(profile, undefined);
});

test('synthetic forms keep callback state, issuer and PKCE secret bound to the same request', async t => {
  const options = inputs();
  const driver = identityForms(options);
  const { base, issuer, redirect, clientId } = options;
  const submit = issuer + '/login-actions/authenticate';
  let challenge, state, nonce;
  const reply = fields => new Response('<form action="' + submit + '">' + fields + '</form>');
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, base);
    if (target.pathname.endsWith('/auth')) {
      challenge = target.searchParams.get('code_challenge');
      state = target.searchParams.get('state');
      nonce = target.searchParams.get('nonce');
      assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(target.searchParams.get('client_id'), clientId);
      assert.equal(target.searchParams.get('redirect_uri'), redirect);
      return reply('<input type="password" name="password">');
    }
    if (target.pathname.endsWith('/token')) {
      assert.equal(init.body.get('code'), 'disposable');
      const verifier = init.body.get('code_verifier');
      const { createHash } = await import('node:crypto');
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge);
      return Response.json({ ok: true });
    }
    assert.equal(url, submit);
    if (init.body.has('password')) {
      assert.equal(init.body.get('password'), driver.ownerPassword);
      return reply('<input type="hidden" name="totpSecret" value="disposable-test-only">');
    }
    assert.match(init.body.get('totp'), /^\d{6}$/);
    const location = new URL(redirect);
    location.search = new URLSearchParams({ iss: issuer, code: 'disposable', state });
    return new Response(null, { status: 302, headers: { location: location.href } });
  });
  const auth = await driver.authorization();
  assert.equal(auth.nonce, nonce);
  assert.equal((await driver.exchange(auth)).json().ok, true);
  assert.deepEqual(options.report.formTrace.map(entry => entry.callbackCode), [false, false, true]);
  assert.equal(JSON.stringify(options.report).includes('disposable-test-only'), false);
});

test('a foreign action never receives the disposable login', async t => {
  const driver = identityForms(inputs());
  const calls = t.mock.method(globalThis, 'fetch', async () =>
    new Response('<form action="https://example.invalid/"><input name="password"></form>'));
  await assert.rejects(driver.authorization(), /Untrusted form action/);
  assert.equal(calls.mock.callCount(), 1);
});
