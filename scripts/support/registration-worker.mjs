// Disposable enrollment fixture. Only the parent owns the realm and its administrator.
// Input is a private pipe. The only outputs are fixed stage names and bounded status traces.
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setDefaultCACertificates } from 'node:tls';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createApp } from '../../dist/server/app.js';
import { openKeycloakEnrollmentAdapters } from '../../dist/server/keycloak-enrollment.js';
import { requireLab } from './enrollment-lab.mjs';

export const cases = ['lost-create', 'lost-update', 'cancel-update'];
function check(ok) { if (!ok) throw Error('Registration fixture failed'); }

// The fault is applied only after the real issuer has replied successfully.
// Buffer the late PUT body before aborting to exercise a completed response
// which is still readable after its caller has withdrawn permission to finish.
export async function interruptResponse(name, operation, response, controller) {
  if (name === 'lost-create' && operation === 'create' && response.status === 201 ||
      name === 'lost-update' && operation === 'enforce' && response.status === 200) {
    await response.arrayBuffer();
    throw Error('Discarded provider response');
  }
  if (name === 'cancel-update' && operation === 'enforce' && response.status === 200) {
    const body = await response.arrayBuffer();
    controller.abort();
    return new Response(body, { status: 200, headers: response.headers });
  }
  return response;
}

let stage = 'binding';
async function run(input) {
  const { issuer, phase, creator, oidc, session, intents } = input;
  requireLab({ ...input, check });
  const root = realpathSync.native(process.cwd());
  check(process.platform === 'win32' && /^dr-[a-zA-Z0-9]{6}$/.test(basename(root)) &&
    /^keycloak-postgres-runtime-[0-9a-f-]{36}$/.test(basename(dirname(root))) &&
    ['issue', 'recover', 'control'].includes(phase) && creator.issuer === issuer && oidc.issuer === issuer &&
    !oidc.testLoopback && isDeepStrictEqual(intents.map(i => i.label), [...cases, 'control']));
  setDefaultCACertificates([readFileSync(join(root, 'issuer.crt'), 'utf8')]);
  const base = issuer + '/clients-registrations/default';
  const provider = [], codes = [];
  let name, cancel, admin, orphan;
  const observed = async (url, init) => {
    const member = url.startsWith(base + '/') && /^polyloquy-device-[a-f0-9-]{36}$/.test(url.slice(base.length + 1));
    const op = url === issuer + '/protocol/openid-connect/token' && init.method === 'POST' ? 'token'
      : url === base && init.method === 'POST' ? 'create'
      : member && init.method === 'PUT' ? 'enforce'
      : member && !init.method ? 'read'
      : member && init.method === 'DELETE' ? 'remove' : '';
    check(op && init.redirect === 'error');
    if (phase === 'recover') {
      check(name === 'cancel-update' && url === base + '/' + orphan && ['read', 'remove'].includes(op));
    } else check(op !== 'remove');
    const result = await fetch(url, init);
    provider.push([op, result.status]);
    return phase === 'issue' ? interruptResponse(name, op, result, cancel) : result;
  };
  stage = 'open';
  const runtime = await createApp({
    dbPath: join(root, 'agency', 'agency.sqlite'), workspaceRoot: join(root, 'tools'),
    startScheduler: 'after-listen', oidc,
    enrollmentFactory: async (security, context) => {
      const owned = await openKeycloakEnrollmentAdapters(security, {
        issuer, clientId: creator.clientId, secret: creator.secret,
        credentialDirectory: join(root, 'custody'), fetch: observed,
        enforceNativeRevocationOnCreate: true, allowPendingRetirement: phase === 'recover',
      }, context);
      admin = owned.provision;
      return { ...owned, provision: { issuer, create: (target, signal) =>
        admin.create(target, AbortSignal.any([signal, cancel.signal])) } };
    },
  });
  const post = async (path, payload, status) => {
    const response = await runtime.app.inject({ method: 'POST', url: '/api/enrollments' + path, headers: session, payload });
    codes.push(response.statusCode);
    check(response.statusCode === status && !response.body.includes('registrationAccessToken'));
    const data = response.json();
    check(!Object.hasOwn(data, 'ticket') || phase === 'control' && status === 200 && path.endsWith('/delivery'));
    return data;
  };
  try {
    stage = 'session';
    check((await runtime.app.inject({ url: '/api/session', headers: session })).statusCode === 200);
    for (const intent of intents) {
      name = intent.label;
      if ((name === 'control') !== (phase === 'control')) continue;
      cancel = new AbortController();
      stage = name;
      if (phase === 'issue') {
        await post('', intent, 503);
        check(cancel.signal.aborted === (name === 'cancel-update'));
        continue;
      }
      if (phase === 'recover') await wait(1100); // respect the normal admission bucket
      const replay = await post('', intent, 200);
      const path = '/' + replay.id;
      check(replay.label === name);
      if (phase === 'control') {
        check(replay.state === 'ready' && replay.deliveryAvailable === true);
        const first = await post(path + '/delivery', {}, 200);
        check(first.enrollmentId === replay.id && /^[a-zA-Z0-9_-]{43}$/.test(first.ticket));
      } else {
        check(replay.state === 'uncertain' && replay.deliveryAvailable === false);
      }
      await post(path + '/delivery', {}, 409);
      const retire = await post(path + '/retire', {}, 200);
      check(retire.state === 'retired' && !retire.deliveryAvailable && retire.id === replay.id);
      if (name === 'cancel-update') {
        stage = 'orphan';
        orphan = replay.clientId;
        const ack = await admin.retireUnconsumed(replay.id, cancel.signal);
        check(ack.state === 'delete_acknowledged' && ack.absenceVerified === false);
      }
    }
    stage = 'closed';
    check(runtime.store.db.prepare('SELECT count(*) AS n FROM security_devices').get().n === 1);
    return { phase, pid: process.pid, provider, codes };
  } finally {
    await runtime.app.close();
  }
}

if (import.meta.main) {
  try {
    const input = readFileSync(0, 'utf8');
    check(input.length < 32768);
    const result = await run(JSON.parse(input));
    process.stdout.write(JSON.stringify(result));
  } catch {
    process.stdout.write(JSON.stringify({ failed: stage }));
    process.exitCode = 1;
  }
}
