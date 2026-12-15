// Shared real loopback TLS edge. Neither test opens a non-loopback listener.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
export async function until(predicate, stage) {
  const end = performance.now() + 10000;
  while (!await predicate()) {
    if (performance.now() >= end) throw Error('Timeout at ' + stage);
    await delay(50);
  }
}
async function port() {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, 'listening');
  const value = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return value;
}
export function boundary(origin, ca, path, headers = {}) {
  return new Promise((ok, fail) => {
    const req = request(origin + path, { ca, headers, agent: false, signal: AbortSignal.timeout(3000) }, res => {
      res.resume();
      res.on('end', () => ok({ status: res.statusCode, cache: res.headers['cache-control'] }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end();
  });
}

export async function startTestProxy({ root, env, nginx, backend, ca }) {
  assert.equal(backend.protocol, 'http:');
  assert.equal(backend.hostname, host);
  assert.match(backend.port, /^[1-9][0-9]{0,4}$/);
  const edge = await port();
  const origin = 'https://' + host + ':' + edge;
  const config = readFileSync('packaging/linux/loopback-https.conf', 'utf8')
    .replaceAll('127.0.0.1:8443', host + ':' + edge).replaceAll('127.0.0.1:4317', backend.host);
  assert.deepEqual(config.match(/\blisten\s+[^;]+;/g), ['listen ' + host + ':' + edge + ' ssl default_server;']);
  const settings = 'daemon off; master_process off; worker_processes 1;\n' +
    'error_log logs/error.log crit; events { worker_connections 128; }\nhttp {\n' + config + '\n}\n';
  mkdirSync(join(root, 'logs'), { mode: 0o700 });
  mkdirSync(join(root, 'temp'), { mode: 0o700 });
  writeFileSync(join(root, 'nginx.conf'), settings, { flag: 'wx', mode: 0o600 });
  const args = ['-p', './', '-c', 'nginx.conf'];
  const options = { env, cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] };
  execFileSync(nginx, [...args, '-t'], { ...options, timeout: 10000 });
  const proxy = spawn(nginx, args, options);
  const exited = once(proxy, 'exit');
  async function close() {
    if (proxy.exitCode === null && proxy.signalCode === null) proxy.kill('SIGKILL');
    await exited;
  }
  try {
    await until(async () => {
      assert.equal(proxy.exitCode, null, 'nginx startup');
      try { return (await boundary(origin, ca, '/api/session')).status === 401; }
      catch (error) { if (error.code !== 'ECONNREFUSED') throw error; return false; }
    }, 'loopback readiness');
    assert.equal(readFileSync(join(root, 'logs/nginx.pid'), 'utf8').trim(), String(proxy.pid));
    return { origin, close };
  } catch (error) {
    await close();
    throw error;
  }
}
