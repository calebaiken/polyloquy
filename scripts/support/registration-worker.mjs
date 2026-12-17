// Disposable enrollment fixture. Only the parent owns the realm and its administrator.
// Input is a private pipe. The only outputs are fixed stage names and bounded status traces.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setDefaultCACertificates } from 'node:tls';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createApp } from '../../dist/server/app.js';
import { openKeycloakEnrollmentAdapters } from '../../dist/server/keycloak-enrollment.js';
import { requireLab } from './enrollment-lab.mjs';

export const cases = ['lost-create', 'lost-update', 'cancel-update'];
export const crashCases = ['crash-create', 'crash-update'];

export function crashPoint(phase, op, status) {
  return phase === 'crash-create' && op === 'create' && status === 201 ||
    phase === 'crash-update' && op === 'enforce' && status === 200;
}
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
  const crashing = crashCases.includes(phase);
  const blocked = phase === 'blocked';
  const fault = crashing || blocked;
  const label = intents[0].label;
  check(process.platform === 'win32' && /^dr-[a-zA-Z0-9]{6}$/.test(basename(root)) &&
    /^keycloak-postgres-runtime-[0-9a-f-]{36}$/.test(basename(dirname(root))) &&
    creator.issuer === issuer && oidc.issuer === issuer && !oidc.testLoopback &&
    (fault ? intents.length === 1 && crashCases.includes(label) && (blocked || label === phase) :
      ['issue', 'recover', 'control'].includes(phase) &&
      isDeepStrictEqual(intents.map(i => i.label), [...cases, 'control'])));
  const directory = fault ? join(root, label) : root;
  setDefaultCACertificates([readFileSync(join(root, 'issuer.crt'), 'utf8')]);
  const base = issuer + '/clients-registrations/default';
  const provider = [], codes = [];
  let name, cancel, admin, orphan;
  let unexpectedDispatch = false;
  const observed = async (url, init) => {
    if (blocked) {
      unexpectedDispatch = true;
      throw Error('Unexpected registration dispatch');
    }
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
    if (crashPoint(phase, op, result.status)) {
      // The disposable worker alone exits. Do not unwind the handler, settle
      // the adapter or close either database after the issuer has committed.
      await result.arrayBuffer();
      writeFileSync(1, JSON.stringify({ phase, pid: process.pid, provider, codes }));
      process.exit(86);
    }
    return phase === 'issue' ? interruptResponse(name, op, result, cancel) : result;
  };
  stage = 'open';
  const runtime = await createApp({
    dbPath: join(directory, 'agency', 'agency.sqlite'), workspaceRoot: join(directory, 'tools'),
    startScheduler: 'after-listen', oidc,
    enrollmentFactory: async (security, context) => {
      const owned = await openKeycloakEnrollmentAdapters(security, {
        issuer, clientId: creator.clientId, secret: creator.secret,
        credentialDirectory: join(directory, 'custody'), fetch: observed,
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
      if (crashing) {
        await post('', intent, 503);
        throw Error('Interrupted worker returned');
      }
      if (blocked) {
        const path = '/' + input.enrollmentId;
        check(/^[a-f0-9-]{36}$/.test(input.enrollmentId));
        await post('', intent, 503);
        await post(path + '/delivery', {}, 409);
        const retired = await post(path + '/retire', {}, 200);
        check(retired.state === 'retired' && !retired.deliveryAvailable && retired.id === input.enrollmentId);
        // Local retirement cannot confirm what the issuer did. A new key
        // must also remain blocked until a trusted reconciliation.
        await post('', { ...intent, requestKey: input.freshKey }, 503);
        check(!unexpectedDispatch);
        continue;
      }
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
