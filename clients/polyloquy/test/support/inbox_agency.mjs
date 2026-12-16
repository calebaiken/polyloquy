// Independent SQLite and HTTP observations for the native inbox test.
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
    if (frame.done || frame.value !== expected) throw Error('Unexpected inbox test phase');
  }
  function emit(value) {
    process.stdout.write(JSON.stringify(value) + '\n');
  }
  try {
    const start = await input.next();
    if (start.done || !['prepare', 'prepare-approvals', 'prepare-forwarding', 'prepare-group', 'prepare-volume'].includes(start.value))
      throw Error('Unexpected native agency test phase');
    const group = start.value === 'prepare-group';
    const approvals = start.value === 'prepare-approvals';
    const forwarding = start.value === 'prepare-forwarding';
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
    if (!approvals) {
      const update = await api.app.inject({
        method: 'PUT', url: '/api/models/mock-alpha', headers: fixture.headers(invite.ownerToken),
        payload: {...metadata, latencyMs: group ? 650 : 3500},
      });
      assert.equal(update.statusCode, 200);
    }
    api.engine.start();
    if (start.value === 'prepare-volume') {
      const createdAt = new Date().toISOString(), room = randomUUID(), large = randomUUID(), small = randomUUID();
      api.store.put('rooms', {id: room, name: 'Snapshot lab', context: '', createdAt});
      api.store.put('threads', {id: large, roomId: room, title: 'Archive', createdAt});
      api.store.put('threads', {id: small, roomId: room, title: 'Current', createdAt});
      const run = api.engine.create(large, {
        prompt: 'Hold for review', mode: 'manual', requestKey: randomUUID(),
        participants: [{modelId: 'mock-alpha', label: 'Archivist', role: 'Test'}],
      }, false);
      api.engine.control(run.id, 'pause');
      // Each approved action stores both its original arguments and an artifact.
      // Use the real broker, with no file operations or model invocation.
      for (let i = 0; i < 23; i++) {
        const action = api.broker.request(run, 'artifact.create', {
          // Three UTF-8 bytes per character. Even the selected thread now exceeds 4 MiB.
          name: 'Report ' + i, content: String.fromCharCode(0x4e00 + i).repeat(96000),
        });
        assert.equal(api.broker.decide(action.id, 'approve').state, 'executed');
      }
      const pending = api.broker.request(run, 'artifact.create', {name: 'Still pending', content: 'Review this exact action.'});
      emit({owner, peer, room, large, small, run: run.id, pending: pending.id});
      await expectCommand('verify-volume');
      const approvals = api.store.list('approvals', {runId: run.id});
      assert.equal(approvals.filter(a => a.state === 'executed').length, 23);
      assert.deepEqual(approvals.filter(a => a.state === 'pending').map(a => a.id), [pending.id]);
      assert.equal(api.store.list('artifacts', {runId: run.id}).length, 23);
      assert.equal(api.store.list('usage').length, 0);
      emit({approved: 23, pending: 1, artifacts: 23, invocations: api.store.require('runs', run.id).invocations});
      return;
    }
    emit({owner, peer});
    if (group) {
      await expectCommand('group-closed');
      const runs = api.store.list('runs');
      assert.equal(runs.length, 4);
      const roundtable = runs.find(r => r.mode === 'roundtable');
      assert.ok(roundtable && ['queued','running'].includes(roundtable.state));
      const before = requests;
      const deadline = Date.now() + 15000;
      while (api.store.require('runs', roundtable.id).state !== 'completed' && Date.now() < deadline)
        await delay(50);
      assert.equal(requests, before);
      const actual = {};
      for (const r of api.store.list('runs')) {
        assert.equal(r.state,'completed');
        assert.equal(r.limits.maxRetries, 0);
        assert.equal(r.invocations, r.limits.maxInvocations);
        assert.equal(new Set(r.participants.map(p=>p.agentId)).size, 2);
        assert.ok(r.participants.every(p => p.agentVersion === 1 && p.modelId === 'mock-alpha'));
        actual[r.mode] = r.invocations;
      }
      assert.deepEqual(actual, {panel:2, debate:5, delegation:3, roundtable:4});
      emit({actual, whileDisconnected:true});
      await expectCommand('verify-group');
      const totals = {};
      for (const table of ['runs','requests','jobs','artifacts','usage']) totals[table] = api.store.list(table).length;
      assert.deepEqual(totals, {runs:4, requests:4, jobs:14, artifacts:14, usage:14});
      emit(totals);
      return;
    }
    if (approvals) {
      await expectCommand('verify-approval');
      const [run] = api.store.list('runs');
      assert.ok(run);
      const deadline = Date.now() + 10000;
      while (api.store.get('runs', run.id)?.state !== 'completed' && Date.now() < deadline)
        await delay(50);
      const final = api.store.require('runs', run.id);
      assert.equal(final.state, 'completed');
      const actions = api.store.list('approvals', {runId: run.id});
      assert.equal(actions.length, 1);
      const [action] = actions;
      const artifacts = api.store.list('artifacts', {runId: run.id});
      assert.equal(action?.state, 'executed');
      const toolResults = artifacts.filter(artifact =>
        artifact.name === action.args.name && artifact.content === action.args.content);
      assert.equal(toolResults.length, 1);
      assert.equal(artifacts.length, 2); // One reviewed output and the ordinary job artifact.
      const audit = api.store.db.prepare(
        "SELECT data FROM events WHERE type = 'security.approval_decided'").all();
      assert.equal(audit.length, 1);
      const decision = JSON.parse(audit[0].data);
      assert.equal(decision.approvalId, action.id);
      assert.equal(decision.decision, 'approve');
      assert.equal(decision.digest, action.digest);
      assert.equal(decision.deviceId, fixture.owner.id);
      emit({artifactId: toolResults[0].id, invocations: final.invocations});
      return;
    }
    let source;
    if (forwarding) {
      await expectCommand('forward-source-complete');
      const runs = api.store.list('runs');
      assert.equal(runs.length, 1);
      const [run] = runs;
      const deadline = Date.now() + 8000;
      while (api.store.get('runs', run.id)?.state !== 'completed' && Date.now() < deadline)
        await delay(50);
      const final = api.store.require('runs', run.id);
      assert.equal(final.state, 'completed');
      assert.equal(final.invocations, 1);
      const responses = api.store.list('messages', {runId: run.id})
        .filter(message => message.origin === 'agent' && message.status === 'complete');
      assert.equal(responses.length, 1);
      [source] = responses;
      assert.ok(source.agentId && source.content);
      emit({runId: run.id, messageId: source.id});
    }
    if (!forwarding) {
      await expectCommand('history');
      const [thread] = api.store.list('threads');
      const [agent] = api.store.list('agents');
      assert.equal(agent.roomId, thread.roomId);
      for (let index = 1; index <= 26; ++index) {
        api.communications.send(thread.roomId, {
          threadId: thread.id, requestKey: 'history-' + index, kind: 'note',
          body: 'Earlier note ' + index, mentions: [{kind: 'agent', agentId: agent.id}],
        });
      }
      emit({notes: 26});
    }
    await expectCommand('delivered');
    assert.equal(api.store.list('runs').length, forwarding ? 1 : 0);
    assert.equal(api.store.list('agent_tasks').length, 0);
    const messages = api.store.list('communications');
    assert.equal(messages.length, forwarding ? 1 : 27);
    const [request] = messages.filter(row => row.kind === 'work_request');
    assert.ok(request);
    if (source) {
      assert.equal(request.kind, 'work_request');
      assert.equal(request.roomId, source.roomId);
      assert.equal(request.threadId, source.threadId);
      assert.equal(request.sourceMessageId, source.id);
      assert.equal(request.body, source.content);
      assert.deepEqual(request.sender, {kind: 'agent', agentId: source.agentId, messageId: source.id});
      const deliveries = api.store.list('deliveries');
      assert.equal(deliveries.length, 1);
      assert.notEqual(deliveries[0].agentId, source.agentId);
      assert.deepEqual(request.recipientAgentIds, [deliveries[0].agentId]);
      assert.equal(deliveries[0].communicationId, request.id);
      assert.equal(deliveries[0].taskId, undefined);
      assert.equal(request.recipientHuman, false);
      emit({passive: true, requestId: request.id});
    } else {
      emit({passive: true});
    }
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
    const execution = api.store.require('runs', completed.runId);
    const results = api.store.list('communications').filter(row => row.kind === 'result');
    const deliveries = api.store.list('deliveries');
    const counts = {tasks: api.store.list('agent_tasks').length, runs: api.store.list('runs').length,
      jobs: api.store.list('jobs').length, usages: api.store.list('usage').length,
      resultCount: results.length, invocations: execution.invocations};
    if (source) {
      assert.equal(results.length, 1);
      const [result] = results;
      assert.equal(result.id, completed.responseCommunicationId);
      assert.equal(result.parentId, request.id);
      assert.equal(result.rootId, request.id);
      assert.deepEqual(result.recipientAgentIds, [source.agentId]);
      assert.equal(result.recipientHuman, false);
      assert.equal(result.sender.agentId, request.recipientAgentIds[0]);
      assert.ok(deliveries.some(d => d.communicationId === result.id && d.agentId === source.agentId &&
        d.status === 'read' && d.readBy === 'owner'));
      const commands = api.store.db.prepare("SELECT data FROM events WHERE type='security.command_result'").all()
        .map(row => JSON.parse(row.data));
      const successfulPosts = (route, statusCode) => commands.filter(entry =>
        entry.method === 'POST' && entry.route === route && entry.statusCode === statusCode);
      assert.deepEqual(successfulPosts('/api/rooms/:roomId/communications', 201).map(entry => entry.deviceId),
        [fixture.owner.id]);
      assert.deepEqual(successfulPosts('/api/rooms/:roomId/deliveries/:id/activate', 200).map(entry => entry.deviceId),
        [invite.ready.deviceId]);
      emit({...counts, agentReadback: true});
    } else {
      const historicDeliveries = deliveries.filter(d => d.communicationId !== request.id &&
        d.communicationId !== completed.responseCommunicationId);
      assert.equal(historicDeliveries.length, 26);
      assert.ok(historicDeliveries.every(d => d.status === 'delivered' && !d.taskId));
      const ownerRead = deliveries.some(d => d.communicationId === completed.responseCommunicationId &&
        !d.agentId && d.status === 'read' && d.readBy === 'owner');
      emit({...counts, ownerRead});
    }
  } finally {
    commands.close();
    process.stdin.destroy();
    if (fixture) await fixture.close();
  }
}

run().catch(error => {
  const line = error?.stack?.match(/inbox_agency\.mjs:(\d+):\d+/)?.[1];
  process.stderr.write('Native agency test fixture failed at line ' + (line ?? 'unknown') + '.\n');
  process.exitCode = 1;
});
