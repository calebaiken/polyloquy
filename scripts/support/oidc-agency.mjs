// Isolated process fixture for compiled-server rehearsals. Run from the build
// or a verified release. No host provider settings or real owner credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer as httpsServer } from 'node:https';
import { createServer as portProbe } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const runtime = name => import(pathToFileURL(resolve('dist/server', name + '.js')).href);
const { openSslExecutable } = await runtime('agency-backup');
const { protectNewOperatorDirectory } = await runtime('enrollment-vault');
const host = '127.0.0.1';

export async function withTestAgency(exercise, lab) {
  // The optional issuer belongs to the fresh Windows rehearsal cluster.
  // Never pass host configuration, a realm admin, or a refresh token to a child.
  if (lab) {
    assert.equal(process.platform, 'win32');
    assert.match(lab.issuer, /^https:\/\/127\.0\.0\.1:18181\/realms\/polyloquy-e1-[a-f0-9-]{36}$/);
    assert.ok(lab.secret && lab.subject && lab.cert && lab.clients.length === 2);
  }
  const root = mkdtempSync(join(resolve(tmpdir()), 'polyloquy-oidc-lab-'));
  const source = join(root, 'source');
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'ProgramFiles', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'POLYLOQUY_OPENSSL']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const nodeArgs = ['--max-old-space-size=128'];
  const opts = { windowsHide: true, timeout: 30000, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };
  const ssl = args => execFileSync(openSslExecutable(), args, { ...opts, stdio: 'ignore' });
  function certificate(name) {
    const key = join(root, name + '.key'), cert = join(root, name + '.crt');
    ssl(['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=Synthetic ' + name,
      ...(name === 'issuer' || name === 'agency' ? ['-addext', 'subjectAltName=IP:' + host] : []), '-keyout', key, '-out', cert]);
    return { key, cert };
  }
  function operator(directory, command, data) {
    const path = join(root, randomUUID() + '.json');
    writeFileSync(path, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    return JSON.parse(execFileSync(process.execPath, [...nodeArgs, 'dist/server/operator.js', command, path],
      { ...opts, env: { ...env, FORUM_DATA_DIR: directory } }));
  }

  const secret = lab?.secret ?? randomUUID(), subject = lab?.subject ?? randomUUID(), active = new Map();
  let issuer, idp, tls, origin, child, exited, pair, jwk, introspections = 0;
  async function startIssuer() {
    pair = await generateKeyPair('RS256');
    jwk = { ...await exportJWK(pair.publicKey), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
    tls = certificate('issuer');
    idp = httpsServer({ key: readFileSync(tls.key), cert: readFileSync(tls.cert) }, async (req, res) => {
      const base = '/realms/lab/protocol/openid-connect/';
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/realms/lab/.well-known/openid-configuration') {
        const protocol = issuer + '/protocol/openid-connect/';
        return res.end(JSON.stringify({ issuer, authorization_endpoint: protocol + 'auth',
          token_endpoint: protocol + 'token', introspection_endpoint: protocol + 'token/introspect',
          jwks_uri: protocol + 'certs', code_challenge_methods_supported: ['S256'],
          id_token_signing_alg_values_supported: ['RS256'] }));
      }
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
  async function start(directory, reusePort = 0) {
    assert.ok(!child);
    const probe = portProbe();
    probe.listen(reusePort, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    origin = 'http://' + host + ':' + port;
    const pending = spawn(process.execPath, [...nodeArgs, 'dist/server/main.js'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...env, FORUM_AUTH_MODE: 'oidc', FORUM_DATA_DIR: directory, FORUM_PORT: String(port),
        FORUM_OIDC_ISSUER: issuer, FORUM_OIDC_AUDIENCE: 'polyloquy-api',
        FORUM_OIDC_CLIENT_ID: lab ? 'polyloquy-api' : 'inspector',
        FORUM_OIDC_CLIENT_SECRET: secret, NODE_EXTRA_CA_CERTS: tls.cert },
    });
    // A failed spawn emits error without starting a child. Leave cleanup disarmed
    // until the OS confirms the launch so stop() cannot mask that failure.
    await once(pending, 'spawn');
    child = pending;
    exited = once(child, 'exit');
    const [ready] = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => { throw Error('Server exited before readiness'); }),
    ]);
    assert.equal(String(ready).trim(), 'Polyloquy: ' + origin + ' (local only)');
    assert.equal(readFileSync(join(directory, 'forum.sqlite.lock'), 'utf8'), String(child.pid));
    return origin;
  }
  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) assert.ok(child.kill('SIGKILL'));
    await exited;
    child = undefined;
  }
  async function stopIssuer() {
    if (!idp?.listening) return;
    const closed = new Promise(resolve => idp.close(resolve));
    idp.closeAllConnections();
    await closed;
  }
  try {
    await protectNewOperatorDirectory(root);
    mkdirSync(source, { mode: 0o700 });
    if (lab) {
      issuer = lab.issuer;
      tls = { cert: lab.cert };
    } else await startIssuer();
    const owner = operator(source, 'bootstrap-owner', { issuer, subject });
    if (lab) {
      const registrations = lab.clients.map(({ clientId, idpClientId }) =>
        operator(source, 'enroll-device', { clientId, idpClientId, label: 'Isolated installation' }));
      return await exercise({ root, source, env, start, stop, certificate, registrations });
    }
    return await exercise({ root, source, owner, env, enroll, start, stop, certificate, stopIssuer,
      issuerCert: tls.cert, introspections: () => introspections,
      active: device => active.get(device.token)?.exp > Date.now() / 1000,
      openssl: ssl, runNode: args => execFileSync(process.execPath, [...nodeArgs, ...args], opts) });
  } finally {
    await stop();
    await stopIssuer();
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.match(basename(root), /^polyloquy-oidc-lab-[a-zA-Z0-9]{6}$/);
    rmSync(root, { recursive: true, maxRetries: 3 });
  }
}
