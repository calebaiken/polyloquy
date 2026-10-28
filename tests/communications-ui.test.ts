import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { Window } from 'happy-dom';
import { createElement, StrictMode, useEffect, useState } from 'react';
import { createApp } from '../server/app.js';
import type { AgentTask, Room, Run, Thread } from '../shared/types.js';

test('inbox controls against real HTTP/SQLite preserve passive delivery, explicit activation, live result state and scoped drafts in StrictMode (test DOM)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-inbox-ui-'));
  const api = await createApp({ dbPath: join(root, 'agency.sqlite'), workspaceRoot: join(root, 'tools') });
  const room = (await api.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'UI inbox' } })).json<Room>();
  const thread = (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/threads`, payload: { title: 'Inbox UI' } })).json<Thread>();
  const second = (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/threads`, payload: { title: 'Other discussion' } })).json<Thread>();
  const agent = api.agents.create(room.id, { label: 'Inbox researcher', modelId: 'mock-alpha' });
  const address = await api.app.listen({ host: '127.0.0.1', port: 0 });
  const window = new Window({ url: address }); const original = new Map<string, PropertyDescriptor | undefined>();
  const set = (key: string, value: unknown) => { original.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };
  for (const key of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLFormElement','Node','Element','Document','MutationObserver','getComputedStyle']) {
    const source = window as unknown as Record<string, unknown>; set(key, key === 'window' ? window : key === 'getComputedStyle' ? window.getComputedStyle.bind(window) : source[key]);
  }
  const nativeFetch = globalThis.fetch;
  set('fetch', ((input: RequestInfo | URL, init?: RequestInit) => nativeFetch(typeof input === 'string' ? new URL(input, address) : input, init)) as typeof fetch);
  set('IS_REACT_ACT_ENVIRONMENT', true);
  const { render, screen, waitFor, cleanup } = await import('@testing-library/react');
  const { userEvent } = await import('@testing-library/user-event'); const { InboxPanel } = await import('../web/InboxPanel.js');
  const user = userEvent.setup({ document: window.document as unknown as Document });
  let openedThread = '';
  function Harness() {
    const [cursor, setCursor] = useState(api.store.cursor()); const [threadId, setThread] = useState(thread.id);
    useEffect(() => { const changed = () => setCursor(api.store.cursor()); api.store.events.on('event', changed); return () => { api.store.events.off('event', changed); }; }, []);
    return createElement('div', null,
      createElement('button', { onClick: () => setThread(id => id === thread.id ? second.id : thread.id) }, 'Switch discussion'),
      createElement(InboxPanel, { key: threadId, roomId: room.id, threadId, agents: [agent], models: api.registry.models(), messages: [], runs: api.store.list<Run>('runs'), eventCursor: cursor, refresh: async () => { setCursor(api.store.cursor()); }, openThread: id => { openedThread = id; } }),
    );
  }
  const view = render(createElement(StrictMode, null, createElement(Harness)));
  const open = async () => { await user.click(screen.getByText('Agent communication')); await screen.findByRole('button', { name: 'Refresh mailbox' }); };
  try {
    await open(); await user.click(screen.getByRole('checkbox', { name: 'Inbox researcher' }));
    await user.type(screen.getByLabelText('Inbox message'), 'A durable UI work request ' + randomUUID());
    await user.click(screen.getByRole('button', { name: 'Deliver to agent inboxes' }));
    await screen.findByText(/Delivered\. Work requests/); assert.equal(api.store.list('runs').length, 0);
    assert.equal((screen.getByLabelText('Inbox message') as HTMLTextAreaElement).value, '');
    await user.selectOptions(screen.getByLabelText('Mailbox'), agent.id);
    const activate = await screen.findByRole('button', { name: 'Activate Inbox researcher' }); await user.click(activate);
    await waitFor(() => assert.equal(api.store.list<AgentTask>('agent_tasks')[0]?.state, 'completed'), { timeout: 6000 });
    await screen.findByText('completed'); assert.equal(api.store.list<Run>('runs')[0]!.invocations, 1);
    await user.click(screen.getByRole('button', { name: 'Open discussion' })); assert.equal(openedThread, thread.id);
    await user.selectOptions(screen.getByLabelText('Mailbox'), '');
    await screen.findByRole('article', { name: 'result from Inbox researcher' });
    await user.click(screen.getByRole('button', { name: 'Mark read by owner' })); await screen.findByText(/Owner · read by owner/);
    const draft = 'Unsubmitted first discussion draft'; await user.type(screen.getByLabelText('Inbox message'), draft);
    await user.click(screen.getByRole('button', { name: 'Switch discussion' })); await open();
    assert.equal((screen.getByLabelText('Inbox message') as HTMLTextAreaElement).value, '');
    await user.type(screen.getByLabelText('Inbox message'), 'Other draft');
    await user.click(screen.getByRole('button', { name: 'Switch discussion' })); await open();
    assert.equal((screen.getByLabelText('Inbox message') as HTMLTextAreaElement).value, draft);
    assert.equal(api.store.list('runs').length, 1); assert.equal(api.store.list('communications').length, 2);
    assert.equal(view.container.querySelectorAll('script').length, 0);
  } finally {
    cleanup(); await window.happyDOM.abort(); await api.app.close();
    for (const [key, value] of original) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
    assert.match(basename(root), /^polyloquy-inbox-ui-/); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true });
  }
});
