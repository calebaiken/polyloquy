// The issuer is stopped during capture and restarted only in isolation.
// No real installation, provider key or production realm is used.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../dist/server/app.js';
import { Store } from '../../dist/server/storage.js';
import { bootstrapOwner, enrollOperatorDevice } from '../../dist/server/security.js';
import { openSslExecutable } from '../../dist/server/agency-backup.js';
import { installationClient } from '../keycloak-profile.mjs';
import { until } from './loopback-proxy.mjs';

const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
export async function verifyIdentityRestore(context) {
  const { cluster, issuer, realm, ownerId, clientId, clientInternalId, apiSecret, apiClientId,
    redirect, check, caseOf, admin, renewAdmin, authorization, exchange, request, formPost, recoveryWork } = context;
  const { folder, sql, emulated = false } = cluster;
  const source = join(folder, 'agency'), target = join(folder, 'restored');
  const scratch = join(folder, 'scratch'), archive = join(folder, 'archive');
  const secrets = cluster.secrets ?? folder;
  const key = join(secrets, 'test.key'), cert = join(secrets, 'test.crt');
  const input = join(folder, 'source.json'), output = join(folder, 'target.json');
  const config = { ...cluster.config, issuer, subject: ownerId };
  const rejected = () => join(folder, 'refused-' + randomUUID().slice(0, 8));
  function backup(expect, ...args) {
    const result = spawnSync(process.execPath, ['--max-old-space-size=128', 'dist/server/agency-backup.js', ...args],
      { windowsHide: true, timeout: emulated ? 420000 : 90000, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    check(result.status === (expect ? 0 : 1), 'Unexpected ' + args[0] + ' result' +
      (result.stderr?.startsWith('Identity database precondition') ? ' at PostgreSQL' : ''));
    if (expect) return JSON.parse(result.stdout);
    check(result.stdout === '' && !result.stderr.includes(ownerId), 'Unexpected rejected recovery output');
    return result.stderr;
  }
  const appAt = directory => createApp({ dbPath: join(directory, 'forum.sqlite'), workspaceRoot: join(directory, 'workspaces'),
    oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret } });
  function api(app, bearer, binding) {
    return async (path, body, expected = 200, method = body ? 'POST' : 'GET') => {
      const reply = await app.app.inject({ method, url: '/api' + path, headers: {
        authorization: 'Bearer ' + bearer, 'x-polyloquy-agency': binding.id, 'x-polyloquy-epoch': binding.epoch,
        'x-polyloquy-workspace': binding.workspaceId,
      }, ...(body ? { payload: body } : {}) });
      check(reply.statusCode === expected, 'Unexpected agency response ' + reply.statusCode + ' at ' + path.split(/[/?]/)[1]);
      return reply.json();
    };
  }
  const service = context.service;
  if (service) check(emulated && recoveryWork, 'Service recovery requires the isolated work fixture');
  async function openRestored(installations) {
    if (service) return service.open(installations);
    const app = await appAt(target);
    return { api: (token, session) => api(app, token, session), close: () => app.app.close() };
  }
  check(/^[a-f0-9-]{36}$/.test(clientInternalId), 'Unexpected client identifier');
  let peer, work, interrupted;
  const sessionCount = recoveryWork ? '2' : '1';
  const sessions = database => {
    const ids = [clientInternalId, ...(peer ? [peer.clientInternalId] : [])];
    const counts = ids.map(id => sql(database, "SELECT count(*) FROM public.offline_client_session WHERE client_id='" + id + "';"));
    return counts.every(n => n === '1') ? String(ids.length) : counts.every(n => n === '0') ? '0' : 'inconsistent';
  };
  async function active(token) {
    const reply = await request(issuer + '/protocol/openid-connect/token/introspect',
      formPost({ client_id: apiClientId, client_secret: apiSecret, token }));
    check(reply.status === 200 && typeof reply.json().active === 'boolean', 'Introspection unavailable');
    return reply.json().active;
  }
  const empty = () => sql(cluster.target, "SELECT count(*) FROM pg_tables WHERE schemaname='public';") === '0';
  let binding, first, room, thread, run, plan, before, state, workspacePath, capture, restore;
  const fileText = 'Deterministic approved mock result.';
  await caseOf('original owner MFA, protected agency history and approved file', async () => {
    mkdirSync(source);
    mkdirSync(scratch);
    if (recoveryWork) {
      const name = 'polyloquy-device-' + randomUUID();
      const clients = 'realms/' + realm + '/clients';
      await admin(clients, 'POST', installationClient(name, redirect));
      const [match] = await admin(clients + '?clientId=' + name);
      check(match.enabled && match.clientId === name && /^[a-f0-9-]{36}$/.test(match.id) &&
        match.id !== clientInternalId, 'Unexpected peer registration');
      peer = { clientId: name, clientInternalId: match.id };
    }
    const store = new Store(join(source, 'forum.sqlite'));
    try {
      binding = bootstrapOwner(store, { issuer, subject: ownerId });
      enrollOperatorDevice(store, { clientId, idpClientId: clientInternalId, label: 'Disposable original' });
      if (peer) enrollOperatorDevice(store, { clientId:peer.clientId, idpClientId:peer.clientInternalId,
        label: 'Disposable peer' });
    } finally { store.close(); }
    const response = await exchange(await authorization());
    check(response.status === 200, 'Original login refused');
    first = response.json();
    if (peer) {
      const grant = { client_id: peer.clientId };
      const other = await exchange(await authorization(grant), grant);
      check(other.status === 200, 'Peer login refused');
      peer.session = other.json();
    }
    if (emulated) {
      // Warm the live issuer endpoints on the emulated CPU. The compiled
      // API retains its own JWKS validation and introspection deadlines.
      check((await request(issuer + '/protocol/openid-connect/certs')).status === 200 &&
        await active(first.access_token), 'Original issuer readiness');
    }
    const app = await appAt(source);
    try {
      const send = api(app, first.access_token, binding);
      room = await send('/rooms', { name: 'Recovery lab' }, 201);
      const base = '/rooms/' + room.id;
      thread = await send(base + '/threads', { title: 'One committed result' }, 201);
      const agent = await send(base + '/agents', { label: 'Reviewer', modelId: 'mock-alpha' }, 201);
      plan = { requestKey: randomUUID(), mode: 'manual', prompt: 'Save one result [tool:write]',
        participants: [{ agentId: agent.id, expectedMockVersion: agent.version }], limits: { maxInvocations: 2, maxRetries: 0 } };
      run = await send('/threads/' + thread.id + '/runs', plan, 201);
      state = '/state?roomId=' + room.id + '&threadId=' + thread.id;
      let action;
      await until(async () => (action = (await send(state)).approvals[0])?.state === 'pending', 'exact action');
      assert.equal(action.tool, 'workspace.write_file');
      assert.deepEqual(action.args, { path: 'mock-result.txt', content: fileText });
      await send('/approvals/' + action.id, { decision: 'approve', digest: action.digest });
      await until(async () => (before = await send(state)).runs[0].state === 'completed', 'completed run');
      workspacePath = join('workspaces', room.id, 'mock-result.txt');
      assert.equal(readFileSync(join(source, workspacePath), 'utf8'), fileText);
      assert.equal(before.usage.length, 2);
      assert.equal(before.artifacts.length, 1);
      if (peer) work = await recoveryWork.prepareWork({ peer, send, api, app, binding, before, agent, room, thread });
    } finally { await app.app.close(); }
    if (peer) interrupted = recoveryWork.interruptWork({ directory:source, issuer, audience:apiClientId,
      secret:apiSecret, bearer:first.access_token, binding, work, check });
    return { usage: before.usage.length, artifacts: before.artifacts.length, approvedFile: true,
      ...(peer ? { preRevoked: 1, crashedDuringStream: true } : {}) };
  });
  await caseOf('online identity capture refused, stopped recovery point encrypted', async () => {
    const recipient = spawnSync(openSslExecutable(), ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=Disposable recovery recipient', '-keyout', key, '-out', cert], { windowsHide: true, stdio: 'ignore' });
    check(recipient.status === 0, 'Disposable recipient generation failed');
    writeFileSync(input, JSON.stringify({ ...config, action: 'capture', database: cluster.source }), { flag:'wx' });
    writeFileSync(output, JSON.stringify({ ...config, action: 'restore-to-empty', database: cluster.target }), { flag:'wx' });
    const refused = rejected();
    const online = backup(false, 'capture-with-identity', source, scratch, cert, refused, input);
    check(online.startsWith('Identity database precondition') && !existsSync(refused), 'Connected issuer not refused cleanly');
    await cluster.stopIdentity();
    check(sessions(cluster.source) === sessionCount, 'Missing persisted installation session before capture');
    capture = backup(true, 'capture-with-identity', source, scratch, cert, archive, input);
    assert.deepEqual(readdirSync(scratch), []);
    assert.deepEqual(readdirSync(archive), ['agency-with-identity.cms']);
    const sealed = join(archive, 'agency-with-identity.cms');
    check(sha(sealed) === capture.sha256 && capture.identityBytes > 0 && capture.workspaceFiles === 1 &&
      capture.epoch === binding.epoch && capture.agencyId === binding.id, 'Capture binding mismatch');
    const data = readFileSync(sealed);
    check(!data.includes(ownerId) && !data.includes(fileText) && !data.includes(apiSecret), 'Unexpected plaintext');
    return { liveCaptureRefused: true, scratchEmpty: true, bytes: capture.identityBytes, sha256: capture.sha256 };
  });
  await caseOf('wrong digest, old format, mismatched subject and populated target refused, clean database restored', async () => {
    const cms = join(archive, 'agency-with-identity.cms');
    const args = [cms, capture.sha256, cert, key, binding.id, binding.epoch];
    const wrong = join(folder, 'wrong.json');
    writeFileSync(wrong, JSON.stringify({ ...config, action:'restore-to-empty', database:cluster.target, subject:randomUUID() }), { flag:'wx' });
    check(empty(), 'Destination was not empty');
    const bad = [cms, '0'.repeat(64), ...args.slice(2)];
    for (const invoke of [
      path => backup(false, 'restore-with-identity', ...bad, path, output),
      path => backup(false, 'restore-with-files', ...args, path),
      path => backup(false, 'restore-with-identity', ...args, path, wrong),
    ]) {
      const path = rejected();
      invoke(path);
      check(empty() && !existsSync(path), 'Failed recovery published data');
    }
    restore = backup(true, 'restore-with-identity', ...args, target, output);
    assert.deepEqual(readdirSync(target).sort(), ['forum.sqlite','workspaces']);
    check(restore.previousEpoch === binding.epoch && restore.epoch !== binding.epoch &&
      capture.identityBytes === restore.identityBytes && sessions(cluster.target) === sessionCount, 'Incomplete identity restore');
    const again = rejected();
    const conflict = backup(false, 'restore-with-identity', ...args, again, output);
    check(conflict.startsWith('Identity database precondition') && !existsSync(again) && sessions(cluster.target) === sessionCount,
      'Populated destination reused');
    return { refused: 4, epochChanged: true, sessionsBeforeRetirement: Number(sessionCount), restoredBytes: restore.identityBytes };
  });
  await caseOf('restored identity, copied grant refused before provider logout, old refresh denied', async () => {
    await cluster.startIdentity(cluster.target);
    await renewAdmin();
    const user = await admin('realms/' + realm + '/users/' + ownerId);
    check(user.id === ownerId && user.totp, 'Restored owner factor missing');
    const copiedTokenActiveAtProvider = await active(first.access_token);
    const installations = [{ clientId, clientInternalId, session:first }, ...(peer ? [peer] : [])];
    const rotate = emulated || !!peer;
    const refresh = device => request(issuer + '/protocol/openid-connect/token',
      formPost({ client_id: device.clientId, grant_type: 'refresh_token', refresh_token: device.session.refresh_token }));
    const restored = await openRestored(installations);
    try {
      for (const device of installations) {
        if (rotate) {
          // Emulated recovery can outlast the access token. Exercise the restored
          // provider session even for a device previously denied by the agency.
          const rotated = await refresh(device);
          check(rotated.status === 200, 'Restored provider session unavailable');
          const session = rotated.json();
          check(session.refresh_token && session.refresh_token !== device.session.refresh_token &&
            session.access_token !== device.session.access_token && await active(session.access_token),
            'Restored session failed rotation');
          const keys = await request(issuer + '/protocol/openid-connect/certs');
          check(keys.status === 200, 'Restored keys missing');
          const { createLocalJWKSet, jwtVerify } = await import('jose');
          const { payload, protectedHeader } = await jwtVerify(session.access_token, createLocalJWKSet(keys.json()),
            { issuer, audience: apiClientId, algorithms: ['RS256'] });
          check(protectedHeader.typ === 'JWT' && payload.typ === 'Bearer' && payload.azp === device.clientId &&
            payload.sub === ownerId && payload.acr === '2' && payload.scope?.split(' ').includes('polyloquy:owner') &&
            payload.exp - payload.iat === 300 && Number.isInteger(payload.auth_time) && payload.sid && payload.jti,
            'Restored session identity mismatch');
          device.session = session;
        } else check(copiedTokenActiveAtProvider, 'Original access no longer active before retirement');
        await restored.api(device.session.access_token, { ...binding, epoch: restore.epoch })('/session', undefined, 401);
      }
    } finally { await restored.close(); }
    await admin('realms/' + realm + '/users/' + ownerId + '/logout', 'POST');
    await until(() => sessions(cluster.target) === '0', 'restored session invalidation');
    for (const device of installations) {
      const stale = await refresh(device);
      check(stale.status === 400 && stale.json().error === 'invalid_grant', 'Restored refresh remains usable');
      if (!rotate) continue;
      check(!await active(device.session.access_token), 'Provider still recognizes logged-out session');
      const path = 'realms/' + realm + '/clients/' + device.clientInternalId;
      const previous = await admin(path);
      check(previous.id === device.clientInternalId && previous.clientId === device.clientId && previous.enabled === true,
        'Original installation registration mismatch');
      if (service) continue;
      await admin(path, 'PUT', { enabled: false });
      check((await admin(path)).enabled === false &&
        sql(cluster.target, "SELECT enabled FROM public.client WHERE id='" + device.clientInternalId + "';") === 'f',
        'Old installation still enabled');
    }
    if (service) {
      await renewAdmin();
      await service.drain(installations, sql, cluster.target);
    }
    return { copiedTokenActiveAtProvider, copiedGrant: 401, oldRefresh: 400, sessionsAfterLogout: 0,
      ...(rotate ? { restoredRefreshRotated: true, verifiedRestoredClaims: true,
        loggedOutAccessActive: false, previousClientEnabled: false } : {}),
      ...(peer ? { grantsDenied: installations.length, retired: installations.length } : {}) };
  });
  await caseOf('fresh installation and original MFA recover exact history without executing again', async () => {
    const fresh = 'polyloquy-device-' + randomUUID();
    const clients = 'realms/' + realm + '/clients';
    await admin(clients, 'POST', installationClient(fresh, redirect));
    const [client] = await admin(clients + '?clientId=' + fresh);
    const enrollment = { clientId:fresh, idpClientId:client.id, label:'Replacement' };
    if (service) service.enroll(enrollment);
    else {
      const store = new Store(join(target, 'forum.sqlite'));
      try { enrollOperatorDevice(store, enrollment); }
      finally { store.close(); }
    }
    const login = await exchange(await authorization({ client_id: fresh }), { client_id: fresh });
    check(login.status === 200, 'Fresh login refused');
    const session = login.json();
    const restored = await openRestored();
    try {
      await restored.api(session.access_token, binding)(state, undefined, 409);
      const send = restored.api(session.access_token, { ...binding, epoch: restore.epoch });
      const duplicate = await send('/threads/' + thread.id + '/runs', plan, 201);
      check(duplicate.id === run.id, 'Repeated submission created a new run');
      const old = before.approvals[0];
      await send('/approvals/' + old.id, { decision:'approve', digest:old.digest }, 409);
      let outcome;
      if (peer) {
        outcome = await recoveryWork.checkWork({ send, work, interrupted, before, state });
      } else {
        await delay(500);
        const after = await send(state);
        for (const key of ['rooms','threads','agents','messages','usage','runs','jobs','approvals','artifacts']) {
          assert.deepEqual(after[key], before[key]);
        }
      }
      if (service) await service.restart({ send, state, session, fresh, request, formPost });
      check(readFileSync(join(target, workspacePath), 'utf8') === fileText &&
        sessions(cluster.source) === sessionCount, 'File or source state changed');
      return { originalTotpReused: true, replacementApi: 200, staleEpoch: 409, approvalReplay: 409,
        exactHistory: true, exactFile: true, originalUsage: 2, additionalUsage: outcome?.charges ?? 0,
        sourceSessionPreserved: true, ...(outcome ? { work: outcome } : {}) };
    } finally { await restored.close(); }
  });
}
