// Offline controls for the connected Windows lab. No real credentials or IdP.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AgencySecurity, bootstrapOwner, enrollOperatorDevice } from '../dist/server/security.js';
import { Store } from '../dist/server/storage.js';
import { drainBoundPair, providerState } from '../scripts/support/connected-retirement.mjs';
import { faultBridge } from '../scripts/linux-rehearsal/check-flutter-queue.mjs';

test('relay correlates two native authorization digests without confusing an unknown or missing grant', async () => {
  const host = '127.0.0.1';
  const server = createServer((_req, res) => res.writeHead(401).end());
  server.listen(0, host);
  await once(server, 'listening');
  let bridge;
  const gate = Promise.withResolvers();
  try {
    const auth = ['Bearer ' + randomUUID(), 'Bearer ' + randomUUID()];
    const clients = auth.map(token => ({
      fingerprint: createHash('sha256').update(JSON.stringify(token)).digest('hex'),
    }));
    const seen = [];
    bridge = await faultBridge(new URL('http://' + host + ':' + server.address().port), clients,
      (index, method, path, reply) => {
        seen.push([index, method, path, reply.statusCode]);
        if (index === 1) return gate.promise;
      });
    const read = authorization => fetch(new URL('/api/state', bridge.endpoint), {
      headers: authorization ? { authorization } : {}, signal: AbortSignal.timeout(3000),
    }).then(r => r.status);
    const waiting = read(auth[1]);
    assert.equal(await read(auth[0]), 401);
    assert.equal(await read('Bearer unrelated'), 401);
    assert.equal(await read(), 401);
    gate.resolve();
    assert.equal(await waiting, 401);
    assert.deepEqual(seen.sort(), [-1, -1, 0, 1].map(i => [i, 'GET', '/api/state', 401]));
    assert.equal(bridge.writes, 0);
  } finally {
    gate.resolve();
    await bridge?.close();
    server.close();
    server.closeAllConnections();
  }
});

function labPair(t) {
  const root = mkdtempSync(join(tmpdir(), 'pq-issuer-check-'));
  t.after(() => rmSync(root, { recursive: true, maxRetries: 3 }));
  const db = join(root, 'test.sqlite');
  const realm = 'polyloquy-e1-' + randomUUID();
  const issuer = 'https://127.0.0.1:18181/realms/' + realm, subject = randomUUID();
  const clients = [0, 1].map(() => ({ clientId: 'polyloquy-device-' + randomUUID(), idpClientId: randomUUID() }));
  const lab = { issuer, subject, clients };
  const store = new Store(db);
  let registrations;
  try {
    const identity = bootstrapOwner(store, { issuer, subject });
    registrations = clients.map((client, i) => enrollOperatorDevice(store, { ...client, label: 'Test ' + i }));
    const security = new AgencySecurity(store, { issuer, audience: 'test', introspectionClientId: 'test',
      introspectionSecret: randomUUID() });
    const owner = { deviceId: registrations[0].id, identity,
      claims: { sub: subject, azp: clients[0].clientId, exp: Math.floor(Date.now() / 1000) + 300 } };
    for (const d of [...registrations].reverse()) security.revoke(d.id, owner);
  } finally { store.close(); }
  const state = new Map(clients.map(c => [c.idpClientId, { id: c.idpClientId, clientId: c.clientId, enabled: true }]));
  const writes = [];
  const adapter = {
    issuer,
    async read(d) { return state.get(d.idpClientId); },
    async disable(d) { writes.push('disable'); state.get(d.idpClientId).enabled = false; },
    async retire(d) {
      assert.equal(state.get(d.idpClientId)?.enabled, false);
      writes.push('retire');
      state.delete(d.idpClientId);
    },
  };
  return { db, realm, lab, registrations, adapter, writes, state };
}

function inspect(db, completed, ok) {
  const script = `
import pathlib, runpy, sqlite3, sys
from contextlib import closing
check = runpy.run_path("scripts/linux-rehearsal/audit-live-revocation.py")["check_retirements"]
with closing(sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=ro", uri=True)) as db:
    try:
        check(db, sys.argv[2]=="true")
    except ValueError:
        print("rejected")
    else:
        print("verified")`;
  const result = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-S', '-B', '-c', script, db, String(completed)], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.trim(), ok ? 'verified' : 'rejected');
}

test('two local tombstones advance through all four phases and require independent durable evidence', async t => {
  const { db, lab, registrations, adapter, writes, state } = labPair(t);
  inspect(db, false, true);
  inspect(db, true, false);
  await drainBoundPair(db, lab, registrations, adapter);
  assert.equal(state.size, 0);
  assert.deepEqual(writes.sort(), ['disable', 'disable', 'retire', 'retire']);
  inspect(db, true, true);
  inspect(db, false, false);
  await assert.rejects(drainBoundPair(db, lab, registrations, adapter));
  assert.equal(writes.length, 4);
  const sql = new DatabaseSync(db);
  try {
    sql.exec("DELETE FROM events WHERE id=(SELECT min(id) FROM events WHERE type='security.idp_cleanup_progress')");
  } finally { sql.close(); }
  inspect(db, true, false);
});

test('refuse a changed identity, swapped registration, wrong issuer or extra device before any mutation', async t => {
  const { db, lab, registrations, adapter, writes } = labPair(t);
  for (const altered of [{ ...lab, subject: randomUUID() }, { ...lab, clients: [...lab.clients].reverse() },
    { ...lab, issuer: 'https://example.invalid' }, { ...lab, clients: [lab.clients[0], lab.clients[0]] }]) {
    await assert.rejects(drainBoundPair(db, altered, registrations, adapter));
  }
  const store = new Store(db);
  try {
    enrollOperatorDevice(store, { clientId: 'polyloquy-device-' + randomUUID(),
      idpClientId: randomUUID(), label: 'Unexpected registration' });
  } finally { store.close(); }
  await assert.rejects(drainBoundPair(db, lab, registrations, adapter));
  assert.deepEqual(writes, []);
});

test('provider evidence needs both session counts, matching HTTP and SQL registration reads and a live realm', async t => {
  const { lab, realm } = labPair(t);
  let present = true;
  const config = {
    realm, cluster: { running: true, source: 'fixture', current: 'fixture', sql: (_, query) => {
      const d = lab.clients.find(c => query.includes(c.clientId) && query.includes(c.idpClientId));
      assert.ok(d);
      return present ? d.clientId + '|' + d.idpClientId + '|t' : '';
    } },
    forms: { admin: async path => present ? lab.clients.filter(c => path.endsWith(c.clientId))
      .map(c => ({ id: c.idpClientId, clientId: c.clientId, enabled: true })) : [] },
    postgres: { clientSessionCounts: async ids => ids.map(clientId => ({ clientId, sessions: Number(present) })),
      inspect: async () => ({ realmRows: 1 }) },
  };
  assert.deepEqual((await providerState(config, lab, true)).sessions, [1, 1]);
  await assert.rejects(providerState({ ...config, forms: { admin: async () => [] } }, lab, true));
  present = false;
  assert.equal((await providerState(config, lab, false)).installations, 0);
  await assert.rejects(providerState({ ...config, cluster: { ...config.cluster, sql: () => 'replacement' } }, lab, false));
  config.postgres.inspect = async () => ({ realmRows: 0 });
  await assert.rejects(providerState(config, lab, false));
});

// Run both CLI entry points through fixture validation. An untrusted manifest
// must fail before compiling Dart, creating a cluster or contacting any issuer.
if (process.platform === 'win32') {
  test('connected issuer profiles reject an unpinned Windows runtime before startup', t => {
    const root = mkdtempSync(join(tmpdir(), 'pq-refuse-'));
    t.after(() => rmSync(root, { recursive: true, maxRetries: 3 }));
    const fixture = join(root, 'docs/local/keycloak-postgres-runtime-' + randomUUID());
    mkdirSync(join(fixture, 'database/pgsql/bin'), { recursive: true });
    // This empty file is only for the postgresLab realpath check.
    writeFileSync(join(fixture, 'database/pgsql/bin/psql.exe'), '');
    const put = (name, data) => writeFileSync(join(fixture, name), JSON.stringify(data));
    put('process.json', { transport: 'https', bind: '127.0.0.1', port: 18181,
      postgresStarted: true, postgresStopped: true, finishedAt: new Date().toISOString() });
    put('bootstrap.json', { username: 'test', password: 'test', database: { mode: 'postgresql', version: '18.6',
      host: '127.0.0.1', port: 15432, name: 'polyloquy_identity_lab', username: 'polyloquy_identity',
      applicationName: 'polyloquy-keycloak-lab' } });
    put('postgres-credential.json', { password: 'a'.repeat(64) });
    put('verified-runtime.json', { files: {} });
    const before = readdirSync(fixture);
    for (const mode of ['foreground', 'timer']) {
      const flag = '--postgres-https-native-live' + (mode === 'timer' ? '-timer' : '');
      const run = spawnSync(process.execPath, [resolve('scripts/verify-keycloak.mjs'), flag, join(fixture, 'bootstrap.json')],
        { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 15000,
          env: { SystemRoot: process.env.SystemRoot, POLYLOQUY_RUNTIME_SHA256: '0'.repeat(64) } });
      assert.equal(run.status, 1);
      const { report } = JSON.parse(run.stdout.trim().split('\n').at(-1));
      const result = JSON.parse(readFileSync(report, 'utf8'));
      assert.equal(result.connectedReconnect, mode);
      assert.equal(result.result, 'FAIL');
      assert.equal(result.checks.length, 1);
      assert.equal(result.checks[0].status, 'FAIL');
      assert.match(result.checks[0].name, /^fresh isolated PostgreSQL/);
      assert.equal(result.recoveryCluster, undefined);
      assert.equal(result.cleanup, 'not attempted');
      assert.deepEqual(readdirSync(fixture), before);
    }
  });
}
