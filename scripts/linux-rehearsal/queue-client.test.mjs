import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './queue-client.mjs';

function reader(mutate = () => {}) {
  const events = Array.from({ length: 29 }, (_, i) => ({ id: 3 * (i + 1), roomId: 'r', type: 'job.updated' }));
  return async path => {
    const params = new URL(path, 'https://127.0.0.1').searchParams;
    assert.equal(params.get('roomId'), 'r');
    assert.equal(params.get('limit'), '23');
    const remaining = events.filter(e => e.id > Number(params.get('after')));
    const page = { events: remaining.slice(0, 23), headCursor: 87, roomId: 'r', protocolVersion: 1,
      hasMore: remaining.length > 23 };
    page.nextCursor = page.events.at(-1)?.id;
    mutate(page);
    return page;
  };
}

test('queue replay resumes after a saved cursor across noncontiguous room events', async () => {
  const rows = await replay(reader(), 'r', 6, 87);
  assert.deepEqual(rows, Array.from({ length: 27 }, (_, i) => [9 + 3 * i, 'job.updated']));
});

test('queue replay refuses wrong scopes, repeated events and broken pagination', async () => {
  for (const change of [
    p => { p.roomId = 'other'; }, p => { p.protocolVersion = 2; }, p => { p.events[0].roomId = 'other'; },
    p => { p.events[1].id = p.events[0].id; }, p => { p.hasMore = false; }, p => { p.headCursor++; },
    p => { p.events = []; }, p => { p.nextCursor--; }, p => { p.events[0].id = 6; },
    p => { p.events.at(-1).id = 88; },
  ]) await assert.rejects(replay(reader(change), 'r', 6, 87), assert.AssertionError);
});
