import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Store } from '../server/storage.js';
import { AgencySecurity, agencyIdentity, bindOperatorDeviceClient, bootstrapOwner, enrollOperatorDevice, resetSecurityEpoch, type DeviceGrant, type Principal } from '../server/security.js';
import { CleanupFault, DeviceCleanupWorker, cleanupJob, type DeviceRetirementAdapter, type IdentityClient } from '../server/device-cleanup.js';

const issuer = 'https://identity.invalid/realms/polyloquy';
function fixture(binding = true, path = ':memory:') {
  const store = new Store(path), identity = bootstrapOwner(store, { issuer, subject: 'fixture-owner' });
  const actor = enrollOperatorDevice(store, { clientId: `polyloquy-device-${randomUUID()}`, label: 'Actor' });
  const device = enrollOperatorDevice(store, { clientId: `polyloquy-device-${randomUUID()}`, label: 'Retiring device', ...(binding ? { idpClientId: randomUUID() } : {}) });
  const security = new AgencySecurity(store, { issuer, audience: 'polyloquy-api', introspectionClientId: 'fixture-introspection', introspectionSecret: 'synthetic-secret-never-a-real-credential' });
  const principal: Principal = { identity, deviceId: actor.id, claims: { sub: identity.subject, azp: actor.clientId, exp: Math.floor(Date.now() / 1000) + 300 }, token: 'synthetic-unit-principal-not-a-JWT', freshUntil: 0 };
  const readDevice = () => JSON.parse(String(store.db.prepare('SELECT data FROM security_devices WHERE id=?').get(device.id)?.data)) as DeviceGrant;
  const clients = new Map<string, IdentityClient>();
  if (device.idpClientId) clients.set(device.idpClientId, { id: device.idpClientId, clientId: device.clientId, enabled: true });
  const unrelated = randomUUID(); clients.set(unrelated, { id: unrelated, clientId: actor.clientId, enabled: true });
  const calls: string[] = [];
  const adapter: DeviceRetirementAdapter = { issuer,
    async read(target) { calls.push('read'); assert.equal(readDevice().state, 'revoked'); assert(cleanupJob(store, device.id)); return clients.get(target.idpClientId); },
    async disable(target) { calls.push('disable'); clients.get(target.idpClientId)!.enabled = false; },
    async retire(target) { calls.push('retire'); clients.delete(target.idpClientId); },
  };
  let clock = Date.now() + 1000;
  const worker = new DeviceCleanupWorker(store, adapter, () => agencyIdentity(store), () => clock);
  return { store, identity, actor, device, security, principal, readDevice, clients, unrelated, calls, adapter, worker,
    advance() { clock = (cleanupJob(store, device.id)?.nextAttemptAt ?? clock) + 1; },
    async close() { await worker.stop(); store.close(); } };
}
async function drain(worker: DeviceCleanupWorker, store: Store, id: string) {
  for (let n = 0; n < 10 && cleanupJob(store, id)?.state === 'pending'; n++) await worker.runOne();
}

test('tombstone and durable cleanup intent precede network mutation; completed retirement never revives authority', async () => {
  const h = fixture();
  try {
    h.security.events.once('revoked', () => { assert.equal(h.readDevice().state, 'revoked'); assert.equal(cleanupJob(h.store, h.device.id)?.phase, 'verify_binding'); });
    assert.deepEqual(h.security.revoke(h.device.id, h.principal), { revoked: true, idpCleanup: 'pending' });
    assert.deepEqual(h.calls, []);
    await drain(h.worker, h.store, h.device.id);
    assert.equal(cleanupJob(h.store, h.device.id)?.state, 'complete'); assert.equal(h.readDevice().idpCleanup, 'complete');
    assert.equal(h.readDevice().state, 'revoked'); assert.equal(h.clients.has(h.device.idpClientId!), false);
    assert.equal(h.clients.get(h.unrelated)?.enabled, true);
    assert.equal(h.calls.filter(c => c === 'disable').length, 1); assert.equal(h.calls.filter(c => c === 'retire').length, 1);
    assert.deepEqual(h.security.revoke(h.device.id, h.principal), { revoked: true, idpCleanup: 'complete' });
    const before = cleanupJob(h.store, h.device.id); resetSecurityEpoch(h.store);
    assert.deepEqual(cleanupJob(h.store, h.device.id), before);
    assert.throws(() => enrollOperatorDevice(h.store, { clientId: h.device.clientId, label: 'Do not revive' }));
    const publicDevice = h.security.devices().items.find(d => d.id === h.device.id)!;
    assert.equal('idpClientId' in publicDevice, false); assert.equal(publicDevice.cleanupStatus?.state, 'complete');
  } finally { await h.close(); }
});

test('failure to persist cleanup intent rolls back the tombstone and does not call the IdP', async () => {
  const h = fixture();
  try {
    h.store.db.exec("CREATE TRIGGER refuse_cleanup BEFORE INSERT ON security_cleanup BEGIN SELECT RAISE(ABORT,'synthetic persistence failure'); END;");
    assert.throws(() => h.security.revoke(h.device.id, h.principal));
    assert.equal(h.readDevice().state, 'active'); assert.equal(cleanupJob(h.store, h.device.id), undefined);
    assert.equal(h.store.db.prepare("SELECT count(*) AS n FROM events WHERE type='security.device_revoked'").get()?.n, 0);
    assert.deepEqual(h.calls, []);
  } finally { await h.close(); }
});

test('outage is audited with bounded backoff, without secrets or local authority restoration', async () => {
  const h = fixture(); const workingRead = h.adapter.read;
  try {
    h.security.revoke(h.device.id, h.principal);
    h.adapter.read = async () => { h.calls.push('outage'); throw Error('synthetic-private-management-token-do-not-log'); };
    await h.worker.runOne(); const failed = cleanupJob(h.store, h.device.id)!;
    assert.equal(failed.state, 'pending'); assert.equal(failed.lastError, 'upstream_unavailable'); assert.equal(failed.attempts, 1);
    assert.equal(await h.worker.runOne(), false); assert.equal(h.calls.length, 1); assert.equal(h.readDevice().state, 'revoked');
    assert(!JSON.stringify(h.store.db.prepare('SELECT * FROM events').all()).includes('synthetic-private-management-token'));
    h.adapter.read = workingRead; h.advance(); await drain(h.worker, h.store, h.device.id);
    assert.equal(cleanupJob(h.store, h.device.id)?.state, 'complete');
  } finally { await h.close(); }
});

test('missing legacy binding stays blocked until a trusted operator supplies an immutable unique resource UUID', async () => {
  const h = fixture(false);
  try {
    h.security.revoke(h.device.id, h.principal); await h.worker.runOne();
    assert.equal(cleanupJob(h.store, h.device.id)?.lastError, 'binding_required'); assert.deepEqual(h.calls, []);
    const id = randomUUID(); h.clients.set(id, { id, clientId: h.device.clientId, enabled: true });
    bindOperatorDeviceClient(h.store, { deviceId: h.device.id, idpClientId: id });
    assert.throws(() => bindOperatorDeviceClient(h.store, { deviceId: h.device.id, idpClientId: randomUUID() }));
    assert.throws(() => bindOperatorDeviceClient(h.store, { deviceId: h.actor.id, idpClientId: id }));
    h.advance(); await drain(h.worker, h.store, h.device.id);
    assert.equal(cleanupJob(h.store, h.device.id)?.state, 'complete');
  } finally { await h.close(); }
});

test('unknown UUID absence and mismatching public client identity cannot be mistaken for completed cleanup', async () => {
  for (const wrong of [false, true]) {
    const h = fixture();
    try {
      h.security.revoke(h.device.id, h.principal);
      if (wrong) h.clients.get(h.device.idpClientId!)!.clientId = h.actor.clientId; else h.clients.delete(h.device.idpClientId!);
      await h.worker.runOne(); const job = cleanupJob(h.store, h.device.id)!;
      assert.equal(job.state, 'blocked'); assert.equal(job.lastError, wrong ? 'target_mismatch' : 'unverified_absence');
      assert.equal(h.readDevice().idpCleanup, 'pending'); assert(!h.calls.includes('disable')); assert(!h.calls.includes('retire'));
      assert.equal(h.clients.get(h.unrelated)?.enabled, true);
    } finally { await h.close(); }
  }
});

test('permissions and target changes during an awaited read do not advance or mutate a stale job', async () => {
  for (const changed of [false, true]) {
    const h = fixture();
    try {
      h.security.revoke(h.device.id, h.principal);
      h.adapter.read = async target => {
        if (!changed) throw new CleanupFault('permission_denied');
        h.store.db.prepare('UPDATE security_devices SET data=json_set(data,\'$.state\',\'active\') WHERE id=?').run(h.device.id);
        return h.clients.get(target.idpClientId);
      };
      await h.worker.runOne(); const job = cleanupJob(h.store, h.device.id)!;
      assert.equal(job.state, changed ? 'blocked' : 'pending'); assert.equal(job.lastError, changed ? 'local_binding_changed' : 'permission_denied');
      assert(!h.calls.includes('disable')); assert(!h.calls.includes('retire')); assert.notEqual(h.readDevice().idpCleanup, 'complete');
    } finally { await h.close(); }
  }
});

test('one in-flight phase and abortive stop discard a late read before the SQLite store closes', async () => {
  const h = fixture(); let release!: (client: IdentityClient) => void;
  let closed=false;
  try {
    h.security.revoke(h.device.id, h.principal);
    h.adapter.read = async () => { h.calls.push('held-read'); return new Promise(resolve => { release = resolve; }); };
    const running = h.worker.runOne(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(await h.worker.runOne(), false); assert.equal(h.calls.length, 1);
    const started = performance.now(); const stopping=await h.worker.stop(); assert(performance.now() - started < 500);
    assert.equal(stopping.pendingOperations,1);
    assert.equal(await running, false); assert.equal(cleanupJob(h.store, h.device.id)?.phase, 'verify_binding');
    h.store.close();closed=true; release({ id: h.device.idpClientId!, clientId: h.device.clientId, enabled: true });
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(h.calls, ['held-read']);
  } finally { await h.worker.stop(); if(!closed)h.store.close(); }
});

test('deadline retains ownership of an adapter that ignores abort and prevents another phase until it settles', async () => {
  const h=fixture();let release!:(client:IdentityClient)=>void;
  const keepAlive=setInterval(()=>{},1000);
  try{
    h.security.revoke(h.device.id,h.principal);
    h.adapter.read=async()=>{h.calls.push('ignored-abort');return new Promise(resolve=>{release=resolve;});};
    const started=performance.now();await h.worker.runOne();const elapsed=performance.now()-started;
    assert(elapsed>=2900&&elapsed<4500);assert.equal(h.worker.unsettledOperations,1);
    h.advance();assert.equal(await h.worker.runOne(),false);assert.deepEqual(h.calls,['ignored-abort']);
    release({id:h.device.idpClientId!,clientId:h.device.clientId,enabled:true});await new Promise(resolve=>setImmediate(resolve));
    assert.equal(h.worker.unsettledOperations,0);assert.equal(cleanupJob(h.store,h.device.id)?.phase,'verify_binding');
  }finally{clearInterval(keepAlive);await h.close();}
});

test('only explicit undefined is absence and a verified disappearance still records retirement intent', async () => {
  for(const malformed of [null,false,0,'']){
    const h=fixture();
    try{
      h.security.revoke(h.device.id,h.principal);await h.worker.runOne();
      h.adapter.read=async()=>malformed as unknown as IdentityClient;
      await h.worker.runOne();assert.equal(cleanupJob(h.store,h.device.id)?.state,'pending');
      assert.equal(cleanupJob(h.store,h.device.id)?.lastError,'invalid_response');assert(!h.calls.includes('retire'));
    }finally{await h.close();}
  }
  const h=fixture();
  try{
    h.security.revoke(h.device.id,h.principal);await h.worker.runOne();h.clients.delete(h.device.idpClientId!);
    await h.worker.runOne();assert.equal(cleanupJob(h.store,h.device.id)?.phase,'retire');
    assert.equal(cleanupJob(h.store,h.device.id)?.state,'pending');await drain(h.worker,h.store,h.device.id);
    assert.equal(cleanupJob(h.store,h.device.id)?.state,'complete');
  }finally{await h.close();}
});

test('SQLite reopen reconciles lost disable and retirement responses without repeating either successful mutation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-cleanup-')), db = join(root, 'agency.sqlite');
  const h = fixture(true, db); let store = h.store, worker = h.worker;
  const clients = h.clients; let disable = 0, retire = 0;
  const adapter: DeviceRetirementAdapter = { issuer,
    async read(target) { return clients.get(target.idpClientId); },
    async disable(target) { disable++; clients.get(target.idpClientId)!.enabled = false; throw Error('Lost disable response'); },
    async retire(target) { retire++; clients.delete(target.idpClientId); throw Error('Lost retirement response'); },
  };
  const reopen = async () => {
    await worker.stop(); store.close(); store = new Store(db);
    worker = new DeviceCleanupWorker(store, adapter, () => agencyIdentity(store), () => (cleanupJob(store, h.device.id)?.nextAttemptAt ?? Date.now()) + 1);
  };
  try {
    await worker.stop(); worker = new DeviceCleanupWorker(store, adapter, () => agencyIdentity(store), () => Date.now() + 1000);
    h.security.revoke(h.device.id, h.principal); await worker.runOne(); await worker.runOne();
    assert.equal(cleanupJob(store, h.device.id)?.phase, 'disable'); assert.equal(disable, 1);
    await reopen(); await worker.runOne(); assert.equal(cleanupJob(store, h.device.id)?.phase, 'retire');
    await worker.runOne(); assert.equal(cleanupJob(store, h.device.id)?.phase, 'retire'); assert.equal(retire, 1);
    await reopen(); await drain(worker, store, h.device.id);
    assert.equal(cleanupJob(store, h.device.id)?.state, 'complete'); assert.equal(disable, 1); assert.equal(retire, 1);
    assert.equal(clients.get(h.unrelated)?.enabled, true);
  } finally {
    await worker.stop(); store.close();
    const target = resolve(root); assert.equal(dirname(target), resolve(tmpdir())); assert.match(basename(target), /^polyloquy-cleanup-/);
    rmSync(target, { recursive: true, force: true });
  }
});
