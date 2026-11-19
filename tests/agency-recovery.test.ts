import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import type { AgencyIdentity, DeviceGrant } from '../server/security.js';
import type { Agent, AgentCommunication, AgentDelivery, ReplayPage, Room, Thread } from '../shared/types.js';
import { claimUrl, enrollmentHttpFixture } from './enrollment-http.fixture.js';

function digest(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function operator(dataDir: string, command: string, input: object, inputDir: string, expectedExit: number) {
  const file = join(inputDir, `${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(input), { flag: 'wx', mode: 0o600 });
  const env: NodeJS.ProcessEnv = { FORUM_DATA_DIR: dataDir, GOMAXPROCS: '2' };
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--import', 'tsx', 'server/operator.ts', command, file], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), env, encoding: 'utf8',
    windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, command);
  assert.equal(result.status, expectedExit, `${command} process exit`);
}

function recoveredMetadata(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const settings = db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get();
    const { identity } = JSON.parse(String(settings?.data)) as { identity: AgencyIdentity };
    const resets = Number(db.prepare("SELECT count(*) AS count FROM events WHERE type='security.epoch_reset'").get()?.count);
    const grants = db.prepare('SELECT data FROM security_devices ORDER BY id').all()
      .map(row => JSON.parse(String(row.data)) as DeviceGrant);
    return { identity, resets, grants };
  } finally {
    db.close();
  }
}

function request(origin: string, path: string, headers: Record<string, string>, method = 'GET', body?: object) {
  return fetch(origin + path, {
    method, headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  assert.equal(response.status, status, `${new URL(response.url).pathname} status`);
  return await response.json() as T;
}

test('restoring an online WAL backup preserves agency history and requires an explicit new device grant', async () => {
  const source = await enrollmentHttpFixture();
  try {
    const root = dirname(source.dbPath);
    const restoredDir = join(root, 'recovered-agency');
    mkdirSync(restoredDir);
    const restoredPath = join(restoredDir, 'forum.sqlite');
    const snapshot = join(root, 'online-backup.sqlite');
    const sourceOrigin = await source.api.app.listen({ host: '127.0.0.1', port: 0 });
    const ownerHeaders = source.headers(await source.token());
    const second = await source.invite();
    await json(await request(sourceOrigin, claimUrl, source.headers(second.newToken), 'POST', second.claim));

    // Keep the committed discussion and its delivered note in WAL frames through online backup.
    const db = source.api.store.db;
    db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
    const checkpointedMain = digest(source.dbPath);
    const room = await json<Room>(await request(sourceOrigin, '/api/rooms', ownerHeaders, 'POST',
      { name: 'Recovery discussion', context: 'context at backup' }), 201);
    const thread = await json<Thread>(await request(sourceOrigin, `/api/rooms/${room.id}/threads`, ownerHeaders, 'POST',
      { title: 'Findings before backup' }), 201);
    const recipient = await json<Agent>(await request(sourceOrigin, `/api/rooms/${room.id}/agents`, ownerHeaders, 'POST',
      { modelId: 'mock-alpha', label: 'Recovery reviewer' }), 201);
    const messageBody = 'The control observation was 42 counts. Preserve this result for the next discussion.';
    const communicationPath = `/api/rooms/${room.id}/communications`;
    const note = await json<AgentCommunication>(await request(sourceOrigin, communicationPath, ownerHeaders, 'POST',
      { requestKey: randomUUID(), threadId: thread.id, kind: 'note', body: messageBody,
        mentions: [{ kind: 'agent', agentId: recipient.id }] }), 201);
    assert.equal(note.body, messageBody);
    assert.deepEqual(note.sender, { kind: 'human' });
    assert.deepEqual([note.roomId, note.threadId, ...note.recipientAgentIds], [room.id, thread.id, recipient.id]);
    type Inbox = { items: { communication: AgentCommunication; deliveries: AgentDelivery[]; tasks: unknown[] }[] };
    const inboxPath = `${communicationPath}?direction=inbox&agentId=${recipient.id}`;
    const savedInbox = await json<Inbox>(await request(sourceOrigin, inboxPath, ownerHeaders));
    assert.deepEqual(savedInbox.items.map(item => item.communication), [note]);
    const [delivery] = savedInbox.items[0]!.deliveries;
    assert.equal(savedInbox.items[0]!.deliveries.length, 1);
    assert.ok(delivery?.id);
    assert.deepEqual([delivery.communicationId, delivery.agentId, delivery.status], [note.id, recipient.id, 'delivered']);
    assert.deepEqual(savedInbox.items[0]!.tasks, []);
    const replayPath = `/api/events/replay?roomId=${room.id}&after=0`;
    const snapshotReplay = await json<ReplayPage>(await request(sourceOrigin, replayPath, ownerHeaders));
    assert.deepEqual(snapshotReplay.events.filter(event => event.type === 'communication.created').map(event => event.data), [note]);
    assert.deepEqual(snapshotReplay.events.filter(event => event.type === 'delivery.updated').map(event => event.data), [delivery]);
    assert.ok(statSync(source.dbPath + '-wal').size > 32);
    assert.equal(digest(source.dbPath), checkpointedMain);
    assert.ok(await backup(db, snapshot) > 0);
    const snapshotDigest = digest(snapshot);
    copyFileSync(snapshot, restoredPath, constants.COPYFILE_EXCL);

    const later = await json<Room>(await request(sourceOrigin, `/api/rooms/${room.id}`, ownerHeaders, 'PATCH',
      { context: 'source-only post-backup update' }));
    const sourceReplay = await json<ReplayPage>(await request(sourceOrigin, replayPath, ownerHeaders));
    const laterUpdates = sourceReplay.events.filter(event => event.id > snapshotReplay.nextCursor && event.type === 'room.updated');
    assert.deepEqual(laterUpdates.map(event => event.data), [later]);
    const guard = { expectedAgencyId: source.identity.id, expectedEpoch: source.identity.epoch, confirmRevokeAll: true };
    const before = recoveredMetadata(restoredPath);
    assert.deepEqual(before.identity, source.identity);
    assert.equal(before.resets, 0);
    assert.deepEqual(before.grants.map(grant => grant.state), ['active', 'active']);

    const absentDir = join(root, 'absent-agency');
    operator(absentDir, 'reset-epoch', guard, root, 1);
    assert.equal(existsSync(join(absentDir, 'forum.sqlite')), false);
    operator(restoredDir, 'reset-epoch', { ...guard, expectedAgencyId: randomUUID() }, root, 1);
    assert.deepEqual(recoveredMetadata(restoredPath), before);
    operator(restoredDir, 'reset-epoch', guard, root, 0);
    const reset = recoveredMetadata(restoredPath);
    assert.notEqual(reset.identity.epoch, source.identity.epoch);
    assert.deepEqual(reset.identity, { ...source.identity, epoch: reset.identity.epoch });
    assert.equal(reset.resets, 1);
    assert.deepEqual(reset.grants.map(grant => grant.id), before.grants.map(grant => grant.id));
    for (const grant of reset.grants) {
      assert.equal(grant.state, 'revoked');
      assert.equal(grant.idpCleanup, 'pending');
    }
    operator(restoredDir, 'reset-epoch', guard, root, 1);
    assert.deepEqual(recoveredMetadata(restoredPath), reset);

    const clientId = `polyloquy-device-${randomUUID()}`;
    operator(restoredDir, 'enroll-device', { clientId, label: 'Recovery installation' }, root, 0);
    const fresh = recoveredMetadata(restoredPath).grants.find(grant => grant.clientId === clientId);
    assert.ok(fresh);
    assert.equal(fresh.state, 'active');
    assert.equal(fresh.epoch, reset.identity.epoch);
    const restored = await createApp({ dbPath: restoredPath, workspaceRoot: join(restoredDir, 'tools'),
      startScheduler: false, oidc: source.oidc });
    try {
      const origin = await restored.app.listen({ host: '127.0.0.1', port: 0 });
      const freshHeaders = source.headers(await source.token({ azp: clientId }));
      const newBinding = { ...freshHeaders, 'x-polyloquy-epoch': reset.identity.epoch };
      for (const oldClientId of [source.owner.clientId, second.ready.clientId]) {
        const old = source.headers(await source.token({ azp: oldClientId }));
        await json(await request(origin, '/api/session', old), 401);
        await json(await request(origin, replayPath, { ...old, 'x-polyloquy-epoch': reset.identity.epoch }), 401);
      }
      const session = await json<{ id: string; epoch: string; deviceId: string; workspaceId: string }>(
        await request(origin, '/api/session', newBinding));
      assert.deepEqual([session.id, session.epoch, session.deviceId, session.workspaceId],
        [source.identity.id, reset.identity.epoch, fresh.id, source.identity.workspaceId]);
      const statePath = `/api/state?roomId=${room.id}`;
      await json(await request(origin, statePath, freshHeaders), 409);
      await json(await request(origin, replayPath, freshHeaders), 409);
      const state = await json<{ rooms: Room[]; threads: Thread[]; runs: unknown[]; usage: unknown[] }>(
        await request(origin, statePath, newBinding));
      assert.deepEqual(state.rooms, [room]);
      assert.deepEqual(state.threads, [thread]);
      assert.deepEqual(state.runs, []);
      assert.deepEqual(state.usage, []);
      const restoredInbox = await json<Inbox>(await request(origin, inboxPath, newBinding));
      assert.deepEqual(restoredInbox, savedInbox);
      const replay = await json<ReplayPage>(await request(origin, replayPath, newBinding));
      assert.deepEqual(replay.events, snapshotReplay.events);
      assert.equal(replay.nextCursor, snapshotReplay.nextCursor);
      assert.equal(replay.hasMore, false);

      const sourceSession = await json<{ epoch: string; deviceId: string }>(await request(sourceOrigin, '/api/session', ownerHeaders));
      assert.equal(sourceSession.epoch, source.identity.epoch);
      assert.equal(sourceSession.deviceId, source.owner.id);
      const liveState = await json<{ rooms: Room[] }>(await request(sourceOrigin, statePath, ownerHeaders));
      assert.deepEqual(liveState.rooms, [later]);
      await json(await request(sourceOrigin, '/api/session', freshHeaders), 401);
      assert.equal(digest(snapshot), snapshotDigest);
    } finally {
      await restored.app.close();
    }
  } finally {
    await source.close();
  }
});
