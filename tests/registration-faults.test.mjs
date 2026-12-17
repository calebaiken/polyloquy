import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyWorker } from '../scripts/support/registration-faults.mjs';
import { crashPoint, interruptResponse } from '../scripts/support/registration-worker.mjs';

test('abrupt exit requires the selected completed write, an empty response trace and exit 86', () => {
  const created = [['token', 200], ['create', 201]];
  const updated = [...created, ['read', 200], ['enforce', 200]];
  for (const [phase, provider] of [['crash-create', created], ['crash-update', updated]]) {
    const receipt = { pid: 42, phase, provider, codes: [] };
    const [op, status] = provider.at(-1);
    assert.equal(crashPoint(phase, op, status), true);
    assert.equal(crashPoint(phase, op, 403), false);
    assert.equal(crashPoint('issue', op, status), false);
    for (const pair of provider.slice(0, -1)) assert.equal(crashPoint(phase, ...pair), false);
    verifyWorker(phase, receipt, assert.ok, 86);
    for (const exit of [0, 1, null]) assert.throws(() => verifyWorker(phase, receipt, assert.ok, exit));
    for (const change of [{ codes: [503] }, { provider: provider.slice(0, -1) }, { pid: -1 }]) {
      assert.throws(() => verifyWorker(phase, { ...receipt, ...change }, assert.ok, 86));
    }
  }
});

test('outstanding create must block dispatch even with a fresh key after local retirement', () => {
  const ok = { pid: 43, phase: 'blocked', codes: [503, 409, 200, 503], provider: [] };
  verifyWorker('blocked', ok, assert.ok);
  for (const change of [{ codes: ok.codes.with(3, 200) }, { codes: ok.codes.with(1, 200) },
    { provider: [['token', 200]] }, { provider: [['create', 201]] }]) {
    assert.throws(() => verifyWorker('blocked', { ...ok, ...change }, assert.ok));
  }
});

for (const [name, operation, status] of [['lost-create', 'create', 201], ['lost-update', 'enforce', 200]]) {
  test(name + ' discards only the committed response', async () => {
    const controller = new AbortController();
    const response = new Response('private', { status });
    await assert.rejects(interruptResponse(name, operation, response, controller),
      { message: 'Discarded provider response' });
    assert.equal(response.bodyUsed, true);
    assert.equal(controller.signal.aborted, false);
    const refused = new Response(null, { status: 403 });
    assert.equal(await interruptResponse(name, operation, refused, controller), refused);
    const profile = new Response(null, { status: 200 });
    assert.equal(await interruptResponse(name, 'read', profile, controller), profile);
  });
}

test('late cancellation leaves the completed response readable without a second update', async () => {
  const controller = new AbortController();
  const response = new Response('new credential');
  const received = await interruptResponse('cancel-update', 'enforce', response, controller);
  assert.equal(controller.signal.aborted, true);
  assert.equal(await received.text(), 'new credential');
  assert.equal(response.bodyUsed, true);
});

test('recovery cannot issue another create, return a ticket or claim unverified cleanup', () => {
  const good = { pid: 11, phase: 'recover', codes: [200, 409, 200, 200, 409, 200, 200, 409, 200],
    provider: [['read', 200], ['remove', 204]] };
  verifyWorker('recover', good, assert.ok);
  for (const change of [
    { pid: 0 }, { phase: 'issue' }, { secret: 'extra' }, { codes: good.codes.slice(1) },
    { codes: good.codes.with(4, 200) }, { provider: [['create', 201], ...good.provider] },
    { provider: [['remove', 204]] }, { provider: [['read', 200], ['remove', 403]] },
  ]) assert.throws(() => verifyWorker('recover', { ...good, ...change }, assert.ok));
});

test('registration writes must be acknowledged by the provider before fault injection', () => {
  const first = [['token', 200], ['create', 201]];
  const update = [...first, ['read', 200], ['enforce', 200]];
  const good = { pid: 22, phase: 'issue', codes: [503, 503, 503], provider: [...first, ...update, ...update] };
  verifyWorker('issue', good, assert.ok);
  for (let index = 0; index < good.provider.length; ++index) {
    const bad = structuredClone(good);
    bad.provider[index][1] = 500;
    assert.throws(() => verifyWorker('issue', bad, assert.ok));
  }
});
