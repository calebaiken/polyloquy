import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { emptyState } from '../web/api.js';
import { useForum } from '../web/useForum.js';

test('terminal web event stream refreshes the scoped snapshot before resuming from its new cursor', async () => {
  const window = new Window({ url: 'http://localhost' });
  const original = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const sources: TestEventSource[] = [];
  class TestEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readyState = TestEventSource.CONNECTING;
    closeCalls = 0;
    onerror?: () => void;
    onopen?: () => void;

    constructor(readonly url: string) {
      super();
      sources.push(this);
    }

    close() {
      this.closeCalls++;
      this.readyState = TestEventSource.CLOSED;
    }

    fail(state: number) {
      this.readyState = state;
      this.onerror?.();
    }

    open() {
      this.readyState = TestEventSource.OPEN;
      this.onopen?.();
    }
  }

  const requests: { url: string; method?: string; signal?: AbortSignal | null }[] = [];
  const queued: (() => Response | Promise<Response>)[] = [];
  let cursor = 12;
  const snapshot = (eventCursor: number) => Response.json({ ...emptyState, eventCursor });
  const deferSnapshot = (eventCursor: number) => {
    let release!: () => void;
    const response = new Promise<Response>(resolve => {
      release = () => resolve(snapshot(eventCursor));
    });
    return { response, release };
  };
  install('window', window);
  install('document', window.document);
  install('EventSource', TestEventSource);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method, signal: init?.signal });
    const response = queued.shift();
    return response ? response() : snapshot(cursor);
  });

  try {
    const { act, cleanup, renderHook, waitFor } = await import('@testing-library/react');
    try {
      const forum = renderHook(({ roomId, threadId }) => useForum(roomId, threadId), {
        initialProps: { roomId: 'room', threadId: 'thread' },
      });
      await waitFor(() => assert.equal(sources.length, 1));
      const rejected = sources[0]!;
      assert.equal(rejected.url, '/api/events?roomId=room&after=12');

      await act(async () => {
        rejected.fail(TestEventSource.CONNECTING);
        await wait(150);
      });
      assert.equal(rejected.closeCalls, 0);
      assert.equal(sources.length, 1);
      assert.equal(requests.length, 1);

      const stale = deferSnapshot(13);
      queued.push(() => stale.response);
      await act(async () => { void forum.result.current.refresh(); });
      const staleSignal = requests[1]?.signal;
      assert.ok(staleSignal);
      cursor = 3;
      const fresh = deferSnapshot(cursor);
      queued.push(() => Response.json({ error: 'Temporary snapshot failure' }, { status: 503 }), () => fresh.response);
      await act(async () => {
        rejected.fail(TestEventSource.CLOSED);
        rejected.fail(TestEventSource.CLOSED);
        stale.release();
      });
      assert.ok(staleSignal.aborted);
      assert.equal(rejected.closeCalls, 1);
      assert.equal(sources.length, 1);
      assert.equal(forum.result.current.state.eventCursor, 12);

      await waitFor(() => assert.equal(forum.result.current.error, 'Temporary snapshot failure'));
      await waitFor(() => assert.equal(requests.length, 4));
      assert.equal(sources.length, 1);
      await act(async () => { fresh.release(); });
      await waitFor(() => assert.equal(sources.length, 2));
      assert.equal(sources[1]?.url, '/api/events?roomId=room&after=3');
      assert.equal(forum.result.current.state.eventCursor, 3);
      assert.equal(forum.result.current.error, '');
      await act(async () => { sources[1]!.open(); });
      assert.equal(forum.result.current.stream, 'connected');
      assert.deepEqual(requests.map(request => [request.method, request.url]),
        Array.from({ length: 5 }, () => ['GET', '/api/state?roomId=room&threadId=thread']));

      cursor = 7;
      act(() => { sources[1]!.fail(TestEventSource.CLOSED); });
      forum.rerender({ roomId: 'next', threadId: 'topic' });
      await waitFor(() => assert.equal(sources.length, 3));
      await act(async () => { await wait(250); });
      assert.equal(sources.length, 3);
      assert.equal(sources[2]?.url, '/api/events?roomId=next&after=7');
      assert.deepEqual(requests.slice(5).map(request => [request.method, request.url]),
        [['GET', '/api/state?roomId=next&threadId=topic']]);
    } finally {
      cleanup();
    }
  } finally {
    await window.happyDOM.abort();
    for (const [key, value] of original) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
