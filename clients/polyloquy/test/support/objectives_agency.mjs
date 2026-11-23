// Independent SQLite and HTTP observations for the native A2 search and objectives interop test.
// Synthetic installation setup and bearer tokens travel only over private pipes.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {exportNativeSetup} from '../../../../scripts/export-native-setup.mjs';
import {claimUrl, enrollmentHttpFixture} from '../../../../tests/enrollment-http.fixture.ts';

async function run() {
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error('Private pipes required');
  const commands = createInterface({input: process.stdin, terminal: false});
  const input = commands[Symbol.asyncIterator]();
  let fixture;
  async function expectCommand(expected) {
    const frame = await input.next();
    if (frame.done || frame.value !== expected) throw Error('Unexpected A2 interop phase');
  }
  function emit(value) {
    process.stdout.write(JSON.stringify(value) + '\n');
  }
  try {
    await expectCommand('prepare');
    fixture = await enrollmentHttpFixture();
    const {api} = fixture;
    const origin = await api.app.listen({host: '127.0.0.1', port: 0});
    const invite = await fixture.invite();
    const claim = await api.app.inject({
      method: 'POST', url: claimUrl, headers: fixture.headers(invite.newToken), payload: invite.claim,
    });
    assert.equal(claim.statusCode, 200);
    assert.equal(claim.json().deviceId, invite.ready.deviceId);
    function device(deviceId, redirectUri, access) {
      const setup = exportNativeSetup(fixture.dbPath, {origin, deviceId, platform: 'windows', redirectUri}, {testLoopback: true});
      return {setup, access};
    }
    const owner = device(fixture.owner.id, 'http://127.0.0.1:49198/callback', invite.ownerToken);
    const peer = device(invite.ready.deviceId, 'http://127.0.0.1:49199/callback', invite.newToken);
    assert.notEqual(owner.setup.clientId, peer.setup.clientId);

    api.engine.start();
    emit({owner, peer});

    await expectCommand('wait-run');
    const deadline = Date.now() + 10000;
    let run;
    while (Date.now() < deadline) {
      const runs = api.store.list('runs');
      if (runs.length === 1 && runs[0].state === 'completed') {
        run = runs[0];
        break;
      }
      await delay(50);
    }
    assert.ok(run, 'Expected one completed run');
    assert.equal(run.invocations, 1);
    const responses = api.store.list('messages', {runId: run.id})
      .filter(message => message.origin === 'agent' && message.status === 'complete');
    assert.equal(responses.length, 1);
    const [agentMsg] = responses;
    assert.ok(agentMsg.id && agentMsg.content);

    const otherRoom = api.store.list('rooms').find(room => room.id !== run.roomId);
    assert.ok(otherRoom, 'Expected second isolation room');
    const [otherThread] = api.store.list('threads', {roomId: otherRoom.id});
    assert.ok(otherThread, 'Expected thread in second room');
    const foreignMessageId = randomUUID();
    api.store.put('messages', {
      id: foreignMessageId,
      roomId: otherRoom.id,
      threadId: otherThread.id,
      origin: 'user',
      content: 'Foreign room CANARY-A2-ALPHA observation.',
      status: 'complete',
      createdAt: new Date().toISOString(),
    });

    emit({
      roomId: run.roomId,
      runId: run.id,
      messageId: agentMsg.id,
      foreignRoomId: otherRoom.id,
      foreignMessageId,
    });

    await expectCommand('verify');
    const objectives = api.store.list('objectives');
    assert.equal(objectives.length, 1);
    const [objective] = objectives;
    assert.equal(objective.roomId, run.roomId);
    assert.equal(objective.version, 3);
    assert.equal(objective.status, 'completed');
    assert.equal(objective.links.length, 2);
    assert.equal(api.store.list('runs').length, 1);
    assert.equal(api.store.list('jobs').length, 1);
    assert.equal(api.store.list('usage').length, 1);

    const rawAuditRows = api.store.db.prepare(
      "SELECT data FROM events WHERE type='security.command_result'",
    ).all();
    const rawAuditText = JSON.stringify(rawAuditRows);
    assert.ok(!rawAuditText.includes(invite.ownerToken));
    assert.ok(!rawAuditText.includes(invite.newToken));
    const commands = rawAuditRows.map(row => JSON.parse(row.data));
    const objectiveCreates = commands.filter(entry =>
      entry.method === 'POST' &&
      entry.route === '/api/rooms/:roomId/objectives' &&
      entry.statusCode === 201);
    assert.equal(objectiveCreates.length, 2);
    assert.deepEqual(
      objectiveCreates.map(entry => entry.deviceId),
      [fixture.owner.id, fixture.owner.id],
    );
    const objectiveUpdates = commands.filter(entry =>
      entry.method === 'PATCH' &&
      entry.route === '/api/rooms/:roomId/objectives/:id');
    assert.deepEqual(
      objectiveUpdates
        .filter(entry => entry.statusCode === 200)
        .map(entry => entry.deviceId),
      [invite.ready.deviceId, fixture.owner.id],
    );
    assert.deepEqual(
      objectiveUpdates
        .filter(entry => entry.statusCode === 409)
        .map(entry => entry.deviceId),
      [fixture.owner.id],
    );

    emit({objectives: 1, version: 3, runs: 1, jobs: 1, audited: true});
  } finally {
    commands.close();
    process.stdin.destroy();
    if (fixture) await fixture.close();
  }
}

run().catch(error => {
  const line = error?.stack?.match(/objectives_agency\.mjs:(\d+):\d+/)?.[1];
  process.stderr.write('Native agency test fixture failed at line ' + (line ?? 'unknown') + '.\n');
  process.exitCode = 1;
});
