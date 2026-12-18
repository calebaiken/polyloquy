// Loopback-only second agency for the opt-in Windows pair rehearsal.
// Only the parent holds the realm administrator and the registration principal.
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setDefaultCACertificates } from 'node:tls';
import { createApp } from '../../dist/server/app.js';
import { boundary } from './loopback-proxy.mjs';

function requireLab(value) {
  if (!value) throw Error('Unexpected agency restart fixture');
}

export function bodyHash(body) {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

export function validateRestart({ issuer, port, root, directory, cluster, secret }) {
  requireLab(/^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(issuer));
  requireLab(Number.isInteger(port) && port >= 1024 && port <= 65535 && ![15432, 18181, 18282].includes(port));
  requireLab(typeof secret === 'string' && secret.length >= 24 && secret.length <= 256);
  requireLab(dirname(root) === resolve('docs/local') && /^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(basename(root)));
  requireLab(dirname(directory) === root && /^api-[a-zA-Z0-9]{6}$/.test(basename(directory)));
  requireLab(dirname(cluster) === root && /^dr-[a-zA-Z0-9]{6}$/.test(basename(cluster)));
}

async function serve(input, stop) {
  validateRestart(input);
  const { directory, cluster, port, issuer, secret } = input;
  const dbPath = join(directory, 'agency.sqlite');
  const cert = join(cluster, 'issuer.crt');
  const workspaceRoot = join(directory, 'tools');
  for (const file of [dbPath, cert, workspaceRoot]) requireLab(realpathSync.native(file) === file);
  for (const file of [dbPath, cert]) requireLab(lstatSync(file).isFile() && lstatSync(file).nlink === 1);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const owner = db.prepare('SELECT data FROM settings WHERE id=?').get('agency-security-v1');
    requireLab(JSON.parse(owner.data).identity.issuer === issuer);
    requireLab(db.prepare('SELECT count(*) AS n FROM security_devices').get().n === 2);
  } finally { db.close(); }
  setDefaultCACertificates([readFileSync(cert, 'utf8')]);
  const api = await createApp({ dbPath, workspaceRoot, startScheduler: 'after-listen', port,
    oidc: { issuer, audience: 'polyloquy-api', introspectionClientId: 'polyloquy-api', introspectionSecret: secret } });
  const sessions = [], retries = [];
  try {
    // Observe real responses without altering status, injecting faults or
    // transferring plaintext prompts, grants or credentials to the parent.
    api.app.addHook('onSend', async (request, reply, payload) => {
      if (request.url === '/api/session' && request.headers.authorization) sessions.push(reply.statusCode);
      if (request.method !== 'POST') return payload;
      const route = request.routeOptions.url;
      if (route === '/api/threads/:id/runs' || route === '/api/rooms/:roomId/communications') {
        retries.push({ run: route === '/api/threads/:id/runs', status: reply.statusCode,
          id: JSON.parse(payload).id, hash: bodyHash(request.body) });
      }
      return payload;
    });
    await api.app.listen({ port, host: '127.0.0.1' });
    api.startRuntime();
    process.send({ ready: process.pid });
    await stop;
  } finally { await api.app.close(); }
  if (process.connected) process.send({ sessions, retries });
}

if (import.meta.main) {
  try {
    requireLab(process.platform === 'win32' && process.connected && !process.env.NODE_OPTIONS &&
      !process.env.NODE_EXTRA_CA_CERTS && !process.env.NODE_TLS_REJECT_UNAUTHORIZED);
    const [input] = await once(process, 'message', { signal: AbortSignal.timeout(15000) });
    const stop = new Promise(resolve => {
      process.once('message', resolve);
      process.once('disconnect', resolve);
    });
    await serve(input, stop);
  } catch { process.exitCode = 1; }
  finally { if (process.connected) process.disconnect(); }
}

export function collectRetries(summary, observations, revokePending = false) {
  requireLab(Array.isArray(summary?.retries) && summary.retries.length === (revokePending ? 0 : 2) &&
    Array.isArray(summary.sessions));
  const seen = new Set();
  for (const { run, id, status, hash } of summary.retries) {
    requireLab(typeof run === 'boolean' && !seen.has(run));
    seen.add(run);
    const sends = run ? observations.attempts : observations.deliveries;
    requireLab(sends.length === 1 && status === 201 && id === sends[0].id && bodyHash(sends[0].body) === hash);
  }
  for (const { run, id, status, hash } of summary.retries) {
    (run ? observations.attempts : observations.deliveries).push({ id, status, hash });
    (run ? observations.responseCodes : observations.mailCodes).push(status);
  }
  observations.authenticatedSessions.push(...summary.sessions);
}

// The first listener and scheduler must have closed before starting this worker.
export async function reopenAgency(config, fixture, proxy, backend, observations) {
  const probe = async () => (await boundary(proxy.origin, fixture.cert, '/api/session')).status;
  const unavailable = await probe();
  requireLab(unavailable === 502);
  const offlineAt = Date.now();
  const input = { issuer: config.issuer, secret: config.apiSecret, port: Number(backend.port), root: config.root,
    directory: fixture.directory, cluster: config.cluster.folder };
  validateRestart(input);
  const child = fork(new URL(import.meta.url), [], { env: fixture.env, windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--max-old-space-size=96', '--v8-pool-size=1'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  const abort = new AbortController();
  child.on('error', () => abort.abort());
  child.once('exit', () => abort.abort());
  const messages = [];
  child.on('message', message => messages.push(message));
  async function stop() {
    if (child.connected) child.send('stop', () => {});
    const timer = setTimeout(() => child.kill(), 10000);
    try { return await closed; } finally { clearTimeout(timer); }
  }
  try {
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);
    const ready = once(child, 'message', { signal });
    child.send(input, error => { if (error) abort.abort(); });
    const [ack] = await ready;
    requireLab(ack.ready === child.pid && child.pid !== process.pid);
    const unauthenticated = await probe();
    requireLab(unauthenticated === 401);
    const readyAt = Date.now();
    return async () => {
      const exitCode = await stop();
      requireLab(exitCode === 0 && messages.length === 2);
      collectRetries(messages[1], observations, config.revokePending);
      return { originalPid: process.pid, replacementPid: child.pid, offlineAt, readyAt,
        unavailable, unauthenticated, exitCode, closedAt: Date.now() };
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
