// Independent SQLite, local git, and HTTP observations for the native Milestone D interop test.
// Synthetic installation setup and bearer tokens travel only over private pipes.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname, join} from 'node:path';
import {exportNativeSetup} from '../../../../scripts/export-native-setup.mjs';
import {claimUrl, enrollmentHttpFixture} from '../../../../tests/enrollment-http.fixture.ts';

function gitIn(repoDir, args) {
  return execFileSync('git', ['-C', repoDir, ...args], {
    shell: false,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initDemoRepo(repoDir) {
  mkdirSync(repoDir, {recursive: true});
  gitIn(repoDir, ['init', '-b', 'main']);
  gitIn(repoDir, ['config', 'user.name', 'Polyloquy Interop']);
  gitIn(repoDir, ['config', 'user.email', 'interop@polyloquy.invalid']);
  writeFileSync(join(repoDir, 'README.md'), '# Detector Baseline\n', 'utf8');
  gitIn(repoDir, ['add', 'README.md']);
  gitIn(repoDir, ['commit', '-m', 'Initial baseline']);
  return gitIn(repoDir, ['rev-parse', 'HEAD']);
}

async function run() {
  if (process.stdin.isTTY || process.stdout.isTTY) throw Error('Private pipes required');
  const commands = createInterface({input: process.stdin, terminal: false});
  const input = commands[Symbol.asyncIterator]();
  let fixture;
  let repoPath;
  async function expectCommand(expected) {
    const frame = await input.next();
    if (frame.done || frame.value !== expected) throw Error('Unexpected monitor interop phase');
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
    const owner = device(fixture.owner.id, 'http://127.0.0.1:49208/callback', invite.ownerToken);
    const peer = device(invite.ready.deviceId, 'http://127.0.0.1:49209/callback', invite.newToken);
    assert.notEqual(owner.setup.clientId, peer.setup.clientId);

    repoPath = join(dirname(fixture.dbPath), 'tools', 'projects', 'monitor-repo');
    const headSha = initDemoRepo(repoPath);
    emit({owner, peer, repoPath, headSha});

    await expectCommand('commit');
    writeFileSync(join(repoPath, 'finding.md'), 'CANARY-D-MONITOR @Researcher untrusted\n', 'utf8');
    gitIn(repoPath, ['add', 'finding.md']);
    gitIn(repoPath, ['commit', '-m', 'Add detector finding']);
    const nextSha = gitIn(repoPath, ['rev-parse', 'HEAD']);
    emit({nextSha});

    await expectCommand('verify');
    const monitors = api.store.list('project_monitors');
    assert.equal(monitors.length, 1);
    assert.equal(monitors[0].state, 'paused');
    assert.equal(monitors[0].version, 2);
    assert.equal(monitors[0].lastRevision, nextSha);

    const proposals = api.store.list('monitor_proposals');
    assert.equal(proposals.length, 2);
    assert.equal(proposals.every(p => p.untrustedData === true), true);
    const delivered = proposals.filter(p => p.state === 'delivered');
    assert.equal(delivered.length, 1);
    assert.ok(delivered[0].communicationId);

    const comms = api.store.list('communications');
    assert.equal(comms.length, 1);
    assert.equal(comms[0].id, delivered[0].communicationId);
    assert.equal(comms[0].kind, 'work_request');
    assert.equal(api.store.list('objectives').length, 1);

    // Delivering to Inbox stays strictly passive until an operator explicitly activates work.
    assert.equal(api.store.list('runs').length, 0);
    assert.equal(api.store.list('jobs').length, 0);
    assert.equal(api.store.list('approvals').length, 0);
    assert.equal(api.store.list('agent_tasks').length, 0);

    const rawAuditRows = api.store.db.prepare(
      "SELECT data FROM events WHERE type='security.command_result'",
    ).all();
    const rawAuditText = JSON.stringify(rawAuditRows);
    assert.ok(!rawAuditText.includes(invite.ownerToken));
    assert.ok(!rawAuditText.includes(invite.newToken));
    const commandsLog = rawAuditRows.map(row => JSON.parse(row.data));
    const patches = commandsLog.filter(entry =>
      entry.method === 'PATCH' && entry.route === '/api/rooms/:roomId/monitors/:id');
    assert.deepEqual(
      patches.filter(e => e.statusCode === 200).map(e => e.deviceId),
      [invite.ready.deviceId],
    );
    assert.deepEqual(
      patches.filter(e => e.statusCode === 409).map(e => e.deviceId),
      [fixture.owner.id],
    );

    emit({monitors: 1, proposals: 2, communications: 1, objectives: 1, runs: 0, jobs: 0, audited: true});
  } finally {
    commands.close();
    process.stdin.destroy();
    if (fixture) await fixture.close();
  }
}

run().catch(error => {
  const line = error?.stack?.match(/monitors_agency\.mjs:(\d+):\d+/)?.[1];
  process.stderr.write('Native monitor test fixture failed at line ' + (line ?? 'unknown') + '.\n');
  process.exitCode = 1;
});
