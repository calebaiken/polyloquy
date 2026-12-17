// Exercise exactly the HTTPS client used inside the Debian guest, with a synthetic issuer.
// Run from the compiled checkout or an extracted release with production dependencies installed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy } from '../support/loopback-proxy.mjs';
import { stackClient } from './stack-api.mjs';

const [nginx, ...extra] = process.argv.slice(2);
assert.ok(nginx && isAbsolute(nginx) && !extra.length, 'Supply an absolute path to the verified nginx binary');

function inspect(source, record) {
  const db = new DatabaseSync(join(source, 'forum.sqlite'), { readOnly: true });
  try {
    db.exec('BEGIN');
    const only = table => {
      const rows = db.prepare('SELECT data FROM ' + table).all();
      assert.equal(rows.length, 1);
      return JSON.parse(rows[0].data);
    };
    const task = only('agent_tasks'), run = only('runs'), job = only('jobs');
    assert.equal(task.id, record.task);
    assert.equal(task.responseCommunicationId, record.result);
    assert.equal(task.communicationId, record.sent);
    assert.equal(run.id, record.run);
    assert.equal(run.state, 'completed');
    assert.equal(run.invocations, 1);
    assert.equal(job.attempts, 1);
    for (const row of [task, job, only('usage'), only('artifacts')]) assert.equal(row.runId, run.id);
    const events = db.prepare('SELECT id FROM events WHERE room_id=? ORDER BY id').all(record.room);
    assert.equal(record.cursor, events[0].id);
    assert.equal(record.last, events.at(-1).id);
    assert.equal(record.delivered, events.length - 1);
    const grants = db.prepare('SELECT id, data FROM security_devices').all();
    assert.equal(grants.length, 2);
    for (const state of ['active', 'revoked']) {
      assert.equal(JSON.parse(grants.find(g => g.id === record[state]).data).state, state);
    }
  } finally { db.close(); }
}

async function exercise({ root, source, env, certificate, enroll, start, stop, active, stopIssuer }) {
  const a = await enroll(source), b = await enroll(source);
  const backend = new URL(await start(source)), ca = readFileSync(certificate('agency').cert);
  const { origin, close } = await startTestProxy({ root, env, nginx, backend, ca });
  try {
    const api = stackClient(origin, ca);
    await api.probe();
    for (const device of [a, b]) {
      device.session = await api.send('/session', device);
      assert.equal(device.session.deviceId, device.id);
      assert.equal((await api.send('/health', device)).scheduler, true);
    }
    const stages = [];
    const { record } = await api.exercise(a, b, async () => {
      await stop();
      assert.equal(await start(source, Number(backend.port)), backend.origin);
    }, name => stages.push(name));
    assert.deepEqual(stages, ['PASSIVE', 'WORK-COMPLETE', 'RETRIED', 'STREAM']);
    assert.ok(active(a) && active(b));
    await stopIssuer();
    await api.send('/session', b, { expect: 401 });
    inspect(source, record);
    return { scope: 'Loopback nginx and compiled agency with synthetic issuer', platform: process.platform,
      invocations: 1, replayedEvents: record.delivered, localRevocations: 1, issuerOffline: 401 };
  } finally { await close(); }
}

console.log(JSON.stringify(await withTestAgency(exercise)));
