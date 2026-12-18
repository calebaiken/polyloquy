// Restricted to two installation clients in the freshly provisioned test realm.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../../dist/server/storage.js';
import { agencyIdentity } from '../../dist/server/security.js';
import { DeviceCleanupWorker, cleanupJob } from '../../dist/server/device-cleanup.js';
import { KeycloakDeviceAdmin } from '../../dist/server/keycloak-device-admin.js';
import { provisionLabRetirement } from './retirement-lab.mjs';
import { until } from './loopback-proxy.mjs';

function targets(lab) {
  assert.match(lab.issuer, /^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[a-f0-9-]{36}$/);
  assert.equal(lab.clients.length, 2);
  const ids = lab.clients.map(d => d.idpClientId);
  for (const d of lab.clients) {
    assert.match(d.clientId, /^polyloquy-device-[a-f0-9-]{36}$/);
    assert.match(d.idpClientId, /^[a-f0-9-]{36}$/);
  }
  assert.ok(ids[0] !== ids[1] && lab.clients[0].clientId !== lab.clients[1].clientId);
  return ids;
}

// Check provider state independently of the agency's local tombstones. Include
// the public ID so replacing a registration with a new UUID cannot look absent.
export async function providerState({ cluster, postgres, realm, forms }, lab, present) {
  const ids = targets(lab);
  assert.equal(lab.issuer, 'https://127.0.0.1:18181/realms/' + realm);
  assert.ok(cluster.running && cluster.current === cluster.source);
  const expected = Number(present);
  await until(async () => {
    const rows = await postgres.clientSessionCounts(ids);
    return rows.length === 2 && ids.every(id => rows.some(r => r.clientId === id && r.sessions === expected));
  }, 'provider session counts');
  for (const { clientId, idpClientId } of lab.clients) {
    const rows = await forms.admin('realms/' + realm + '/clients?clientId=' + clientId);
    assert.equal(rows.length, expected);
    if (present) assert.ok(rows[0].enabled && rows[0].id === idpClientId && rows[0].clientId === clientId);
    const sql = "SELECT c.client_id,c.id,c.enabled FROM public.client c JOIN public.realm r ON c.realm_id=r.id " +
      "WHERE r.name='" + realm + "' AND (c.id='" + idpClientId + "' OR c.client_id='" + clientId + "')";
    assert.equal(cluster.sql(cluster.source, sql), present ? clientId + '|' + idpClientId + '|t' : '');
  }
  assert.equal((await postgres.inspect(realm, 1)).realmRows, 1);
  return { installations: expected * 2, sessions: [expected, expected], realmRows: 1 };
}

// Never run a general cleanup queue against an issuer. Confirm the entire
// stopped test database is bound to the two known registrations first.
export async function drainBoundPair(db, lab, registrations, adapter) {
  targets(lab);
  assert.equal(adapter.issuer, lab.issuer);
  const store = new Store(db);
  const worker = new DeviceCleanupWorker(store, adapter, () => agencyIdentity(store));
  try {
    const identity = agencyIdentity(store);
    assert.ok(identity?.issuer === lab.issuer && identity.subject === lab.subject);
    assert.equal(store.db.prepare('SELECT count(*) n FROM security_devices').get().n, 2);
    assert.equal(store.db.prepare('SELECT count(*) n FROM security_cleanup').get().n, 2);
    assert.equal(registrations.length, 2);
    assert.notEqual(registrations[0].id, registrations[1].id);
    for (const [i, { id }] of registrations.entries()) {
      const job = cleanupJob(store, id);
      const target = lab.clients[i];
      assert.ok(job?.deviceId === id && job.issuer === lab.issuer && job.ownerSubject === lab.subject &&
        job.agencyId === identity.id && job.clientId === target.clientId && job.idpClientId === target.idpClientId &&
        job.state === 'pending' && job.phase === 'verify_binding' && job.totalAttempts === 0);
    }
    for (let i = 0; i < 8; ++i) assert.ok(await worker.runOne());
    assert.equal(await worker.runOne(), false);
    for (const { id } of registrations) {
      const job = cleanupJob(store, id);
      assert.ok(job.state === 'complete' && job.phase === 'complete' && job.totalAttempts === 4 &&
        job.bindingVerifiedAt && job.completedAt);
    }
  } finally {
    const stopped = await worker.stop();
    store.close();
    assert.equal(stopped.pendingOperations, 0);
  }
}

export async function retireConnectedPair(config, lab, db, registrations) {
  const ids = targets(lab);
  const { forms, realm, issuer, check } = config;
  assert.ok(issuer === lab.issuer && issuer === 'https://127.0.0.1:18181/realms/' + realm);
  const managementId = 'polyloquy-retirement-' + randomUUID();
  const { managementSecret } = await provisionLabRetirement({ admin: forms.admin, realm, issuer, managementId,
    retiringInternalId: ids, check });
  const adapter = new KeycloakDeviceAdmin({
    issuer, clientId: managementId, secret: managementSecret, allowPermanentRetirement: true,
  });
  await drainBoundPair(db, lab, registrations, adapter);
  return providerState(config, lab, false);
}
