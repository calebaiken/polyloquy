// Offline checks for the opt-in Windows restart experiment. No process launch.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { cleanupDiagnostic } from '../scripts/support/native-pair.mjs';
import { bodyHash, collectRetries, validateRestart } from '../scripts/support/reopened-agency.mjs';

test('the replacement accepts only a disposable issuer and sibling test directories', () => {
  const id = '30000000-1111-4111-b111-000000000001';
  const root = resolve('docs/local/keycloak-postgres-runtime-' + id);
  const input = {
    issuer: 'https://127.0.0.1:18181/realms/polyloquy-e1-' + id, secret: 'x'.repeat(32), port: 43321,
    root, directory: join(root, 'api-abcdef'), cluster: join(root, 'dr-abcdef'),
  };
  validateRestart(input);
  for (const invalid of [
    { issuer: input.issuer.replace('127.0.0.1', 'example.invalid') },
    { issuer: 'https://127.0.0.1:18181/realms/master' }, { secret: '' },
    { directory: resolve('api-abcdef') }, { cluster: input.directory }, { root: resolve('data') },
    { port: 0 }, { port: 18181 }, { port: 18282 }, { port: 15432 }, { port: '3000' },
  ]) assert.throws(() => validateRestart({ ...input, ...invalid }));
});

test('failed logout diagnostics expose only presence, never arbitrary input', () => {
  assert.equal(cleanupDiagnostic('remove/10?'), 'Logout cleanup failed (remove). Session present, key absent, files unknown');
  assert.equal(cleanupDiagnostic('cleared/000'), 'Logout cleanup failed (cleared). Session absent, key absent, files absent');
  for (const value of ['sensitive/100', '1111', '0', 'readback/123', 101, null, {}, ['remove/111']]) {
    assert.equal(cleanupDiagnostic(value), 'Invalid cleanup diagnostic');
  }
});

function admissions() {
  return {
    attempts: [{ body: { requestKey: 'one', prompt: 'test' }, id: 'work', status: 201 }],
    deliveries: [{ body: { requestKey: 'two', recipientAgentIds: ['a', 'b'] }, id: 'mail', status: 201 }],
    responseCodes: [503], mailCodes: [503], authenticatedSessions: [200],
  };
}

function responses() {
  const { attempts, deliveries } = admissions();
  return { sessions: [200, 401, 200], retries: [attempts[0], deliveries[0]].map((item, i) =>
    ({ status: 201, id: item.id, run: i === 0, hash: bodyHash(item.body) })) };
}

test('retries must match both original admissions without forwarding request contents', () => {
  const result = admissions();
  const reply = responses();
  reply.retries.reverse();
  collectRetries(reply, result);
  assert.deepEqual(result.mailCodes, [503, 201]);
  assert.deepEqual(result.responseCodes, [503, 201]);
  assert.deepEqual(result.authenticatedSessions, [200, 200, 401, 200]);
  assert.equal(result.attempts[1].id, 'work');
  assert.equal(result.deliveries[1].id, 'mail');
  assert.equal(result.attempts[1].body, undefined);
  assert.equal(result.deliveries[1].body, undefined);
});

test('revocation while pending requires explicit evidence of zero replays', () => {
  const result = admissions();
  const { sessions, retries } = responses();
  for (const bad of [undefined, { length: 0 }, retries, [retries[0]], [retries[1]]]) {
    assert.throws(() => collectRetries({ sessions, retries: bad }, result, true));
    assert.deepEqual(result, admissions());
  }
  assert.throws(() => collectRetries({ sessions, retries: [] }, result));
  collectRetries({ sessions, retries: [] }, result, true);
  assert.deepEqual(result, { ...admissions(), authenticatedSessions: [200, ...sessions] });
});

test('missing, repeated or altered receipts cannot partially update observations', () => {
  for (const alter of [
    r => r.pop(), r => r.push(r[1]), r => r[1] = r[0],
    r => r[1].id = 'another', r => r[1].status = 503,
    r => r[1].hash = bodyHash({ requestKey: 'two', recipientAgentIds: ['b', 'a'] }),
    r => r[0].hash = bodyHash({ requestKey: 'one', prompt: 'changed' }),
  ]) {
    const reply = responses();
    const result = admissions();
    alter(reply.retries);
    assert.throws(() => collectRetries(reply, result));
    assert.deepEqual(result, admissions());
  }
});
