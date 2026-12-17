// Run after compiling the server. No network, browser or account required.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { checkRole, enrollmentPrincipal, invitationForPeer, prepareEnrollment, restrictRegistration,
  verifyConsumption } from '../scripts/support/enrollment-lab.mjs';

const realm = 'polyloquy-e1-' + randomUUID();
const issuer = 'https://127.0.0.1:18181/realms/' + realm;
const options = { realm, issuer, ownerId: randomUUID(), clientInternalId: randomUUID(),
  redirect: 'http://127.0.0.1:18282/callback', check: assert.ok };

test('lab refuses non-disposable targets before any request', async () => {
  let requests = 0;
  const send = async () => { requests++; throw Error('Unexpected request'); };
  for (const patch of [{ realm: 'master' }, { issuer: issuer.replace('127.0.0.1', 'example.com') },
    { issuer: issuer.replace('https:', 'http:') }, { issuer: issuer + '/extra' },
    { redirect: 'app.polyloquy:/callback' }, { clientInternalId: options.ownerId }]) {
    await assert.rejects(prepareEnrollment({ ...options, ...patch, admin: send, request: send }), /disposable/);
  }
  assert.equal(requests, 0);
});

test('only a dedicated non-interactive registration account and single create role are admitted', () => {
  assert.throws(() => enrollmentPrincipal('polyloquy-api'));
  const principal = enrollmentPrincipal('polyloquy-enrollment-' + randomUUID());
  for (const key of ['implicitFlowEnabled', 'fullScopeAllowed', 'publicClient', 'standardFlowEnabled',
    'directAccessGrantsEnabled']) assert.equal(principal[key], false);
  assert.equal(principal.serviceAccountsEnabled, true);
  assert.deepEqual(principal.defaultClientScopes, ['basic', 'kc-admin-api', 'roles', 'service_account']);
  assert.deepEqual(principal.optionalClientScopes, []);
  const role = { name: 'create-client', id: randomUUID(), composite: false, clientRole: true };
  checkRole([role], role.id, assert.ok);
  for (const roles of [[], [role, role], [{ ...role, id: randomUUID() }], [{ ...role, composite: true }],
    [{ ...role, clientRole: false }], [{ ...role, name: 'manage-clients' }]]) {
    assert.throws(() => checkRole(roles, role.id, assert.ok), /create-client/);
  }
});

test('only the authenticated scope component changes, with mandatory readback', async () => {
  const policy = subType => ({ id: randomUUID(), subType, providerId: 'allowed-client-templates',
    providerType: 'org.keycloak.services.clientregistration.policy.ClientRegistrationPolicy', config: {} });
  const auth = policy('authenticated'), anon = policy('anonymous');
  let assigned, puts = 0;
  const admin = async (path, method, body) => {
    if (!method) return structuredClone([anon, assigned ?? auth]);
    assert.equal(method, 'PUT');
    assert.equal(path, 'realms/' + realm + '/components/' + auth.id);
    assigned = body;
    puts++;
  };
  await restrictRegistration({ ...options, admin });
  assert.equal(puts, 1);
  assert.deepEqual(assigned.config, { 'allow-default-scopes': ['false'],
    'allowed-client-scopes': ['basic', 'acr', 'polyloquy:owner'] });
  for (const items of [[auth, auth, anon], [auth], [anon], [{ ...auth, id: '../unexpected' }, anon],
    [auth, { ...anon, id: auth.id }]]) {
    await assert.rejects(restrictRegistration({ ...options, admin: async (_, method) => {
      if (method) puts++;
      return items;
    } }));
  }
  assert.equal(puts, 1);
  for (const bad of ['extraScope', 'defaults', 'anonymous']) {
    let readback = false;
    await assert.rejects(restrictRegistration({ ...options, admin: async (_, method, body) => {
      if (!method) {
        if (!readback) return [auth, anon];
        const next = structuredClone(assigned);
        if (bad === 'extraScope') next.config['allowed-client-scopes'].push('offline_access');
        if (bad === 'defaults') next.config['allow-default-scopes'] = ['true'];
        return [next, bad === 'anonymous' ? { ...anon, config: next.config } : anon];
      }
      assigned = body;
      readback = true;
    } }), /readback/);
  }
});

const owner = { id: randomUUID() };
const peer = { id: randomUUID(), clientId: 'polyloquy-device-' + randomUUID(), idpClientId: randomUUID() };
const ready = { id: randomUUID(), state: 'ready', deviceId: peer.id, actorDeviceId: owner.id,
  clientId: peer.clientId, idpClientId: peer.idpClientId };

test('invitation is bound to an outstanding reservation and strips unrelated fields', () => {
  const claim = { enrollmentId: ready.id, ticket: 't'.repeat(43) };
  const input = JSON.stringify({ ...claim, unrelated: 'test' });
  assert.deepEqual(invitationForPeer(input, ready, assert.ok), claim);
  assert.throws(() => invitationForPeer(input, { ...ready, state: 'consumed' }, assert.ok));
  assert.throws(() => invitationForPeer(input, { ...ready, id: randomUUID() }, assert.ok));
  assert.throws(() => invitationForPeer(JSON.stringify({ ...claim, ticket: 'bad' }), ready, assert.ok));
});

test('both profile reads, single use and exact grant binding are mandatory', () => {
  const record = { ...ready, state: 'consumed', claimAttempts: 1 };
  const trace = [['token', 200], ['create', 201], ['read', 200], ['enforce', 200], ['read', 200], ['read', 200]];
  const codes = [200, 200, 409, 200, 409];
  const verify = (change, provider = trace, agency = codes) =>
    verifyConsumption({ ...record, ...change }, [owner, peer], provider, agency, assert.ok);
  verify({});
  for (const change of [{ state: 'ready' }, { claimAttempts: 2 }, { secretHash: 'remaining' },
    { actorDeviceId: peer.id }, { deviceId: owner.id }, { idpClientId: randomUUID() },
    { clientId: 'other' }]) assert.throws(() => verify(change));
  assert.throws(() => verify({}, trace.slice(0, 3)));
  assert.throws(() => verify({}, [...trace, ['create', 201]]));
  assert.throws(() => verify({}, trace, [200, 200, 200, 200, 409]));
  assert.throws(() => verify({}, trace, [200, 200, 409, 200, 200]));
});
