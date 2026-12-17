// Private to the offline rehearsal. No production keys, tokens or endpoints.
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, readSync,
  writeFileSync, writeSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { stackClient } from './stack-api.mjs';

const root = '/run/pqlive/', sealed = '/var/lib/pq-reboot.sealed';
const read = path => readFileSync(path, 'utf8');
const create = (path, data) => writeFileSync(path, data, { mode: 0o600, flag: 'wx' });
let stage = 'guard';

export async function historyDigest(send, device, record) {
  const { room, thread, task, interrupted } = record;
  const snapshot = await send('/state?protocolVersion=1&view=native-v1&roomId=' + room + '&threadId=' + thread, device);
  const tasks = [];
  for (const id of [task, interrupted.task]) tasks.push(await send('/rooms/' + room + '/tasks/' + id, device));
  assert.deepEqual(tasks.map(t => t.state), ['completed', 'interrupted']);
  const page = await send('/events/replay?protocolVersion=1&roomId=' + room + '&after=0&limit=500', device);
  assert.ok(!page.hasMore && page.events.length === record.delivered + 1 &&
    page.events[0].id === record.cursor && page.events.at(-1).id === record.last);
  const state = ['runs', 'jobs', 'messages', 'usage', 'artifacts', 'agents', 'approvals'].map(k => {
    assert.ok(Array.isArray(snapshot[k]));
    return snapshot[k];
  });
  return createHash('sha256').update(JSON.stringify([tasks, state, page.events])).digest('hex');
}

// The only key lives on a dedicated snapshot-only virtual drive across a
// guest reboot. The ciphertext in the stopped root overlay is disposable.
export function seal(key, binding, payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function unseal(key, binding, packet, currentBoot) {
  assert.ok(packet.length > 28 && packet.length <= 65536 && key.some(Boolean));
  const cipher = createDecipheriv('aes-256-gcm', key, packet.subarray(0, 12));
  cipher.setAAD(Buffer.from(binding));
  cipher.setAuthTag(packet.subarray(12, 28));
  const data = JSON.parse(Buffer.concat([cipher.update(packet.subarray(28)), cipher.final()]).toString());
  assert.ok(data.boot && data.boot !== currentBoot);
  return data;
}

function exchange(mode, disk, revision, volume) {
  assert.ok(process.getuid() === 0 && /^(seal|open)$/.test(mode) && /^\/dev\/vd[a-z]$/.test(disk));
  assert.ok(/^[0-9a-f]{40}$/.test(revision) && /^[0-9a-f]{64}$/.test(volume));
  assert.ok(lstatSync(disk).isBlockDevice() &&
    read('/sys/block/' + disk.slice(5) + '/serial').trim() === 'PQ-REBOOT-KEY');
  const boot = read('/proc/sys/kernel/random/boot_id').trim();
  const binding = revision + ':' + volume;
  const fd = openSync(disk, mode === 'seal' ? 'r+' : 'r');
  try {
    const sector = Buffer.alloc(512);
    assert.equal(readSync(fd, sector, 0, sector.length, 0), sector.length);
    if (mode === 'seal') {
      assert.ok(!sector.some(Boolean));
      const key = randomBytes(32);
      const client = read(0);
      assert.ok(client.length > 0 && client.length < 32768);
      const packet = seal(key, binding, { boot, client, provider: read(root + 'provider.env'),
        runtime: read(root + 'runtime.env') });
      create(sealed, packet);
      key.copy(sector);
      assert.equal(writeSync(fd, sector, 0, sector.length, 0), sector.length);
      fsyncSync(fd);
    } else {
      const data = unseal(sector.subarray(0, 32), binding, readFileSync(sealed), boot);
      create(root + 'provider.env', data.provider);
      create(root + 'runtime.env', data.runtime);
      create(root + 'reopen.json', data.client);
    }
  } finally {
    closeSync(fd);
  }
}

async function resume() {
  assert.ok(userInfo().username === 'pqclient' && process.env.NODE_EXTRA_CA_CERTS === root + 'issuer.crt' &&
    !process.env.NODE_TLS_REJECT_UNAUTHORIZED);
  for (const dir of ['/var/lib/polyloquy', root + 'operator']) {
    assert.throws(() => readdirSync(dir), { code: 'EACCES' });
  }
  const { issuer, first, second, active, revoked, session, record, digest } =
    JSON.parse(read(root + 'client/reopen.json'));
  assert.match(issuer, /^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[a-f0-9-]{36}$/);
  assert.ok(first !== second && session.issuer === issuer && session.deviceId === record.active);
  async function refresh(clientId, token) {
    const response = await fetch(issuer + '/protocol/openid-connect/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
      body: new URLSearchParams({ client_id: clientId, grant_type: 'refresh_token', refresh_token: token }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(result.access_token && result.refresh_token && result.refresh_token !== token);
    return { token: result.access_token };
  }
  const { send } = stackClient('https://127.0.0.1:8443', readFileSync(root + 'nginx/agency.crt'));
  stage = 'active-refresh';
  const device = await refresh(second, active);
  device.session = await send('/session', device);
  assert.deepEqual(device.session, session);
  assert.ok((await send('/health', device)).scheduler);
  stage = 'revoked-refresh';
  await send('/session', await refresh(first, revoked), { expect: 401 });
  const { items } = await send('/devices', device);
  assert.ok(items.length === 2 && items.find(d => d.id === record.active)?.state === 'active' &&
    items.find(d => d.id === record.revoked)?.state === 'revoked');
  console.log('PQ-STACK-ROTATED-AND-DENIED');
  stage = 'history';
  const actual = await historyDigest(send, device, record);
  assert.equal(actual, digest);
  console.log('PQ-STACK-REOPENED ' + actual);
}

if (import.meta.main) {
  try {
    assert.ok(process.platform === 'linux' && readdirSync('/sys/class/net').join() === 'lo' &&
      lstatSync(root + 'guest').uid === 0 && read(root + 'guest').trim() === 'PQ-DISPOSABLE-1215');
    if (process.argv[2] === 'client') await resume();
    else exchange(...process.argv.slice(2));
  } catch {
    console.error('PQ-STACK-FAILED reopen', stage);
    process.exitCode = 1;
  }
}
