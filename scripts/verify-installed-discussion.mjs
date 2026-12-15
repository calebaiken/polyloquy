// Test-only agency for an observed Windows MSI relaunch. No provider credentials.
// Run from the built checkout. The installer verifier owns the "installation" subdirectory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
const [directory, ...extra] = process.argv.slice(2);
assert.ok(directory && !extra.length, 'Supply a fresh evidence directory');
for (const key of Object.keys(process.env)) {
  if (!/^(SystemRoot|WINDIR|TEMP|TMP|TMPDIR|PATH)$/i.test(key)) delete process.env[key];
}
const { createApp } = await import('../dist/server/app.js');
const root = resolve(directory), install = join(root, 'installation');
mkdirSync(root);
const save = (name, value) => writeFileSync(join(root, name), JSON.stringify(value, null, 2), {flag: 'wx'});
const { app, store, registry, agents, startRuntime } = await createApp({
  dbPath: join(root, 'forum.sqlite'), workspaceRoot: join(root, 'workspaces'), startScheduler: 'after-listen',
});
try {
  const roomId = randomUUID(), threadId = randomUUID(), createdAt = new Date().toISOString();
  store.put('rooms', {id: roomId, name: 'Windows lab', context: '', createdAt});
  store.put('threads', {id: threadId, roomId, title: 'Field notes', createdAt});
  // Leave enough time to observe a complete client exit before the first pair returns.
  registry.save({...registry.get('mock-alpha'), latencyMs: 2000});
  const profiles = ['Analyst', 'Reviewer'].map(label => agents.create(roomId, {label, modelId: 'mock-alpha'}));
  const expected = profiles.toReversed().map(p => ({agentId: p.id, expectedMockVersion: p.version}));
  const submit = '/api/threads/' + threadId + '/runs';
  const edit = '/api/rooms/' + roomId + '/agents/' + profiles[0].id;
  const prompt = 'Review the orbital period';
  const postTimes = [], readTimes = [], editTimes = [];
  let originalKey, attempts = 0;
  app.addHook('onRequest', async (req, reply) => {
    const read = req.method === 'GET' && ['/api/health','/api/state','/api/events','/api/events/replay'].includes(req.routeOptions.url);
    const write = (req.method === 'POST' && req.url === submit) || (req.method === 'PATCH' && req.url === edit);
    if (req.headers.authorization || (!read && !write)) {
      return reply.code(403).send({error: 'Unavailable in the isolated exercise'});
    }
  });
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'PATCH') {
      try {
        assert.ok(readTimes.length);
        assert.deepEqual(req.body, {expectedVersion:1, label:'Analyst prime', role:'Collaborator',
          responsibilities:'', context:'', enabled:true});
      } catch {
        return reply.code(400).send({error:'After relaunch, reopen Field notes and rename Analyst to Analyst prime'});
      }
    }
    if (req.method !== 'POST') return;
    attempts++;
    try {
      const {requestKey, ...body} = req.body;
      assert.ok(existsSync(join(install, 'observation-ready.json')));
      assert.ok(typeof requestKey === 'string' && requestKey.length >= 8);
      assert.deepEqual(body, {prompt, mode:'roundtable', participants:expected,
        limits:{maxInvocations:4, maxRetries:0, rounds:2}});
      // Allow exact retries through the server's real idempotency check.
      originalKey ??= requestKey;
      assert.equal(requestKey, originalKey);
    } catch {
      return reply.code(400).send({error:'Use the specified two-agent roundtable and prompt'});
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    if (req.url === submit && reply.statusCode === 201) {
      postTimes.push(Date.now());
      if (postTimes.length === 1) writeFileSync(join(install, 'end-observation'), '', {flag:'wx'});
    }
    if (req.url === edit && reply.statusCode === 200) editTimes.push(Date.now());
    if (req.routeOptions.url === '/api/state' && reply.statusCode === 200 &&
        req.query.roomId === roomId && req.query.threadId === threadId && existsSync(join(install, 'relaunch-ready.json'))) {
      readTimes.push(Date.now());
    }
  });
  await app.listen({host:'127.0.0.1', port:4317});
  startRuntime();
  save('ready.json', {serverPid:process.pid, createdAt, roomId, threadId, prompt, order:profiles.toReversed().map(p=>p.label)});
  const end = Date.now() + 35 * 60 * 1000;
  const result = join(install, 'result.json');
  while (!existsSync(result) && !existsSync(join(root, 'stop')) && Date.now() < end) await delay(300);
  assert.ok(existsSync(result), 'No completed installation receipt');
  const receipt = JSON.parse(readFileSync(result,'utf8').replace(/^\uFEFF/,''));
  const second = receipt.relaunch;
  const runs = store.list('runs'), jobs = store.list('jobs'), usage = store.list('usage');
  const messages = store.list('messages'), artifacts = store.list('artifacts');
  const evidence = {serverPid:process.pid, postTimes, readTimes, editTimes, attempts,
    runs:runs.length, completedAt:runs[0]?.updatedAt, invocations:runs[0]?.invocations,
    messages:messages.length, artifacts:artifacts.length, jobs:jobs.length, usage:usage.length};
  save('observed.json', evidence);
  assert.equal(receipt.result, 'PASS_START_LAUNCH');
  assert.equal(receipt.finalProductState, -1);
  for (const launch of [receipt, second]) {
    assert.equal(launch.verifiedFiles, 18);
    assert.equal(launch.windowExitCode, 0);
  }
  assert.equal(postTimes.length, 1);
  assert.equal(attempts, 1);
  assert.equal(editTimes.length, 1);
  const edited = agents.get(roomId, profiles[0].id);
  assert.equal(edited.label, 'Analyst prime');
  assert.equal(edited.version, 2);
  assert.equal(runs.length, 1);
  const [run] = runs;
  assert.equal(run.mode, 'roundtable');
  assert.equal(run.state, 'completed');
  assert.deepEqual(run.participants.map(p => p.agentId), expected.map(p => p.agentId));
  assert.deepEqual(run.participants.map(p => [p.label,p.agentVersion]), [['Reviewer',1],['Analyst',1]]);
  assert.equal(run.invocations, 4);
  assert.equal(messages.length, 5);
  assert.equal(messages[0].content, prompt);
  assert.equal(jobs.length, 4);
  assert.equal(artifacts.length, 4);
  assert.equal(usage.length, 4);
  for (const job of jobs) {
    assert.equal(job.state,'completed');
    assert.equal(job.attempts,1);
    assert.equal(usage.filter(u => u.jobId === job.id && !u.estimated).length,1);
  }
  const exit = Date.parse(receipt.exitedUtc), reopen = Date.parse(second.startedUtc);
  assert.ok(Date.parse(receipt.startedUtc) <= postTimes[0] && postTimes[0] < exit);
  assert.ok(exit < Date.parse(run.updatedAt) && Date.parse(run.updatedAt) < reopen);
  assert.ok(readTimes.some(time => reopen <= time && time <= Date.parse(second.exitedUtc)));
  assert.ok(readTimes[0] <= editTimes[0] && editTimes[0] <= Date.parse(second.exitedUtc));
  assert.ok([...artifacts, ...usage].every(item => exit < Date.parse(item.createdAt) && Date.parse(item.createdAt) < reopen));
  save('verified.json', {...evidence, exitedUtc:receipt.exitedUtc, reopenedUtc:second.startedUtc,
    scope:'Windows loopback only. Correlates process times, API reads and scheduler history. Check displayed results separately.'});
} finally { await app.close(); }
