// Exercise the Debian HTTPS client with a synthetic issuer or the Windows Keycloak lab.
// Run from the compiled checkout or an extracted release with production dependencies installed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy } from '../support/loopback-proxy.mjs';
import { stackClient } from './stack-api.mjs';

async function inspect(source, record, root, env, audit) {
  const db = new DatabaseSync(join(source, 'forum.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const rows = table => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(r => JSON.parse(r.data));
    const tasks = rows('agent_tasks'), runs = rows('runs'), jobs = rows('jobs'), usage = rows('usage');
    for (const list of [tasks, runs, jobs, usage]) assert.equal(list.length, 2);
    assert.deepEqual(tasks.map(t => t.id), [record.task, record.interrupted.task]);
    assert.deepEqual(tasks.map(t => t.communicationId), [record.sent, record.interrupted.sent]);
    assert.equal(tasks[0].responseCommunicationId, record.result);
    assert.ok(!tasks[1].responseCommunicationId);
    assert.deepEqual(rows('communications').map(c => c.id), [record.sent, record.result, record.interrupted.sent]);
    assert.deepEqual(rows('artifacts').map(a => a.runId), [record.run]);
    assert.deepEqual(runs.map(r => r.id), [record.run, record.interrupted.run]);
    assert.deepEqual(runs.map(r => r.state), ['completed', 'interrupted']);
    for (const [i, run] of runs.entries()) {
      assert.equal(run.invocations, 1);
      assert.equal(jobs[i].attempts, 1);
      assert.equal(usage[i].estimated, i === 1);
      assert.equal(usage[i].costUsd, run.spentUsd);
      for (const row of [tasks[i], jobs[i], usage[i]]) assert.equal(row.runId, run.id);
    }
    const events = db.prepare('SELECT id FROM events WHERE room_id=? ORDER BY id').all(record.room);
    assert.equal(record.cursor, events[0].id);
    assert.equal(record.last, events.at(-1).id);
    assert.equal(record.delivered, events.length - 1);
    const grants = db.prepare('SELECT id, data FROM security_devices').all();
    assert.equal(grants.length, 2);
    for (const state of ['active', 'revoked']) {
      assert.equal(JSON.parse(grants.find(g => g.id === record[state]).data).state, state);
    }
    db.exec('COMMIT');
    if (audit) {
      // Keep both the snapshot and the cold reader's copies inside the protected lab.
      const target = join(root, 'snapshot.sqlite');
      await backup(db, target);
      const script = fileURLToPath(new URL('./check-stack-snapshot.py', import.meta.url));
      const output = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
        ['-I', '-S', '-B', script, target, audit, process.execPath], { windowsHide: true, timeout: 50000,
          env: { ...env, TMPDIR: root, TMP: root, TEMP: root }, input: JSON.stringify(record), encoding: 'utf8' });
      return JSON.parse(output);
    }
  } finally { db.close(); }
}

async function exercise({ root, source, env, certificate, enroll, start, stop, active, stopIssuer },
  nginx, audit, keycloak) {
  const devices = keycloak ? [] : [await enroll(source), await enroll(source)];
  const backend = new URL(await start(source)), ca = readFileSync(certificate('agency').cert);
  const { origin, close } = await startTestProxy({ root, env, nginx, backend, ca });
  try {
    const stages = [];
    const mark = name => stages.push(name);
    async function restart() {
      await stop();
      assert.equal(await start(source, Number(backend.port)), backend.origin);
    }
    async function interrupt() {
      // A positive streaming write proves the provider started. Never pass a
      // test solely because a timer expired or the scheduler reserved a job.
      const db = new DatabaseSync(join(source, 'forum.sqlite'), { readOnly: true });
      try {
        const streaming = db.prepare(`SELECT count(*) AS n FROM messages
          WHERE json_extract(data,'$.status')='streaming' AND length(json_extract(data,'$.content'))>0`);
        const deadline = performance.now() + 5000;
        while (streaming.get().n !== 1) {
          assert.ok(performance.now() < deadline, 'Missed the streaming write');
          await delay(5);
        }
      } finally { db.close(); }
      await restart();
    }
    let record;
    const expected = ['PASSIVE', 'WORK-COMPLETE', 'RETRIED', 'IN-FLIGHT', 'INTERRUPTED', 'STREAM'];
    if (keycloak) {
      const { exerciseKeycloak } = await import('./guest-stack.mjs');
      record = await exerciseKeycloak({ ...keycloak, origin, ca, mark, restart, interrupt });
      assert.deepEqual(stages, ['PROXY-CHECKED', 'MFA-TWO', ...expected, 'REVOKED', 'FAIL-CLOSED']);
    } else {
      const api = stackClient(origin, ca);
      await api.probe();
      for (const device of devices) {
        device.session = await api.send('/session', device);
        assert.equal(device.session.deviceId, device.id);
        assert.equal((await api.send('/health', device)).scheduler, true);
      }
      const [a, b] = devices;
      ({ record } = await api.exercise(a, b, { restart, interrupt, mark }));
      assert.deepEqual(stages, expected);
      assert.ok(active(a) && active(b));
      await stopIssuer();
      await api.send('/session', b, { expect: 401 });
    }
    const independent = await inspect(source, record, root, env, audit);
    return { issuer: keycloak ? 'Keycloak' : 'synthetic', platform: process.platform, stages,
      invocations: 2, completed: 1, interrupted: 1, replayedEvents: record.delivered,
      localRevocations: 1, issuerOffline: 401, independent };
  } finally { await close(); }
}

export async function keycloakInstallations({ cluster, issuer, realm, redirect, forms, first }) {
  assert.match(realm, /^polyloquy-e1-[a-f0-9-]{36}$/);
  assert.equal(issuer, 'https://127.0.0.1:18181/realms/' + realm);
  const nginx = process.env.POLYLOQUY_TEST_NGINX;
  assert.ok(process.platform === 'win32' && cluster.running && isAbsolute(nginx));
  const nginxSha256 = createHash('sha256').update(readFileSync(nginx)).digest('hex');
  assert.equal(nginxSha256, '74889462ac1791524003f914dcc1a21c6aa257f32879417d556723a100ed0d01');
  const { installationClient } = await import('../keycloak-profile.mjs');
  const second = 'polyloquy-device-' + randomUUID(), path = 'realms/' + realm + '/clients';
  await forms.admin(path, 'POST', installationClient(second, redirect));
  const matches = await forms.admin(path + '?clientId=' + second);
  assert.ok(matches.length === 1 && matches[0].clientId === second && matches[0].enabled);
  const lab = { issuer, subject: forms.ownerId, secret: forms.apiSecret, cert: join(cluster.folder, 'issuer.crt'),
    clients: [{ clientId: first, idpClientId: forms.clientInternalId }, { clientId: second, idpClientId: matches[0].id }] };
  return { lab, nginx, nginxSha256, second };
}

export async function verifyWindowsStack(config) {
  const { cluster, issuer, first, forms, report } = config;
  const { lab, nginx, nginxSha256, second } = await keycloakInstallations(config);
  const result = await withTestAgency(fixture => exercise(fixture, nginx, 'keycloak', {
    issuer, first, second, forms, report, outage: cluster.stopIdentity,
    reconnect: () => cluster.startIdentity(cluster.source),
  }), lab);
  return { ...result, nginxSha256 };
}

if (import.meta.main) {
  const [nginx, ...extra] = process.argv.slice(2);
  const audit = extra.length === 1 && extra[0] === '--audit';
  assert.ok(nginx && isAbsolute(nginx) && (!extra.length || audit),
    'Supply an absolute path to the verified nginx binary and optionally --audit');
  const result = await withTestAgency(fixture => exercise(fixture, nginx, audit && 'synthetic'));
  console.log(JSON.stringify(result));
}
