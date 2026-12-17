import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { seal, unseal } from './stack-reboot.mjs';

test('boot handoff is bound to key, release, disk, intact packet and a different boot', () => {
  const key = randomBytes(32);
  const state = { boot: 'initial', client: randomBytes(24).toString('hex'), runtime: 'test-runtime' };
  const binding = 'revision:volume';
  const data = seal(key, binding, state);
  assert.ok(!data.includes(state.client));
  assert.deepEqual(unseal(key, binding, data, 'next'), state);
  assert.throws(() => unseal(key, binding, data, 'initial'));
  assert.throws(() => unseal(randomBytes(32), binding, data, 'next'));
  assert.throws(() => unseal(Buffer.alloc(32), binding, data, 'next'));
  assert.throws(() => unseal(key, 'revision:other', data, 'next'));
  assert.throws(() => unseal(key, 'other:volume', data, 'next'));
  assert.throws(() => unseal(key, binding, data.subarray(0, 28), 'next'));
  for (const offset of [0, 12, 28, data.length - 1]) {
    const changed = Buffer.from(data);
    changed[offset] ^= 1;
    assert.throws(() => unseal(key, binding, changed, 'next'));
  }
});
