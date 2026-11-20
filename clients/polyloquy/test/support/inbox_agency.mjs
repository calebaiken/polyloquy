// Independent SQLite and HTTP observations for the native inbox test.
// Synthetic installation setup and bearer tokens travel only over private pipes.
import assert from 'node:assert/strict';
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
    if (frame.done || frame.value !== expected) throw Error('Unexpected inbox test phase');
  }
  function emit(value) {
    process.stdout.write(JSON.stringify(value) + '\n');
  }
  try {
    await expectCommand('prepare');
    fixture = await enrollmentHttpFixture();
    const {api} = fixture;
    let requests = 0;
    api.app.addHook('onRequest', (_, __, done) => { requests++; done(); });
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
    // Keep a real mock invocation in flight long enough to observe the disconnect boundary.
    const model = api.registry.get('mock-alpha');
    const {credentialConfigured, ...metadata} = model;
    const update = await api.app.inject({
      method: 'PUT', url: '/api/models/mock-alpha', headers: fixture.headers(invite.ownerToken),
      payload: {...metadata, latencyMs: 3500},
    });
    assert.equal(update.statusCode, 200);
    api.engine.start();
    emit({owner, peer});
    await expectCommand('delivered');
    assert.equal(api.store.list('runs').length, 0);
    assert.equal(api.store.list('agent_tasks').length, 0);
    assert.equal(api.store.list('communications').length, 1);
    emit({passive: true});
    await expectCommand('both-closed');
    const before = requests;
    const [task] = api.store.list('agent_tasks');
    assert.ok(task && ['queued', 'running'].includes(task.state));
    const deadline = Date.now() + 18000;
    let completed;
    while (Date.now() < deadline) {
      completed = api.store.get('agent_tasks', task.id);
      if (completed?.state === 'completed' && completed.responseCommunicationId) break;
      await delay(60);
    }
    assert.equal(completed?.state, 'completed');
    assert.ok(completed.responseCommunicationId);
    assert.equal(requests, before);
    emit({whileDisconnected: true, taskId: task.id, resultId: completed.responseCommunicationId});
    await expectCommand('verify');
    const [execution] = api.store.list('runs');
    const results = api.store.list('communications').filter(row => row.kind === 'result');
    const deliveries = api.store.list('deliveries');
    const counts = {tasks: api.store.list('agent_tasks').length, runs: api.store.list('runs').length,
      jobs: api.store.list('jobs').length, usages: api.store.list('usage').length,
      resultCount: results.length, invocations: execution.invocations};
    const ownerRead = deliveries.some(d => d.communicationId === completed.responseCommunicationId &&
      !d.agentId && d.status === 'read' && d.readBy === 'owner');
    emit({...counts, ownerRead});
  } finally {
    commands.close();
    process.stdin.destroy();
    if (fixture) await fixture.close();
  }
}

run().catch(() => { process.stderr.write('Native inbox test fixture failed.\n'); process.exitCode = 1; });
