import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createApp } from '../server/app.js';
import { bootstrapOwner, enrollOperatorDevice } from '../server/security.js';
import { Store } from '../server/storage.js';

const script = resolve('scripts/check-private-https.mjs');
const { checkPrivateHttps } = await import(pathToFileURL(script).href);
const { exportNativeSetup } = await import(pathToFileURL(resolve('scripts/export-native-setup.mjs')).href);
const discoveryPath = '/realms/private/.well-known/openid-configuration';
const keysPath = '/realms/private/protocol/openid-connect/certs';
const getResult = (stage: string, reason?: string) => ({ status: stage === 'complete' ? 'PASS' : 'FAIL', stage, ...(reason && { reason }) });
type Reply = (req: IncomingMessage, res: ServerResponse) => void;

function certificate(root: string, name: string, san: string) {
  const gitOpenSSL = join(process.env.ProgramW6432 ?? process.env.ProgramFiles ?? '', 'Git', 'usr', 'bin', 'openssl.exe');
  const openssl = process.platform === 'win32' && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl';
  const key = join(root, name + '.key');
  const cert = join(root, name + '.pem');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Polyloquy test', '-addext', 'subjectAltName=' + san, '-keyout', key, '-out', cert],
    { stdio: 'pipe', windowsHide: true, timeout: 15000 });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function listen(server: Server) {
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => { server.off('error', fail); ok(); });
  });
  return 'https://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function stop(server?: Server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

describe('trusted private HTTPS setup', { concurrency: false }, () => {
  let root: string, setup: Record<string, string | number>, ca: Buffer;
  let agency: Server, provider: Server;
  let app: Awaited<ReturnType<typeof createApp>>;
  let agencyReply: Reply | undefined, issuerReply: Reply | undefined;
  let issuer: string, origin: string;
  const requests: { method?: string; path?: string; credentials: boolean }[] = [];
  const signer = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
  const publicKey = { ...signer, kid: 'fixture-rs256', use: 'sig', alg: 'RS256' };
  const metadata = () => ({
    issuer,
    authorization_endpoint: issuer + '/protocol/openid-connect/auth',
    token_endpoint: issuer + '/protocol/openid-connect/token',
    introspection_endpoint: issuer + '/protocol/openid-connect/token/introspect',
    jwks_uri: issuer + '/protocol/openid-connect/certs',
    code_challenge_methods_supported: ['S256'],
    id_token_signing_alg_values_supported: ['RS256'],
  });
  const observe = (req: IncomingMessage) => requests.push({ method: req.method, path: req.url,
    credentials: ['authorization', 'cookie', 'proxy-authorization'].some(header => header in req.headers) });
  const check = (patch = {}, overrides = {}) => checkPrivateHttps(JSON.stringify({ ...setup, ...patch }), { ca, ...overrides });

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'polyloquy-private-https-'));
    const material = certificate(root, 'fixture', 'IP:127.0.0.1');
    ca = material.cert;
    provider = createServer(material, (req, res) => {
      observe(req);
      if (issuerReply) return issuerReply(req, res);
      if (req.url === discoveryPath) return json(res, 200, metadata());
      if (req.url === keysPath) return json(res, 200, { keys: [publicKey] });
      json(res, 404, {});
    });
    issuer = (await listen(provider)) + '/realms/private';
    const database = join(root, 'agency.sqlite');
    const store = new Store(database);
    let grant;
    try {
      bootstrapOwner(store, { issuer, subject: 'private-preflight-owner' });
      grant = enrollOperatorDevice(store, { clientId: 'polyloquy-device-' + randomUUID(), label: 'Windows fixture' });
    } finally { store.close(); }
    app = await createApp({ dbPath: database, workspaceRoot: join(root, 'workspaces'), startScheduler: false,
      oidc: { issuer, audience: 'polyloquy-api', introspectionClientId: 'fixture', introspectionSecret: randomUUID() } });
    agency = createServer(material, (req, res) => {
      observe(req);
      if (agencyReply) return agencyReply(req, res);
      // Only forward the session route, using the loopback Host the agency expects.
      if (req.url !== '/api/session' || req.method !== 'GET') return json(res, 404, {});
      void app.app.inject({ method: 'GET', url: '/api/session', headers: { host: '127.0.0.1' } }).then(reply => {
        res.writeHead(reply.statusCode, { 'content-type': String(reply.headers['content-type']) });
        res.end(reply.body);
      }, () => json(res, 500, {}));
    });
    origin = await listen(agency);
    setup = exportNativeSetup(database, { origin, deviceId: grant.id, platform: 'windows', redirectUri: 'http://127.0.0.1:18080/callback' });
  });
  after(async () => {
    await stop(agency);
    await stop(provider);
    if (app) await app.app.close();
    if (root && dirname(resolve(root)) === resolve(tmpdir()) && /^polyloquy-private-https-/.test(basename(root))) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses an exported active binding and real agency authentication gate without sending credentials', async () => {
    requests.length = 0;
    assert.deepEqual(await check(), getResult('complete'));
    const paths = ['/api/session', discoveryPath, keysPath];
    assert.deepEqual(requests, paths.map(path => ({ method: 'GET', path, credentials: false })));
    const count = app.store.db.prepare("SELECT COUNT(*) AS count FROM events WHERE type='security.auth_denied'").get();
    assert.equal(count?.count, 1);
  });

  it('rejects untrusted certificates and wrong hostnames before sending an HTTP request', async () => {
    requests.length = 0;
    assert.deepEqual(await checkPrivateHttps(JSON.stringify(setup)), getResult('agency', 'certificate'));
    const wrong = certificate(root, 'wrong-name', 'DNS:wrong-name.invalid');
    let received = 0;
    const other = createServer(wrong, (_req, res) => { received++; json(res, 200, {}); });
    const otherOrigin = await listen(other);
    try {
      assert.deepEqual(await check({ origin: otherOrigin }, { ca: wrong.cert }), getResult('agency', 'certificate'));
    } finally { await stop(other); }
    assert.deepEqual(await check({ origin: otherOrigin }), getResult('agency', 'connection'));
    assert.equal(received, 0);
    assert.equal(requests.length, 0);
  });

  it('requires the agency authentication response and never follows a redirect', async () => {
    for (const [status, payload] of [[200, {}], [401, { error: 'unrelated service' }], [403, {}]] as const) {
      agencyReply = (_req, res) => json(res, status, payload);
      try { assert.deepEqual(await check(), getResult('agency')); } finally { agencyReply = undefined; }
    }
    requests.length = 0;
    agencyReply = (_req, res) => { res.writeHead(302, { location: issuer + '/unused' }); res.end(); };
    try { assert.deepEqual(await check(), getResult('agency')); } finally { agencyReply = undefined; }
    assert.deepEqual(requests.map(r => r.path), ['/api/session']);
  });

  it('pins issuer and endpoint URLs and checks the provider advertises S256 and RS256', async () => {
    for (const patch of [
      { issuer: issuer + '-other' }, { authorization_endpoint: origin + '/unused' },
      { token_endpoint: origin + '/unused' }, { jwks_uri: origin + '/unused' },
      { introspection_endpoint: origin + '/unused' }, { code_challenge_methods_supported: ['plain'] },
      { id_token_signing_alg_values_supported: ['HS256'] },
    ]) {
      requests.length = 0;
      issuerReply = (_req, res) => json(res, 200, { ...metadata(), ...patch });
      try { assert.deepEqual(await check(), getResult('discovery')); } finally { issuerReply = undefined; }
      assert.deepEqual(requests.map(r => r.path), ['/api/session', discoveryPath]);
    }
  });

  it('requires a usable public RSA signing key and rejects private key material', async () => {
    for (const keys of [[], [{ ...publicKey, use: 'enc' }], [{ ...publicKey, n: 'AQAB' }],
      [{ ...publicKey, d: 'fixture-marker' }], [{ ...publicKey, alg: 'RS512' }]]) {
      issuerReply = (req, res) => json(res, 200, req.url === discoveryPath ? metadata() : { keys });
      try { assert.deepEqual(await check(), getResult('jwks')); } finally { issuerReply = undefined; }
    }
  });

  it('bounds oversized or stalled responses', async () => {
    agencyReply = (_req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(' '.repeat(524288)); };
    try { assert.deepEqual(await check(), getResult('agency')); } finally { agencyReply = undefined; }
    agencyReply = () => {};
    const start = Date.now();
    try { assert.deepEqual(await check({}, { timeoutMs: 200 }), getResult('agency', 'timeout')); } finally { agencyReply = undefined; }
    assert(Date.now() - start < 3000);
  });

  it('refuses invalid setup before network I/O', async () => {
    requests.length = 0;
    for (const patch of [{ origin: 'http://127.0.0.1' }, { issuer: issuer + '?extra' }, { ticket: 'private-marker' },
      { platform: 'windows', redirectUri: 'https://example.invalid/callback' }]) {
      assert.deepEqual(await check(patch), getResult('input'));
    }
    const duplicate = JSON.stringify(setup).replace('{', '{"origin":"https://example.invalid",');
    assert.deepEqual(await checkPrivateHttps(duplicate, { ca }), getResult('input'));
    assert.equal(requests.length, 0);
  });

  it('runs the public CLI with system trust, redacted output, and no CA override', async () => {
    const file = join(root, 'setup.json');
    writeFileSync(file, JSON.stringify(setup));
    async function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
      const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        ['SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'].includes(name.toUpperCase())));
      const child = spawn(process.execPath, args, { env: { ...cleanEnv, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', part => { stdout += part; });
      child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
      const exit = await new Promise<number | null>((ok, fail) => { child.once('error', fail); child.once('close', ok); });
      assert.equal(exit, 1);
      const output = (stdout + stderr).trim();
      assert(!output.includes('private-preflight-owner') && !output.includes(root));
      return JSON.parse(output);
    }
    assert.deepEqual(await cli(['--use-system-ca', script, file]), getResult('agency', 'certificate'));
    assert.deepEqual(await cli(['--use-system-ca', script, file], { NODE_TLS_REJECT_UNAUTHORIZED: '0' }), getResult('environment'));
    assert.deepEqual(await cli(['--use-system-ca', script, file], { NODE_EXTRA_CA_CERTS: join(root, 'fixture.pem') }), getResult('environment'));
  });
});
