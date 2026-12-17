import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { enrollmentHttpFixture } from './enrollment-http.fixture.js';

test('durable audit IDs correlate each command across application restarts and reject client IDs', async t => {
  const fixture = await enrollmentHttpFixture();
  t.after(fixture.close);
  const supplied = randomUUID();
  const headers = { ...fixture.headers(await fixture.token()), 'request-id': supplied, 'x-request-id': supplied };
  const post = async (runtime: typeof fixture.api) => {
    const result = await runtime.app.inject({ method: 'POST', url: '/api/rooms', headers, payload: { name: 'Audit' } });
    assert.equal(result.statusCode, 201);
    const denied = await runtime.app.inject({ url: '/api/state', headers: { ...headers, authorization: 'Bearer invalid' } });
    assert.equal(denied.statusCode, 401);
  };
  await post(fixture.api);
  await fixture.api.app.close();
  const runtime = await createApp({ dbPath: fixture.dbPath, startScheduler: false, oidc: fixture.oidc,
    workspaceRoot: join(dirname(fixture.dbPath), 'tools'), webRoot: join(dirname(fixture.dbPath), 'no-web') });
  try {
    await post(runtime);
    const ids = (kind: string) => runtime.store.db.prepare('SELECT data FROM events WHERE type=? ORDER BY id')
      .all('security.' + kind).map(row => JSON.parse(String(row.data)).requestId as string);
    const attempts = ids('command_attempt');
    assert.deepEqual(ids('command_result'), attempts);
    const requests = [...attempts, ...ids('auth_denied')];
    assert.equal(attempts.length, 2);
    assert.equal(requests.length, 4);
    assert.equal(new Set(requests).size, 4);
    assert(!requests.includes(supplied));
    for (const id of requests) assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  } finally { await runtime.app.close(); }
});
