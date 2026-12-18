// Exercise the same queue contracts on Windows before booting the full offline guest.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withTestAgency } from '../support/oidc-agency.mjs';
import { startTestProxy } from '../support/loopback-proxy.mjs';
import { stackClient } from './stack-api.mjs';
import { setup, submit, reconnect, retry } from './queue-client.mjs';

export async function drain(source, turn) {
  const db = new DatabaseSync(join(source, 'forum.sqlite'), { readOnly: true });
  try {
    const counts = db.prepare(`SELECT (SELECT max(id) FROM events) AS cursor, count(*) AS total,
      sum(json_extract(data,'$.state')='running') AS running,
      sum(json_extract(data,'$.state')='queued') AS queued,
      sum(json_extract(data,'$.state')='completed') AS done FROM agent_tasks`);
    const initial = counts.get();
    assert.deepEqual([initial.total, initial.running, initial.queued, initial.done],
      [turn * 8, 4, 4, (turn - 1) * 8]);
    const started = performance.now();
    for (;;) {
      await delay(100);
      const now = counts.get();
      assert.ok(performance.now() - started < 30000 && now.total === turn * 8 && now.running <= 4);
      if (now.done === turn * 8) return { first: initial.cursor, last: now.cursor };
    }
  } finally { db.close(); }
}

async function exercise({ root, source, env, certificate, enroll, start, stop }, nginx) {
  const devices = [await enroll(source), await enroll(source)];
  const backend = new URL(await start(source));
  const ca = readFileSync(certificate('agency').cert);
  const { origin, close } = await startTestProxy({ root, env, nginx, backend, ca });
  try {
    const { send } = stackClient(origin, ca);
    for (const device of devices) device.session = await send('/session', device);
    const { scope, record } = await setup(send, ...devices);
    const requests = devices.map(device => (path, options) => send(path, device, options));
    const cursors = devices.map(() => ({ cursor: record.cursor }));
    const rounds = [];
    for (let turn = 1; turn <= 4; turn++) {
      const batch = await submit(requests[(turn - 1) % 2], scope, turn);
      const interval = await drain(source, turn);
      if (turn === 2) {
        await stop();
        assert.equal(await start(source, Number(backend.port)), backend.origin);
      }
      const reads = await Promise.all(requests.map((request, i) => reconnect(request, scope, cursors[i], turn)));
      assert.deepEqual(reads[0], reads[1]);
      assert.equal(reads[0].head, interval.last);
      await retry(requests[turn % 2], scope, batch);
      rounds.push({ ...interval, reads });
      console.error('Verified HTTPS queue round', turn);
    }
    return await auditSnapshot({ root, source, env }, record, rounds);
  } finally { await close(); }
}

export async function auditSnapshot({ root, source, env }, record, rounds, flutter = false) {
  const db = new DatabaseSync(join(source, 'forum.sqlite'), { readOnly: true });
  const target = join(root, 'snapshot.sqlite');
  try { await backup(db, target); } finally { db.close(); }
  const script = fileURLToPath(new URL('./audit-queue.py', import.meta.url));
  const result = execFileSync('python', ['-I', '-S', '-B', script, flutter ? '--flutter' : '--windows', target], {
    env: { ...env, TMPDIR: root, TMP: root, TEMP: root }, windowsHide: true, encoding: 'utf8',
    input: JSON.stringify({ record, rounds }), timeout: 40000,
  });
  return { issuer: 'synthetic', ...JSON.parse(result) };
}

export function verifyProxy(nginx) {
  assert.ok(process.platform === 'win32' && isAbsolute(nginx));
  assert.equal(createHash('sha256').update(readFileSync(nginx)).digest('hex'),
    '74889462ac1791524003f914dcc1a21c6aa257f32879417d556723a100ed0d01');
}

if (import.meta.main) {
  const [nginx] = process.argv.slice(2);
  verifyProxy(nginx);
  console.log(JSON.stringify(await withTestAgency(fixture => exercise(fixture, nginx))));
}
