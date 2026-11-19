import { createPublicKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { Agent, request } from 'node:https';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const maxSetup = 4096;
const maxResponse = 65536;
const totalTimeout = 15000;
const setupFields = ['version', 'origin', 'issuer', 'redirectUri', 'clientId', 'ownerSubject', 'agencyId', 'epoch', 'accountId', 'workspaceId', 'platform'];
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const loopbackNames = new Set(['localhost', '127.0.0.1', '[::1]']);

function requireCondition(condition) {
  if (!condition) throw new Error('Check failed');
}

// JSON.parse validates syntax. The token pass catches duplicate member names,
// including escaped equivalents, before different parsers can select a value.
function parseObject(text, nativeSetup = false) {
  const value = JSON.parse(text);
  requireCondition(value !== null && typeof value === 'object' && !Array.isArray(value));
  const containers = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    const token = match[0];
    if (token === '{' || token === '[') {
      requireCondition(containers.length < 64);
      containers.push(token === '{' ? new Set() : null);
    } else if (token === '}' || token === ']') {
      containers.pop();
    } else if (token.endsWith(':')) {
      const member = JSON.parse(token.slice(0, -1));
      const names = containers.at(-1);
      requireCondition(names && !names.has(member));
      names.add(member);
      if (nativeSetup && member === 'version') {
        requireCondition(/^[\t\r\n ]*1[\t\r\n ]*[,}]/.test(text.slice(match.index + token.length)));
      }
    }
  }
  return value;
}

function parseSetup(text) {
  requireCondition(typeof text === 'string' && Buffer.byteLength(text) <= maxSetup);
  const value = parseObject(text, true);
  requireCondition(Object.keys(value).length === setupFields.length && value.version === 1);
  for (const field of setupFields.slice(1)) {
    const item = value[field];
    requireCondition(typeof item === 'string' && item.length > 0 && item.length <= 1024 && !/[\x00-\x20\x7f]/.test(item));
  }
  requireCondition(/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/.test(value.clientId) && value.ownerSubject.length <= 256);
  requireCondition([value.agencyId, value.epoch, value.accountId, value.workspaceId].every(id => uuid.test(id)));
  const origin = new URL(value.origin);
  const issuer = new URL(value.issuer);
  for (const url of [origin, issuer]) {
    requireCondition(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash);
  }
  requireCondition(value.origin === origin.origin || value.origin === origin.origin + '/');
  requireCondition(value.issuer === issuer.origin + issuer.pathname && /^\/realms\/[a-zA-Z0-9_-]{1,80}$/.test(issuer.pathname));
  if (value.platform === 'windows') {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/callback$/.exec(value.redirectUri);
    requireCondition(match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535);
  } else {
    requireCondition(value.platform === 'ios' && value.redirectUri === 'app.polyloquy:/callback');
  }
  return { origin: origin.origin, issuer: issuer.href };
}

function safeEnvironment() {
  const forbidden = [
    'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
    'OPENSSL_CONF', 'OPENSSL_MODULES', 'SSLKEYLOGFILE', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE',
  ];
  return forbidden.every(name => !process.env[name]) &&
    (process.env.NODE_TLS_REJECT_UNAUTHORIZED === undefined || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '1');
}

async function getJson(url, status, agent, signal, limit = maxResponse) {
  const response = await new Promise((accept, reject) => {
    const req = request(url, {
      method: 'GET', agent, signal, maxHeaderSize: 16384, rejectUnauthorized: true,
      headers: { accept: 'application/json, application/jwk-set+json', 'accept-encoding': 'identity' },
    }, accept);
    req.once('error', reject);
    req.end();
  });
  try {
    const type = response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
    requireCondition(response.statusCode === status && (type === 'application/json' || type === 'application/jwk-set+json'));
    requireCondition(!response.headers['content-encoding'] || response.headers['content-encoding'].toLowerCase() === 'identity');
    const declared = response.headers['content-length'];
    requireCondition(declared === undefined || Number(declared) <= limit);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      requireCondition(bytes <= limit);
      chunks.push(chunk);
    }
    requireCondition(response.complete);
    return parseObject(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    response.destroy();
  }
}

function advertised(values, item) {
  return Array.isArray(values) && values.every(value => typeof value === 'string') && values.includes(item);
}

// Report only named transport categories. Node errors can contain the full URL,
// certificate chain or host information, which do not belong in a shared report.
function transportFailure(error) {
  const code = error?.code;
  if (code === 'ABORT_ERR' || code === 'ETIMEDOUT') return 'timeout';
  if (['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_REVOKED', 'CERT_UNTRUSTED'].includes(code)) return 'certificate';
  if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'].includes(code)) return 'connection';
  return undefined;
}

function checkDiscovery(metadata, issuer, protocol) {
  requireCondition(metadata.issuer === issuer &&
    metadata.authorization_endpoint === protocol + '/auth' &&
    metadata.token_endpoint === protocol + '/token' &&
    metadata.jwks_uri === protocol + '/certs');
  requireCondition(!Object.hasOwn(metadata, 'introspection_endpoint') || metadata.introspection_endpoint === protocol + '/token/introspect');
  requireCondition(advertised(metadata.code_challenge_methods_supported, 'S256'));
  requireCondition(advertised(metadata.id_token_signing_alg_values_supported, 'RS256'));
}

function publicInteger(encoded, maxBytes) {
  requireCondition(typeof encoded === 'string' && /^[A-Za-z0-9_-]+$/.test(encoded) && encoded.length <= Math.ceil(maxBytes * 4 / 3));
  const bytes = Buffer.from(encoded, 'base64url');
  requireCondition(bytes.length > 0 && bytes[0] !== 0 && bytes.toString('base64url') === encoded);
  return bytes;
}

function checkKeys(jwks) {
  requireCondition(Array.isArray(jwks.keys) && jwks.keys.length > 0 && jwks.keys.length <= 128);
  const usable = new Set();
  for (const key of jwks.keys) {
    requireCondition(key !== null && typeof key === 'object' && !Array.isArray(key));
    requireCondition(!['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(name => Object.hasOwn(key, name)) && key.kty !== 'oct');
    if (key.kty !== 'RSA' || (key.use !== undefined && key.use !== 'sig') || (key.alg !== undefined && key.alg !== 'RS256')) continue;
    if (key.key_ops !== undefined && !advertised(key.key_ops, 'verify')) continue;
    requireCondition(typeof key.kid === 'string' && key.kid.length > 0 && key.kid.length <= 256 && !usable.has(key.kid));
    const modulus = publicInteger(key.n, 1024);
    const exponent = publicInteger(key.e, 8);
    requireCondition((modulus.at(-1) & 1) === 1 && (exponent.at(-1) & 1) === 1 && (exponent.length > 1 || exponent[0] >= 3));
    const rsa = createPublicKey({ key: { kty: 'RSA', n: key.n, e: key.e }, format: 'jwk' });
    requireCondition(rsa.asymmetricKeyDetails.modulusLength >= 2048);
    usable.add(key.kid);
  }
  requireCondition(usable.size > 0);
}

/** Check public HTTPS metadata only. The CLI accepts no transport overrides.
 * Imported fixtures may trust their own CA on loopback or shorten the deadline. */
export async function checkPrivateHttps(setupText, { ca, timeoutMs = totalTimeout } = {}) {
  let stage = 'environment';
  let agent;
  try {
    requireCondition(safeEnvironment());
    stage = 'input';
    const { origin, issuer } = parseSetup(setupText);
    requireCondition(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= totalTimeout);
    if (ca !== undefined) requireCondition([origin, issuer].every(value => loopbackNames.has(new URL(value).hostname)));
    const signal = AbortSignal.timeout(timeoutMs);
    // An owned direct agent avoids a process-wide agent, pooled cookies,
    // automatic proxy selection and ambient proxy credentials.
    agent = new Agent({ keepAlive: false, proxyEnv: {}, rejectUnauthorized: true, minVersion: 'TLSv1.2', ...(ca === undefined ? {} : { ca }) });
    stage = 'agency';
    const denial = await getJson(origin + '/api/session', 401, agent, signal, 4096);
    requireCondition(Object.keys(denial).length === 1 && denial.error === 'Authentication required or session unavailable');
    stage = 'discovery';
    const protocol = issuer + '/protocol/openid-connect';
    checkDiscovery(await getJson(issuer + '/.well-known/openid-configuration', 200, agent, signal), issuer, protocol);
    stage = 'jwks';
    checkKeys(await getJson(protocol + '/certs', 200, agent, signal));
    return { status: 'PASS', stage: 'complete' };
  } catch (error) {
    const reason = transportFailure(error);
    return reason ? { status: 'FAIL', stage, reason } : { status: 'FAIL', stage };
  } finally {
    agent?.destroy();
  }
}

function readSetup(path) {
  const filename = resolve(path);
  // Do not open UNC shares or Windows named devices to obtain an input file.
  requireCondition(!filename.startsWith('\\\\'));
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    requireCondition(stat.isFile() && stat.size > 0 && stat.size <= maxSetup);
    const buffer = Buffer.alloc(maxSetup + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    requireCondition(size === stat.size);
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
  } finally {
    closeSync(fd);
  }
}

async function cli() {
  if (!safeEnvironment() || !process.execArgv.includes('--use-system-ca') ||
      !process.execArgv.every(flag => flag === '--use-system-ca' || /^--max-old-space-size=\d+$/.test(flag))) {
    return { status: 'FAIL', stage: 'environment' };
  }
  try {
    requireCondition(process.argv.length === 3);
    return await checkPrivateHttps(readSetup(process.argv[2]));
  } catch {
    return { status: 'FAIL', stage: 'input' };
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await cli();
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}
