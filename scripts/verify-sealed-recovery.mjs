// Run against a trusted compiled checkout or verified extracted server as cwd.
// The issuer, credentials, devices, data and provider are disposable fixtures.
// No existing agency directory, enrollment secret or external IdP is used.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer as httpsServer } from 'node:https';
import { createServer as portProbe } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const runtime = name => import(pathToFileURL(resolve('dist/server', name + '.js')).href);
const { openSslExecutable } = await runtime('agency-backup');
const { protectNewOperatorDirectory } = await runtime('enrollment-vault');
const host = '127.0.0.1';
const root = mkdtempSync(join(resolve(tmpdir()), 'polyloquy-sealed-'));
const source = join(root, 'source'), target = join(root, 'target');
const scratch = join(root, 'scratch'), archive = join(root, 'backup');
const env = {};
for (const key of ['SystemRoot', 'WINDIR', 'ProgramFiles', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'POLYLOQUY_OPENSSL']) {
  if (process.env[key]) env[key] = process.env[key];
}
const nodeArgs = ['--max-old-space-size=128'];
const opts = { windowsHide: true, timeout: 30000, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ssl = args => execFileSync(openSslExecutable(), args, { ...opts, stdio: 'ignore' });
function certificate(name) {
  const key = join(root, name + '.key'), cert = join(root, name + '.crt');
  ssl(['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=Synthetic ' + name,
    ...(name === 'issuer' ? ['-addext', 'subjectAltName=IP:' + host] : []), '-keyout', key, '-out', cert]);
  return { key, cert };
}
function operator(directory, command, data) {
  const path = join(root, randomUUID() + '.json');
  writeFileSync(path, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  return JSON.parse(execFileSync(process.execPath, [...nodeArgs, 'dist/server/operator.js', command, path],
    { ...opts, env: { ...env, FORUM_DATA_DIR: directory } }));
}
const backup = (...args) => JSON.parse(execFileSync(process.execPath,
  [...nodeArgs, 'dist/server/agency-backup.js', ...args], opts));

const secret = randomUUID(), subject = randomUUID(), active = new Map();
const pair = await generateKeyPair('RS256');
const jwk = { ...await exportJWK(pair.publicKey), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
let issuer, idp, tls, origin, child, exited, owner, introspections = 0;
async function startIssuer() {
  tls = certificate('issuer');
  idp = httpsServer({ key: readFileSync(tls.key), cert: readFileSync(tls.cert) }, async (req, res) => {
    const base = '/realms/lab/protocol/openid-connect/';
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === base + 'certs') return res.end(JSON.stringify({ keys: [jwk] }));
    if (req.method === 'POST' && req.url === base + 'token/introspect' &&
        req.headers.authorization === 'Basic ' + Buffer.from('inspector:' + secret).toString('base64')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const claims = active.get(new URLSearchParams(body).get('token'));
      if (claims) introspections++;
      return res.end(JSON.stringify(claims ?? { active: false }));
    }
    res.writeHead(404).end();
  });
  idp.listen(0, host);
  await once(idp, 'listening');
  issuer = 'https://' + host + ':' + idp.address().port + '/realms/lab';
}
async function enroll(directory) {
  const clientId = 'polyloquy-device-' + randomUUID();
  const device = operator(directory, 'enroll-device', { clientId, label: 'Synthetic device', idpClientId: randomUUID() });
  const now = Math.floor(Date.now() / 1000), exp = now + 300;
  const token = await new SignJWT({ iss: issuer, sub: subject, aud: 'polyloquy-api', iat: now, exp,
    jti: randomUUID(), typ: 'Bearer', azp: clientId, sid: randomUUID(), scope: 'openid polyloquy:owner',
    auth_time: now, acr: '2' }).setProtectedHeader({ alg: jwk.alg, kid: jwk.kid, typ: 'JWT' }).sign(pair.privateKey);
  active.set(token, { active: true, sub: subject, client_id: clientId, exp });
  return { token, epoch: device.epoch, id: device.id };
}
async function start(directory) {
  const probe = portProbe();
  probe.listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  origin = 'http://' + host + ':' + port;
  child = spawn(process.execPath, [...nodeArgs, 'dist/server/main.js'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...env, FORUM_AUTH_MODE: 'oidc', FORUM_DATA_DIR: directory, FORUM_PORT: String(port),
      FORUM_OIDC_ISSUER: issuer, FORUM_OIDC_AUDIENCE: 'polyloquy-api', FORUM_OIDC_CLIENT_ID: 'inspector',
      FORUM_OIDC_CLIENT_SECRET: secret, NODE_EXTRA_CA_CERTS: tls.cert },
  });
  exited = once(child, 'exit');
  const [ready] = await Promise.race([
    once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) }),
    exited.then(() => { throw Error('Server exited before readiness'); }),
  ]);
  assert.equal(String(ready).trim(), 'Polyloquy: ' + origin + ' (local only)');
  assert.equal(readFileSync(join(directory, 'forum.sqlite.lock'), 'utf8'), String(child.pid));
}
async function stop() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) assert.ok(child.kill('SIGKILL'));
  await exited;
  child = undefined;
}
async function api(device, path, data, expected = 200) {
  const headers = { connection: 'close' };
  if (device) Object.assign(headers, { authorization: 'Bearer ' + device.token,
    'x-polyloquy-agency': owner.id, 'x-polyloquy-epoch': device.epoch, 'x-polyloquy-workspace': owner.workspaceId });
  if (data) headers['content-type'] = 'application/json';
  const res = await fetch(origin + '/api' + path, { method: data ? 'POST' : 'GET', headers,
    body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5000) });
  const value = await res.json();
  assert.equal(res.status, expected, path + ' returned ' + res.status);
  return value;
}
async function until(device, path, check) {
  for (let i = 0; i < 60; i++) {
    const state = await api(device, path);
    if (check(state)) return state;
    await delay(180);
  }
  throw Error('Timed out waiting for the scheduler');
}

// Inspect the archive separately from the restore path, including the exact
// approved bytes. This fixture deliberately contains only one workspace file.
function inspect(cms, recipient, path, content) {
  const file = join(root, 'inspection.sqlite');
  ssl(['cms', '-decrypt', '-binary', '-inform', 'DER', '-recip', recipient.cert,
    '-inkey', recipient.key, '-in', cms, '-out', file]);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const files = db.prepare("SELECT * FROM entries WHERE kind='file' ORDER BY seq").all();
    assert.deepEqual(files.map(row => row.path), ['forum.sqlite', path]);
    for (const row of files) {
      const chunks = db.prepare('SELECT data FROM chunks WHERE entry=? ORDER BY part').all(row.seq);
      const bytes = Buffer.concat(chunks.map(chunk => chunk.data));
      assert.equal(bytes.length, row.bytes);
      assert.equal(sha(bytes), row.digest);
      if (row.path === path) assert.equal(bytes.toString(), content);
      else assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3');
    }
  } finally { db.close(); }
}

async function rehearse() {
  await protectNewOperatorDirectory(root);
  mkdirSync(source, { mode: 0o700 });
  mkdirSync(scratch, { mode: 0o700 });
  await startIssuer();
  const recipient = certificate('recipient');
  owner = operator(source, 'bootstrap-owner', { issuer, subject });
  const first = await enroll(source);
  await start(source);
  await api(null, '/health', undefined, 401);
  assert.equal((await api(first, '/health')).scheduler, true);
  assert.equal((await api(first, '/session')).deviceId, first.id);
  const room = await api(first, '/rooms', { name: 'Synthetic recovery' }, 201);
  const base = '/rooms/' + room.id;
  const thread = await api(first, base + '/threads', { title: 'Preserve one result' }, 201);
  const agent = await api(first, base + '/agents', { modelId: 'mock-alpha', label: 'Reviewer' }, 201);
  const request = { requestKey: randomUUID(), mode: 'manual', prompt: 'Save one result [tool:write]',
    participants: [{ agentId: agent.id, expectedMockVersion: agent.version }], limits: { maxInvocations: 2, maxRetries: 0 } };
  const runs = '/threads/' + thread.id + '/runs';
  const run = await api(first, runs, request, 201);
  const state = '/state?roomId=' + room.id + '&threadId=' + thread.id;
  const pending = await until(first, state, s => s.approvals[0]?.state === 'pending');
  const action = pending.approvals[0];
  const content = 'Deterministic approved mock result.';
  const path = 'workspaces/' + room.id + '/mock-result.txt';
  assert.equal(action.tool, 'workspace.write_file');
  assert.deepEqual(action.args, { path: 'mock-result.txt', content });
  assert.equal(existsSync(join(source, path)), false);
  const review = '/approvals/' + action.id;
  const decision = { decision: 'approve', digest: action.digest };
  assert.equal((await api(first, review, decision)).state, 'executed');
  const before = await until(first, state, s => s.runs[0]?.state === 'completed');
  assert.equal(before.runs[0].invocations, 2);
  assert.equal(before.usage.length, 2);
  assert.equal(before.artifacts.length, 1);
  assert.equal(readFileSync(join(source, path), 'utf8'), content);
  await stop();

  const capture = backup('capture-with-files', source, scratch, recipient.cert, archive);
  assert.deepEqual(readdirSync(scratch), []);
  assert.deepEqual(readdirSync(archive), ['agency-with-files.cms']);
  const cms = join(archive, 'agency-with-files.cms');
  const sealed = readFileSync(cms);
  assert.equal(capture.sha256, sha(sealed));
  assert.equal(capture.agencyId, owner.id);
  assert.equal(capture.epoch, owner.epoch);
  assert.equal(capture.workspaceFiles, 1);
  assert.equal(capture.workspaceBytes, Buffer.byteLength(content));
  assert.ok(!sealed.includes(content) && !sealed.includes(path));
  inspect(cms, recipient, path, content);
  const restore = backup('restore-with-files', cms, capture.sha256, recipient.cert, recipient.key,
    owner.id, owner.epoch, target);
  assert.equal(restore.agencyId, owner.id);
  assert.equal(restore.previousEpoch, owner.epoch);
  assert.notEqual(restore.epoch, owner.epoch);
  assert.equal(restore.workspaceFiles, capture.workspaceFiles);
  assert.equal(restore.workspaceBytes, capture.workspaceBytes);
  const file = join(target, path);
  assert.equal(readFileSync(file, 'utf8'), content);
  const stamp = () => {
    const info = statSync(file, { bigint: true });
    return [info.ino, info.mtimeNs, info.ctimeNs];
  };
  const restored = stamp();
  const second = await enroll(target);
  assert.equal(second.epoch, restore.epoch);
  assert.notEqual(first.id, second.id);
  const initialCalls = introspections;
  assert.ok(initialCalls > 0);
  await start(target);
  assert.ok(active.get(first.token).exp > Date.now() / 1000);
  await api(first, '/session', undefined, 401);
  assert.equal((await api(second, '/session')).deviceId, second.id);
  await api({ ...second, epoch: first.epoch }, state, undefined, 409);
  assert.equal((await api(second, '/health')).scheduler, true);
  const verify = async () => {
    const after = await api(second, state);
    for (const field of ['rooms', 'threads', 'agents', 'messages', 'usage', 'runs', 'artifacts', 'jobs', 'approvals']) {
      assert.deepEqual(after[field], before[field], field);
    }
    assert.deepEqual(stamp(), restored);
    assert.equal(readFileSync(file, 'utf8'), content);
  };
  await verify();
  assert.equal((await api(second, runs, request, 201)).id, run.id);
  await api(second, review, decision, 409);
  await delay(500);
  await verify();
  assert.ok(introspections > initialCalls);
  await stop();
  return { platform: process.platform, node: process.version, scope: 'loopback OIDC server, synthetic HTTPS issuer, mock model',
    anonymousStatus: 401, oldDeviceStatus: 401, staleEpochStatus: 409, replayedApprovalStatus: 409,
    epochRotated: true, replacementGrantVerified: true, independentInventoryCheck: true, introspections,
    workspaceFiles: capture.workspaceFiles, workspaceBytes: capture.workspaceBytes, ciphertextSha256: capture.sha256,
    historyPreserved: true, unchangedFile: true, originalInvocations: before.runs[0].invocations, extraInvocations: 0 };
}

let result;
try {
  result = await rehearse();
} finally {
  await stop();
  if (idp?.listening) {
    idp.closeAllConnections();
    await new Promise(resolve => idp.close(resolve));
  }
  assert.equal(dirname(root), resolve(tmpdir()));
  assert.match(basename(root), /^polyloquy-sealed-[a-zA-Z0-9]{6}$/);
  rmSync(root, { recursive: true, maxRetries: 3 });
}
console.log(JSON.stringify(result));
