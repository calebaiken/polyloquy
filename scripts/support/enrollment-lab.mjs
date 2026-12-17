// Test-only registration principal for a freshly generated local realm.
// No startup wiring, credential file, reusable token output or external host.
import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { introspectionClient } from '../keycloak-profile.mjs';
import { openKeycloakEnrollmentAdapters } from '../../dist/server/keycloak-enrollment.js';


const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function requireLab(config) {
  const { issuer, realm, ownerId, clientInternalId, redirect, check } = config;
  check(realm.startsWith('polyloquy-e1-') && uuid.test(realm.slice('polyloquy-e1-'.length)) &&
    issuer === 'https://127.0.0.1:18181/realms/' + realm &&
    redirect === 'http://127.0.0.1:18282/callback' && uuid.test(ownerId) &&
    uuid.test(clientInternalId) && ownerId !== clientInternalId, 'Expected disposable enrollment realm');
}

export function enrollmentPrincipal(clientId) {
  if (!clientId.startsWith('polyloquy-enrollment-') || !uuid.test(clientId.slice('polyloquy-enrollment-'.length))) {
    throw Error('Expected disposable enrollment principal');
  }
  const base = introspectionClient();
  return { ...base, clientId, serviceAccountsEnabled: true,
    // Keycloak 26.8.2 attaches its built-in service_account scope on enablement.
    defaultClientScopes: ['basic', 'kc-admin-api', 'roles', 'service_account'],
    attributes: { ...base.attributes, 'access.token.lifespan': '60',
      'client_credentials.use_refresh_token': 'false' } };
}

export function checkRole(roles, expected, check) {
  check(roles.length === 1 && roles[0].name === 'create-client' && roles[0].id === expected &&
    roles[0].composite === false && roles[0].clientRole === true, 'Expected only create-client');
}

const policyType = 'org.keycloak.services.clientregistration.policy.ClientRegistrationPolicy';
const policyConfig = { 'allow-default-scopes': ['false'], 'allowed-client-scopes': ['basic', 'acr', 'polyloquy:owner'] };

// Pin only the authenticated registration policy in the new synthetic realm.
// Do not put the owner scope in realm defaults or on the creator itself.
export async function restrictRegistration(config) {
  requireLab(config);
  const { admin, realm, check } = config;
  const path = 'realms/' + realm + '/components';
  const list = async () => (await admin(path + '?type=' + policyType))
    .filter(item => item.providerType === policyType && item.providerId === 'allowed-client-templates');
  const select = (items, type) => {
    const exact = items.filter(item => item.subType === type);
    check(exact.length === 1 && uuid.test(exact[0].id), 'Missing or ambiguous registration policy');
    return exact[0];
  };
  const before = await list();
  const target = select(before, 'authenticated');
  const anonymous = select(before, 'anonymous');
  check(target.id !== anonymous.id, 'Conflicting registration policies');
  await admin(path + '/' + target.id, 'PUT', { ...target, config: structuredClone(policyConfig) });
  const after = await list();
  const updated = select(after, 'authenticated');
  check(updated.id === target.id && isDeepStrictEqual(select(after, 'anonymous'), anonymous) &&
    isDeepStrictEqual(updated.config['allow-default-scopes'], ['false']) &&
    isDeepStrictEqual([...updated.config['allowed-client-scopes']].sort(), [...policyConfig['allowed-client-scopes']].sort()),
    'Registration policy readback mismatch');
}

// Single-purpose disposable creator. Never place the returned object in a
// report. Only the authorization probes below are safe to record.
export async function prepareTestCreator(config) {
  requireLab(config);
  const { issuer, admin, request, realm, ownerId, clientInternalId, check } = config;
  await restrictRegistration(config);
  const clientId = 'polyloquy-enrollment-' + randomUUID();
  const prefix = 'realms/' + realm;
  const clients = prefix + '/clients';
  await admin(clients, 'POST', enrollmentPrincipal(clientId));
  const [service] = await admin(clients + '?clientId=' + clientId);
  const [management] = await admin(clients + '?clientId=realm-management');
  check(service.clientId === clientId && management.clientId === 'realm-management' &&
    service.fullScopeAllowed === false && service.publicClient === false &&
    service.standardFlowEnabled === false && service.directAccessGrantsEnabled === false &&
    service.implicitFlowEnabled === false && service.serviceAccountsEnabled === true &&
    !service.optionalClientScopes.length, 'Registration account grant profile changed');
  check(isDeepStrictEqual([...service.defaultClientScopes].sort(), enrollmentPrincipal(clientId).defaultClientScopes),
    'Unexpected registration account scopes');
  const resource = clients + '/' + service.id;
  const subject = await admin(resource + '/service-account-user');
  check(subject.username === 'service-account-' + clientId && uuid.test(subject.id) &&
    subject.id !== ownerId, 'Unexpected service account');
  const mappings = prefix + '/users/' + subject.id + '/role-mappings';
  const defaults = await admin(mappings + '/realm');
  if (defaults.length) await admin(mappings + '/realm', 'DELETE', defaults);
  const role = await admin(clients + '/' + management.id + '/roles/create-client');
  checkRole([role], role.id, check);
  const assignment = [{ id: role.id, name: role.name }];
  const mapped = mappings + '/clients/' + management.id;
  const scoped = resource + '/scope-mappings/clients/' + management.id;
  await admin(mapped, 'POST', assignment);
  await admin(scoped, 'POST', assignment);
  checkRole(await admin(mapped + '/composite'), role.id, check);
  checkRole(await admin(scoped + '/composite'), role.id, check);
  check((await admin(mappings + '/realm/composite')).length === 0, 'Unexpected service realm role');
  const secret = (await admin(resource + '/client-secret')).value;
  const tokenUrl = issuer + '/protocol/openid-connect/token';
  const registration = issuer + '/clients-registrations/default';
  const reply = await request(tokenUrl, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }) });
  check(reply.status === 200, 'Missing registration service token');
  const token = reply.json();
  check(token.token_type === 'Bearer' && token.expires_in <= 60 && !token.refresh_token && !token.id_token &&
    token.scope.split(' ').includes('kc-admin-api') && !/offline_access|polyloquy:owner/.test(token.scope),
    'Registration token scope changed');
  const audience = new URL(issuer).origin + '/admin/' + prefix;
  const keys = createRemoteJWKSet(new URL(issuer + '/protocol/openid-connect/certs'));
  const { payload } = await jwtVerify(token.access_token, keys, { issuer, audience, algorithms: ['RS256'] });
  check(payload.azp === clientId && payload.sub === subject.id &&
    isDeepStrictEqual(payload.resource_access?.['realm-management']?.roles, ['create-client']) &&
    !payload.realm_access?.roles?.length && !payload.scope.split(' ').includes('polyloquy:owner'),
    'Registration token does not match the scoped service');
  const headers = { authorization: 'Bearer ' + token.access_token, 'content-type': 'application/json' };
  // Harmless same-value writes in our synthetic realm only. No owner permissions
  // or secrets are assigned even if the service turns out to be misconfigured.
  const probes = [
    ['/clients/' + clientInternalId, 'GET'], ['/clients/' + clientInternalId, 'PUT', { enabled: true }],
    ['/users/' + ownerId, 'GET'], ['/users/' + ownerId, 'PUT', { enabled: true }],
    ['', 'PUT', { registrationAllowed: false }], ['/users/' + subject.id + '/role-mappings/realm', 'POST', []],
  ];
  const denied = [];
  for (const [path, method, body] of probes) {
    const response = await request(audience + path, { method, headers, body: JSON.stringify(body) });
    denied.push(response.status);
    check(response.status === 403, 'Unexpected registration authority at probe ' + denied.length + ' (' + response.status + ')');
  }
  const anonymous = await request(registration, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      clientId: 'anonymous-' + randomUUID(), redirectUris: [config.redirect], publicClient: true }) });
  check([400, 401, 403].includes(anonymous.status), 'Anonymous registration accepted');
  const disallowed = await request(registration, { method: 'POST', headers,
    body: JSON.stringify({ clientId: 'out-of-profile-' + randomUUID(), publicClient: true,
      redirectUris: [config.redirect], defaultClientScopes: ['email'], optionalClientScopes: [] }) });
  check(disallowed.status === 403, 'Unrelated client scope was not refused');
  return { credentials: { issuer, clientId, secret },
    evidence: { restrictedRole: role.name, denied, anonymous: anonymous.status, outOfProfile: disallowed.status } };
}

export async function prepareEnrollment(config) {
  const { credentials, evidence } = await prepareTestCreator(config);
  const { issuer, clientId, secret } = credentials;
  const { root, check, enrollmentTrace } = config;
  const registration = issuer + '/clients-registrations/default';
  const tokenUrl = issuer + '/protocol/openid-connect/token';
  // Retain status codes only, including failures before the enrollment becomes ready.
  const observedFetch = async (url, init) => {
    const operation = url === tokenUrl && init.method === 'POST' ? 'token'
      : url === registration && init.method === 'POST' ? 'create'
      : url.startsWith(registration + '/polyloquy-device-') && init.method === 'PUT' ? 'enforce'
      : url.startsWith(registration + '/polyloquy-device-') && !init.method ? 'read' : '';
    check(operation && init.redirect === 'error' && new URL(url).origin === new URL(issuer).origin,
      'Unexpected enrollment operation');
    const response = await fetch(url, init);
    enrollmentTrace.push([operation, response.status]);
    return response;
  };
  const credentialDirectory = join(root, 'custody-' + randomUUID());
  return {
    factory: (security, context) => openKeycloakEnrollmentAdapters(security,
      { issuer, clientId, secret, credentialDirectory, fetch: observedFetch,
        enforceNativeRevocationOnCreate: true }, context),
    evidence: { ...evidence, provider: enrollmentTrace },
  };
}

export function invitationForPeer(frame, record, check) {
  const { enrollmentId, ticket } = JSON.parse(frame);
  check(record.state === 'ready' && record.id === enrollmentId && uuid.test(enrollmentId) &&
    uuid.test(record.idpClientId) && /^[A-Za-z0-9_-]{43}$/.test(ticket),
    'Unexpected invitation handoff');
  return { enrollmentId, ticket };
}

export function verifyConsumption(record, devices, trace, codes, check) {
  const [owner, peer] = devices;
  check(record.state === 'consumed' && !Object.hasOwn(record, 'secretHash') &&
    record.actorDeviceId === owner.id && record.deviceId === peer.id && record.clientId === peer.clientId &&
    record.idpClientId === peer.idpClientId && record.claimAttempts === 1, 'Incorrect enrollment binding');
  check(isDeepStrictEqual(trace, [['token', 200], ['create', 201], ['read', 200],
    ['enforce', 200], ['read', 200], ['read', 200]]) &&
    isDeepStrictEqual(codes, [200, 200, 409, 200, 409]), 'Expected single-use enrollment');
}
