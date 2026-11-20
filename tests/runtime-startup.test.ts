import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import type { AgentDelivery, Room, Run, Thread } from '../shared/types.js';

// The normal suite works in a clean source checkout. Release verification opts
// into the freshly emitted shipping entry point and fails if it is missing.
const compiled = process.env.POLYLOQUY_TEST_COMPILED === '1';
const project = fileURLToPath(new URL('../', import.meta.url));

function startAgency(directory: string, port: number) {
  // Windows child.kill('SIGTERM') terminates the process without dispatching a
  // JavaScript signal. This test-only preload delivers both handler callbacks
  // through this child's private stdin. Production receives no IPC commands.
  const bridge = "process.stdin.once('data', () => { process.stdin.destroy(); process.emit('SIGTERM'); process.emit('SIGINT'); });";
  const args = [
    '--max-old-space-size=96', '--import', 'data:text/javascript,' + encodeURIComponent(bridge),
    ...(compiled ? ['dist/server/main.js'] : ['--import', 'tsx', 'server/main.ts']),
  ];
  const env: NodeJS.ProcessEnv = { FORUM_PORT: String(port), FORUM_DATA_DIR: directory, FORUM_AUTH_MODE: 'local' };
  for (const [key, value] of Object.entries(process.env)) {
    if (['SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'].includes(key.toUpperCase())) env[key] = value;
  }
  const child = spawn(process.execPath, args, { cwd: project, env, windowsHide: true, timeout: 30000, killSignal: 'SIGKILL' });
  let stdout = '', stderr = '';
  const listening = new Promise<void>(accept => {
    child.stdout.setEncoding('utf8').on('data', part => {
      stdout = (stdout + part).slice(-4096);
      if (stdout.includes(`Polyloquy: http://127.0.0.1:${port} (local only)`)) accept();
    });
  });
  child.stderr.setEncoding('utf8').on('data', part => { stderr = (stderr + part).slice(-4096); });
  const exited = new Promise<number | null>((accept, reject) => {
    child.once('error', reject);
    child.once('close', accept);
  });
  return {
    child, exited,
    diagnostic: () => stdout + stderr,
    ready: () => Promise.race([listening, exited.then(code => {
      throw new Error(`Agency exited before readiness (${code}): ${stderr}`);
    })]),
  };
}

function persistedRun(database: string, id: string) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const run = db.prepare('SELECT data FROM runs WHERE id=?').get(id);
    assert.ok(run);
    return {
      run: JSON.parse(String(run.data)) as Run,
      jobs: db.prepare('SELECT id,data FROM jobs WHERE run_id=? ORDER BY id').all(id),
      usage: db.prepare('SELECT id,data FROM usage WHERE run_id=? ORDER BY id').all(id),
      events: db.prepare('SELECT id,type,data FROM events WHERE run_id=? ORDER BY id').all(id),
      tasks: db.prepare("SELECT id,json_extract(data,'$.state') AS state FROM agent_tasks ORDER BY id").all(),
    };
  } finally {
    db.close();
  }
}

test('health follows actual scheduler activation, including eager and explicitly deferred callers', async t => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'polyloquy-health-start-'));
  t.after(() => rmdirSync(workspaceRoot));
  for (const mode of [undefined, false, 'after-listen'] as const) {
    const eager = mode === undefined;
    const runtime = await createApp({ dbPath: ':memory:', workspaceRoot, startScheduler: mode });
    try {
      const health = async () => (await runtime.app.inject('/api/health')).json<{ scheduler: boolean }>().scheduler;
      assert.equal(await health(), eager);
      let starts = 0;
      const original = runtime.engine.start.bind(runtime.engine);
      runtime.engine.start = () => { starts++; original(); };
      if (mode === 'after-listen') {
        assert.throws(() => runtime.startRuntime(), /requires the agency listener/);
        assert.equal(starts, 0);
        await runtime.app.listen({ host: '127.0.0.1', port: 0 });
      }
      runtime.startRuntime();
      runtime.startRuntime();
      assert.equal(starts, eager ? 0 : 1);
      assert.equal(await health(), true);
    } finally {
      await runtime.app.close();
    }
    assert.throws(() => runtime.startRuntime(), /shutting down/);
  }
});

test(`${compiled ? 'compiled' : 'source'} agency preserves queued work on bind failure and closes ownership on startup and shutdown`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'polyloquy-runtime-start-'));
  const database = join(directory, 'forum.sqlite');
  const lock = database + '.lock';
  const incumbent = createServer((_req, res) => res.end('existing listener'));
  const children: ReturnType<typeof startAgency>[] = [];
  try {
    const seed = await createApp({ dbPath: database, workspaceRoot: join(directory, 'workspaces'), startScheduler: false });
    const room: Room = { id: randomUUID(), name: 'Startup room', context: '', createdAt: new Date().toISOString() };
    const thread: Thread = { id: randomUUID(), roomId: room.id, title: 'Startup discussion', createdAt: room.createdAt };
    const body = {
      prompt: 'Keep this queued until explicit resumption', mode: 'manual', requestKey: randomUUID(),
      participants: [{ modelId: 'mock-alpha', label: 'Startup test', role: 'Researcher' }],
    };
    let run: Run;
    try {
      seed.store.put('rooms', room);
      seed.store.put('threads', thread);
      run = seed.engine.create(thread.id, body, false);
      // Simulate a previously missed notification in another real task. Its
      // authoritative run was paused while the task still reads as queued.
      await seed.engine.stop();
      const agent = seed.agents.create(room.id, { modelId: 'mock-alpha', label: 'Mailbox', role: 'Researcher' });
      const note = seed.communications.send(room.id, {
        threadId: thread.id, kind: 'work_request', body: 'Check the draft', requestKey: randomUUID(),
        mentions: [{ kind: 'agent', agentId: agent.id }],
      });
      const delivery = seed.store.list<AgentDelivery>('deliveries', { roomId: room.id })
        .find(item => item.communicationId === note.id && item.agentId === agent.id);
      assert.ok(delivery);
      const task = seed.communications.activate(room.id, delivery.id, { expectedAgentVersion: agent.version });
      assert.equal(task.state, 'queued');
      seed.communications.close();
      assert.equal(seed.engine.control(task.runId, 'pause').state, 'paused');
    } finally {
      await seed.app.close();
    }
    const before = persistedRun(database, run.id);
    assert.equal(before.run.state, 'queued');
    assert.equal(before.run.invocations, 0);
    assert.equal(before.jobs.length, 1);
    assert.equal(JSON.parse(String(before.jobs[0]!.data)).attempts, 0);
    assert.equal(before.usage.length, 0);
    assert.equal(before.tasks.length, 1);
    assert.equal(before.tasks[0]!.state, 'queued');

    await new Promise<void>((ok, fail) => incumbent.once('error', fail).listen(0, '127.0.0.1', ok));
    const address = incumbent.address();
    assert.ok(address && typeof address === 'object');
    const port = address.port;
    const origin = `http://127.0.0.1:${port}`;
    const conflict = startAgency(directory, port);
    children.push(conflict);
    assert.equal(await conflict.exited, 1, conflict.diagnostic());
    assert.match(conflict.diagnostic(), /EADDRINUSE/);
    assert.equal(await (await fetch(origin, { signal: AbortSignal.timeout(5000) })).text(), 'existing listener');
    assert.equal(existsSync(lock), false);
    assert.deepEqual(persistedRun(database, run.id), before);
    await new Promise<void>((ok, fail) => incumbent.close(err => err ? fail(err) : ok()));

    // Abort the stale task's real projection repair after the HTTP bind. A
    // third start on the same port checks release of the failed listener.
    const fixture = new DatabaseSync(database);
    try {
      fixture.exec("CREATE TRIGGER refuse_test_recovery BEFORE UPDATE ON agent_tasks BEGIN SELECT RAISE(ABORT,'test recovery refused'); END");
    } finally {
      fixture.close();
    }
    const activation = startAgency(directory, port);
    children.push(activation);
    assert.equal(await activation.exited, 1, activation.diagnostic());
    assert.match(activation.diagnostic(), /test recovery refused/);
    assert.doesNotMatch(activation.diagnostic(), /\(local only\)/);
    assert.equal(existsSync(lock), false);
    assert.deepEqual(persistedRun(database, run.id), before);
    const repair = new DatabaseSync(database);
    try { repair.exec('DROP TRIGGER refuse_test_recovery'); } finally { repair.close(); }

    const working = startAgency(directory, port);
    children.push(working);
    await working.ready();
    const health = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(5000) });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, storage: 'sqlite-wal', scheduler: true });
    const afterStart = persistedRun(database, run.id);
    assert.equal(afterStart.run.state, 'interrupted');
    assert.equal(afterStart.run.invocations, 0);
    assert.deepEqual(afterStart.jobs, before.jobs);
    assert.deepEqual(afterStart.usage, before.usage);
    assert.equal(afterStart.tasks[0]?.state, 'paused');
    assert.equal(afterStart.events.length, before.events.length + 1);
    assert.equal(afterStart.events.at(-1)?.type, 'run.updated');
    const duplicate = await fetch(`${origin}/api/threads/${thread.id}/runs`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(duplicate.status, 201);
    const receipt = await duplicate.json() as Run;
    assert.equal(receipt.id, run.id);
    assert.equal(receipt.state, 'interrupted');
    assert.deepEqual(persistedRun(database, run.id), afterStart);

    const stream = await fetch(`${origin}/api/events?roomId=${room.id}&after=${afterStart.events.at(-1)!.id}`, {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    assert.equal((await reader.read()).done, false);
    const disconnected = (async () => {
      try {
        while (!(await reader.read()).done) { /* drain */ }
      } catch (error) {
        // Fastify closes active HTTP connections during shutdown.
        assert.ok(error instanceof TypeError, String(error));
      } finally {
        reader.releaseLock();
      }
    })();
    working.child.stdin.end('stop\n');
    await disconnected;
    assert.equal(await working.exited, 0, working.diagnostic());
    assert.equal(existsSync(lock), false);
    assert.deepEqual(persistedRun(database, run.id), afterStart);
  } finally {
    for (const { child, exited } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited.catch(() => {});
    }
    if (incumbent.listening) await new Promise<void>(ok => incumbent.close(() => ok()));
    assert.match(basename(directory), /^polyloquy-runtime-start-/);
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
    rmSync(directory, { recursive: true, force: true });
  }
});
