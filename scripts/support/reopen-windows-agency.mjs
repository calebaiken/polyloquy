// IPC-only test child. Reopen the synthetic enrollment database in a fresh
// process with the normal agency authentication and scheduler. No web client.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createApp } from '../../server/app.ts';

assert.ok(process.send && process.connected);
let service;
const empty = () => ({ reads: 0, writes: 0, sessions: [], attempts: [] });
let observed = empty();
const signal = (kind, fields = {}) =>
  new Promise((resolve, reject) => {
    process.send({ kind, pid: process.pid, ...fields }, (error) => (error ? reject(error) : resolve()));
  });

async function start({ dbPath, origin, oidc, submission }) {
  assert.equal(service, undefined);
  const root = dirname(realpathSync(dbPath));
  assert.equal(dirname(root), realpathSync(tmpdir()));
  assert.match(basename(root), /^polyloquy-enrollment-http-[a-zA-Z0-9]+$/);
  assert.equal(dbPath, join(root, 'agency.sqlite'));
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(oidc.testLoopback, true);
  assert.match(oidc.issuer, /^http:\/\/127\.0\.0\.1:\d+\/realms\/http$/);
  assert.match(submission, /^\/api\/threads\/[a-f0-9-]+\/runs$/);
  service = await createApp({
    dbPath,
    workspaceRoot: join(root, 'tools'),
    webRoot: join(root, 'no-web'),
    startScheduler: 'after-listen',
    oidc,
  });
  const { app, startRuntime } = service;
  app.server.prependListener('request', (request) => {
    if (request.method === 'GET') observed.reads++;
    else observed.writes++;
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url === '/api/session') observed.sessions.push(reply.statusCode);
    if (request.method === 'POST' && request.url === submission) {
      observed.attempts.push({ body: request.body, status: reply.statusCode, run: JSON.parse(payload).id });
    }
    return payload;
  });
  const actual = await app.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
  assert.equal(actual, origin);
  startRuntime();
  await signal('listening', { origin: actual });
}

async function handle(message) {
  if (message.kind === 'open') return start(message);
  assert.ok(service);
  if (message.kind === 'observations') {
    const snapshot = observed;
    observed = empty();
    await signal('observed', snapshot);
  } else {
    assert.equal(message.kind, 'stop');
    await service.app.close();
    service = undefined;
    assert.deepEqual(observed, empty());
    await signal('stopped');
    process.disconnect();
  }
}

let queue = Promise.resolve();
process.on('message', (message) => {
  queue = queue
    .then(() => handle(message))
    .catch(async () => {
      // Never forward configuration, credentials or database contents on error.
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    });
});
process.once('disconnect', async () => {
  if (service) {
    try {
      await service.app.close();
    } finally {
      process.exit(1);
    }
  }
});
