// Networkless lab only. No management credentials enter the systemd agency unit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { stackClient } from './stack-api.mjs';
import { provisionLabRetirement } from '../support/retirement-lab.mjs';
import { Store } from '../../dist/server/storage.js';
import { agencyIdentity } from '../../dist/server/security.js';
import { KeycloakDeviceAdmin } from '../../dist/server/keycloak-device-admin.js';
import { DeviceCleanupWorker } from '../../dist/server/device-cleanup.js';

const stateDir = '/var/lib/polyloquy';
const db = stateDir + '/forum.sqlite';

export function recoveryService({ control, waitFor, issuer, realm, ownerId, admin, apiSecret, check, report }) {
  const signal = name => writeFileSync(control + '/' + name, '', { flag: 'wx' });
  const save = (name, value) => writeFileSync(control + '/' + name, JSON.stringify(value),
    { flag: 'wx', mode: 0o600 });
  let client, original;
  async function open(installations) {
    if (installations) {
      original = installations;
      const devices = installations.map(d => ({ id: d.clientInternalId, clientId: d.clientId }));
      save('config', { realm, owner: ownerId, secret: apiSecret, devices });
      signal('provision');
      await waitFor('online', 150000);
      client = stackClient('https://127.0.0.1:8443', readFileSync('/run/pqlive/nginx/agency.crt'));
    } else {
      signal('enrolled');
      await waitFor('reopened', 150000);
    }
    return {
      api: (token, session) => (path, body, expect = 200, method) =>
        client.send(path, { token, session }, { body, expect, method }),
      async close() {
        if (installations) {
          signal('offline');
          await waitFor('offline', 90000);
        }
      },
    };
  }

  async function drain(installations, sql, database) {
    check(!existsSync(db + '.lock') && database === 'pqrecovery' && installations === original &&
      installations.length === 2, 'Expected stopped isolated recovery');
    const ids = installations.map(d => d.clientInternalId);
    const managementId = 'polyloquy-retirement-' + randomUUID();
    const store = new Store(db);
    try {
      const identity = agencyIdentity(store);
      const jobs = () => store.db.prepare('SELECT data FROM security_cleanup').all().map(r => JSON.parse(r.data));
      const pending = jobs();
      check(identity?.issuer === issuer && identity.subject === ownerId && pending.length === 2 &&
        installations.every(d => pending.some(job => job.state === 'pending' && job.phase === 'verify_binding' &&
          job.deviceEpoch !== identity.epoch && job.idpClientId === d.clientInternalId && job.clientId === d.clientId)),
      'Unexpected restored retirement bindings');
      console.log('PQ-CUTOVER-PENDING 2');
      const { managementSecret, managementInternalId } = await provisionLabRetirement({
        admin, issuer, realm, managementId, retiringInternalId: ids, check });
      const adapter = new KeycloakDeviceAdmin({ issuer, clientId: managementId, secret: managementSecret,
        allowPermanentRetirement: true });
      const worker = new DeviceCleanupWorker(store, adapter, () => agencyIdentity(store));
      try {
        const deadline = performance.now() + 90000;
        while (jobs().some(j => j.state !== 'complete')) {
          const blocked = jobs().some(j => j.state === 'blocked');
          check(!blocked && performance.now() < deadline, 'Retirement did not converge');
          if (!await worker.runOne()) await delay(200);
        }
        check(!await worker.runOne(), 'Duplicate retirement');
      } finally {
        const stopped = await worker.stop();
        check(stopped.pendingOperations === 0, 'Retirement shutdown uncertain');
      }
      await admin('realms/' + realm + '/clients/' + managementInternalId, 'PUT', { enabled: false });
      check((await admin('realms/' + realm + '/clients/' + managementInternalId)).enabled === false,
        'Cleanup principal still active');
      for (const id of ids) {
        // provisionLabRetirement has validated both disposable resource UUIDs.
        check(sql(database, "SELECT (SELECT count(*) FROM public.client WHERE id='" + id +
          "') + (SELECT count(*) FROM public.offline_client_session WHERE client_id='" + id + "');") === '0',
        'Provider did not retire installation');
      }
      console.log('PQ-CUTOVER-RETIRED 2');
    } finally { store.close(); }
  }

  function enroll(input) {
    save('replacement.json', input);
    execFileSync(process.execPath, ['dist/server/operator.js', 'enroll-device', control + '/replacement.json'],
      { env: { FORUM_DATA_DIR: stateDir }, stdio: 'ignore', timeout: 30000 });
    console.log('PQ-CUTOVER-ENROLLED');
  }

  async function rotate({ send, state, session, fresh, request, formPost }) {
    const api = 'polyloquy-api';
    const clients = 'realms/' + realm + '/clients';
    const matches = await admin(clients + '?clientId=' + api);
    check(matches.length === 1 && matches[0].clientId === api && matches[0].publicClient === false &&
      /^[0-9a-f-]{36}$/.test(matches[0].id), 'Unexpected API registration');
    const url = clients + '/' + matches[0].id + '/client-secret';
    check((await admin(url)).value === apiSecret, 'Service secret drift');
    const introspect = secret => request(issuer + '/protocol/openid-connect/token/introspect',
      formPost({ client_id: api, client_secret: secret, token: session.access_token }));
    check((await introspect(apiSecret)).json().active === true, 'Credential not active before rotation');
    const next = (await admin(url, 'POST')).value;
    check(typeof next === 'string' && /^[a-zA-Z0-9_-]{24,128}$/.test(next) && next !== apiSecret,
      'No replacement credential');
    const stale = await introspect(apiSecret);
    check(stale.status === 401 && !stale.json().active, 'Provider accepted stale credential');
    const current = await introspect(next);
    check(current.status === 200 && current.json().active === true && current.json().client_id === fresh &&
      current.json().sub === ownerId, 'Rotated credential cannot verify the same session');
    await send('/session', undefined, 401);
    await send(state, undefined, 401);
    await send('/rooms', { name: 'Must never commit' }, 401);
    save('next-config', { realm, owner: ownerId, secret: next,
      devices: original.map(d => ({ id: d.clientInternalId, clientId: d.clientId })) });
    console.log('PQ-CUTOVER-STALE-REFUSED');
  }

  async function restart({ send, state, session, fresh, request, formPost }) {
    const before = await send(state);
    const binding = await send('/session');
    check((await send('/health')).scheduler && binding.issuer === issuer, 'Replacement not served');
    console.log('PQ-CUTOVER-AUTHENTICATED');
    const rotating = existsSync('/run/pqmedia/rotate-secret.py');
    if (rotating) await rotate({ send, state, session, fresh, request, formPost });
    signal('restart');
    await waitFor('restarted', 150000);
    if (rotating) {
      assert.deepEqual(await send('/session'), binding);
      assert.deepEqual((await send(state)).rooms, before.rooms);
      report.credentialRotation = { staleProvider: 401, staleReads: 2, staleWrites: 1, sameAccess: 200 };
      console.log('PQ-CUTOVER-ORIGINAL-SESSION');
    }
    const refresh = await request(issuer + '/protocol/openid-connect/token',
      formPost({ client_id: fresh, grant_type: 'refresh_token', refresh_token: session.refresh_token }));
    check(refresh.status === 200, 'Replacement refresh denied');
    const rotated = refresh.json();
    check(rotated.refresh_token && rotated.refresh_token !== session.refresh_token &&
      rotated.access_token && rotated.access_token !== session.access_token, 'Replacement did not rotate');
    const replacement = { token: rotated.access_token, session: binding };
    assert.deepEqual(await client.send('/session', replacement), binding);
    check((await client.send('/health', replacement)).scheduler, 'Scheduler did not restart');
    const after = await client.send(state, replacement);
    for (const key of ['rooms','threads','agents','messages','usage','runs','jobs','approvals','artifacts']) {
      assert.deepEqual(after[key], before[key]);
    }
    for (const d of original) await client.send('/session', { token: d.session.access_token }, { expect: 401 });
    report.cutover = { retired: 2, rotated: true, historyPreserved: true, deniedAfterRestart: 2 };
    console.log('PQ-CUTOVER-REOPENED');
  }
  return { open, drain, enroll, restart };
}
