// Run after building dist/server. These checks need no Keycloak, nginx or credentials.
import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeCallback, nativeRequest } from '../scripts/support/native-identity.mjs';
import { provisionLabRetirement } from '../scripts/support/retirement-lab.mjs';

const realm = 'polyloquy-e1-30000000-1111-4111-b111-000000000001';
const issuer = 'https://127.0.0.1:18181/realms/' + realm;
const redirect = 'http://127.0.0.1:18282/callback';
const clientId = 'polyloquy-device-30000000-1111-4111-b111-000000000002';
const binding = { issuer, clientId, redirect };
function authorization() {
  const url = new URL(issuer + '/protocol/openid-connect/auth');
  url.search = new URLSearchParams({
    response_type: 'code', redirect_uri: redirect, client_id: clientId, code_challenge_method: 'S256',
    scope: 'openid polyloquy:owner', prompt: 'login', acr_values: '2', max_age: '300',
    nonce: 'n'.repeat(32), state: 's'.repeat(32), code_challenge: 'x'.repeat(43),
  });
  return url;
}

test('the form driver forwards the native challenge without generating another one', () => {
  const original = authorization().href;
  assert.equal(nativeRequest(original, binding, assert.ok).href, original);
});

test('the form driver refuses ambiguous or foreign client requests before sign-in', () => {
  for (const mutate of [
    url => { url.hostname = 'example.invalid'; },
    url => { url.username = 'unexpected'; },
    url => { url.hash = 'fragment'; },
    url => { url.pathname = '/realms/master/protocol/openid-connect/auth'; },
    url => url.searchParams.append('state', 'duplicate'),
    url => url.searchParams.set('nonce', url.searchParams.get('state')),
    url => url.searchParams.delete('nonce'),
    url => url.searchParams.set('code_challenge_method', 'plain'),
    url => url.searchParams.set('code_challenge', 'short'),
    url => url.searchParams.set('client_id', 'other'),
    url => url.searchParams.set('redirect_uri', redirect + '/other'),
    url => url.searchParams.set('acr_values', '1'),
    url => url.searchParams.set('scope', 'openid offline_access'),
    url => url.searchParams.set('response_mode', 'fragment'),
    url => url.searchParams.set('client_secret', 'irrelevant'),
  ]) {
    const url = authorization();
    mutate(url);
    assert.throws(() => nativeRequest(url.href, binding, assert.ok));
  }
});

test('native challenge cannot cross between installations sharing the callback', () => {
  const other = { ...binding, clientId: 'polyloquy-device-30000000-1111-4111-b111-000000000003' };
  const request = authorization();
  assert.throws(() => nativeRequest(request.href, other, assert.ok), /Incorrect native client_id/);
  request.searchParams.set('client_id', other.clientId);
  assert.equal(nativeRequest(request.href, other, assert.ok).href, request.href);
  assert.throws(() => nativeRequest(request.href, binding, assert.ok), /Incorrect native client_id/);
});

test('native callback rejects wrong endpoint or ambiguous response before delivery', async () => {
  for (const value of [
    redirect.replace('18282', '18283') + '?code=one',
    redirect + '/other?code=one',
    redirect + '?code=one&code=two',
    redirect + '?code=one#fragment',
    redirect + '?error=access_denied',
    redirect + '?code=one&error=access_denied',
    redirect + '?code=',
  ]) {
    await assert.rejects(nativeCallback(new URL(value), redirect, assert.ok), /Unexpected authorization redirect/);
  }
});

test('fixture retirement rejects foreign realms and unbound resources before any admin operation', async () => {
  let calls = 0;
  const config = { issuer, realm, retiringInternalId: '30000000-1111-4111-b111-000000000003',
    admin() { calls++; }, check: assert.ok };
  for (const overrides of [
    { realm: 'master' }, { issuer: issuer.replace('127.0.0.1', 'example.invalid') },
    { issuer: issuer + '-other' }, { retiringInternalId: '' },
  ]) await assert.rejects(provisionLabRetirement({ ...config, ...overrides }));
  assert.equal(calls, 0);
});
