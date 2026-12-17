// Two synthetic installations, both outside the agency process. No DB access.
import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { stackClient } from './stack-api.mjs';
import { userInfo } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { apiClientId, installationClient } from '../keycloak-profile.mjs';
import { identityForms } from '../support/identity-forms.mjs';

const root = '/run/pqlive/', control = root + 'client/';
const base = 'https://127.0.0.1:18181', redirect = 'http://127.0.0.1:18282/callback';
const realm = 'polyloquy-e1-' + randomUUID(), issuer = base + '/realms/' + realm;
const first = 'polyloquy-device-' + randomUUID(), second = 'polyloquy-device-' + randomUUID();
let stage = 'guard';
function check(value) { assert.ok(value); }
function mark(name) {
  console.log('PQ-STACK-' + name);
  stage = name;
}
function signal(name, value = '') {
  writeFileSync(control + name, value, { flag: 'wx', mode: 0o600 });
}
async function wait(name) {
  const deadline = performance.now() + 1800000;
  while (!existsSync(root + name)) {
    check(performance.now() < deadline);
    await delay(250);
  }
}
async function run() {
  check(process.platform === 'linux' && userInfo().username === 'pqclient' &&
    readdirSync('/sys/class/net').join() === 'lo' && process.env.NODE_EXTRA_CA_CERTS === root + 'issuer.crt' &&
    !process.env.NODE_TLS_REJECT_UNAUTHORIZED && lstatSync(root + 'guest').uid === 0 &&
    readFileSync(root + 'guest', 'utf8').trim() === 'PQ-DISPOSABLE-1215');
  for (const name of ['/var/lib/polyloquy', root + 'operator']) {
    assert.throws(() => readdirSync(name), { code: 'EACCES' });
  }
  const ca = readFileSync(root + 'nginx/agency.crt');
  assert.notEqual(new X509Certificate(ca).fingerprint256,
    new X509Certificate(readFileSync(root + 'issuer.crt')).fingerprint256);
  const credentials = JSON.parse(readFileSync(control + 'bootstrap.json', 'utf8')), report = {};
  const forms = identityForms({ base, issuer, realm, redirect, clientId: first, credentials, report, check, requestMs: 90000 });
  stage = 'provision';
  await forms.provision();
  const clients = 'realms/' + realm + '/clients';
  await forms.admin(clients, 'POST', installationClient(second, redirect));
  const matches = await forms.admin(clients + '?clientId=' + second);
  check(matches.length === 1 && matches[0].clientId === second && matches[0].enabled);
  signal('config', JSON.stringify({ realm, secret: forms.apiSecret, owner: forms.ownerId,
    devices: [{ clientId: first, id: forms.clientInternalId }, { clientId: second, id: matches[0].id }] }));
  signal('provision');
  await wait('online');
  stage = 'proxy';
  const record = await exerciseKeycloak({ origin: 'https://127.0.0.1:8443', ca, issuer, first, second, forms, report, mark,
    prepare: existsSync('/run/pqmedia/guest-queue.sh')
      ? (await import('./queue-client.mjs')).prepare : undefined,
    unattended: existsSync('/run/pqmedia/guest-resources.py') ? async () => {
      signal('unattended');
      await wait('reconnected');
    } : undefined,
    restart: async () => { signal('restart'); await wait('restarted'); },
    interrupt: async () => { signal('interrupt'); await wait('recovered'); },
    outage: async () => { signal('outage'); await wait('offline'); },
    reconnect: async () => { signal('reconnect'); await wait('returned'); },
    save: existsSync('/run/pqmedia/stack-reboot.mjs') ? async state => {
      const { historyDigest } = await import('/run/pqmedia/stack-reboot.mjs');
      const digest = await historyDigest(stackClient('https://127.0.0.1:8443', ca).send, state.b, state.record);
      signal('reopen.json', JSON.stringify({ issuer, first, second, active: state.b.refresh,
        session: state.b.session, revoked: state.revoked, record: state.record, digest }));
      mark('HISTORY ' + digest);
    } : undefined,
  });
  console.log('PQ-STACK-RESULT', JSON.stringify(record));
}

// Run the same protocol against a disposable Windows cluster or the Debian services.
export async function exerciseKeycloak({ origin, ca, issuer, first, second, forms, report, mark,
  restart, interrupt, outage, reconnect, save, unattended, prepare }) {
  const { probe, send, exercise } = stackClient(origin, ca);
  await probe();
  mark('PROXY-CHECKED');
  async function login(client_id) {
    const grant = await forms.authorization({ client_id });
    const response = await forms.exchange(grant, { client_id });
    check(response.status === 200);
    const data = response.json();
    check(data.refresh_token && data.access_token);
    const device = { token: data.access_token, refresh: data.refresh_token };
    device.session = await send('/session', device);
    assert.equal(device.session.issuer, issuer);
    check((await send('/health', device)).scheduler);
    return device;
  }
  const a = await login(first);
  stage = 'second-login';
  const b = await login(second);
  const trace = report.formTrace;
  assert.deepEqual(trace.map(t => t.stage), ['authorization', 'after-password', 'after-otp',
    'authorization', 'after-password', 'after-otp']);
  check(trace[1].fieldNames.includes('totpSecret') && trace[4].fieldNames.includes('otp') &&
    !trace[4].fieldNames.includes('totpSecret') && a.session.deviceId !== b.session.deviceId);
  mark('MFA-TWO');
  if (prepare) return prepare(send, issuer, first, second, a, b);
  const { record, confirm } = await exercise(a, b, { mark, restart, interrupt, unattended });
  const rotated = await forms.refreshed(a.refresh);
  check(rotated.status === 200 && rotated.json().refresh_token !== a.refresh);
  a.token = rotated.json().access_token;
  const active = await forms.request(issuer + '/protocol/openid-connect/token/introspect',
    forms.formPost({ client_id: apiClientId, client_secret: forms.apiSecret, token: a.token }));
  check(active.status === 200 && active.json().active === true);
  await send('/session', a, { expect: 401 });
  await confirm(b);
  mark('REVOKED');
  await outage();
  await send('/session', b, { expect: 401 });
  mark('FAIL-CLOSED');
  await reconnect();
  assert.deepEqual(await send('/session', b), b.session);
  await send('/session', a, { expect: 401 });
  await confirm(b);
  if (save) {
    const revoked = rotated.json().refresh_token;
    check(revoked && b.refresh);
    await save({ b, record, revoked });
  }
  return record;
}

if (import.meta.main) run().catch(() => {
  // No HTTP response, credential, request URL or provider error reaches the host console.
  console.error('PQ-STACK-FAILED client', stage);
  process.exitCode = 1;
});
