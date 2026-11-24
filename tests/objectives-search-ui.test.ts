import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createElement } from 'react';
import type { Agent, Artifact, Message, MonitorProposal, Objective, ObjectiveDetail, Run, SearchPage, Thread } from '../shared/types.js';

let windowInstance: Window;
const originals = new Map<string, PropertyDescriptor | undefined>();
let rtl: typeof import('@testing-library/react');
let userEventApi: typeof import('@testing-library/user-event').userEvent;
let SearchPanelComponent: typeof import('../web/SearchPanel.js').SearchPanel;
let ObjectivesPanelComponent: typeof import('../web/ObjectivesPanel.js').ObjectivesPanel;

before(async () => {
  windowInstance = new Window({ url: 'http://127.0.0.1/' });
  const set = (key: string, value: unknown) => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLSelectElement',
    'HTMLFormElement',
    'Node',
    'Element',
    'Document',
    'MutationObserver',
    'File',
    'FileReader',
    'getComputedStyle',
  ]) {
    const source = windowInstance as unknown as Record<string, unknown>;
    set(key, key === 'window' ? windowInstance : key === 'getComputedStyle' ? windowInstance.getComputedStyle.bind(windowInstance) : source[key]);
  }
  set('IS_REACT_ACT_ENVIRONMENT', true);
  rtl = await import('@testing-library/react');
  userEventApi = (await import('@testing-library/user-event')).userEvent;
  SearchPanelComponent = (await import('../web/SearchPanel.js')).SearchPanel;
  ObjectivesPanelComponent = (await import('../web/ObjectivesPanel.js')).ObjectivesPanel;
});

after(async () => {
  rtl.cleanup();
  await windowInstance.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('SearchPanel aborts superseded queries, appends paginated hits, and jumps to threads or objectives', async () => {
  const { render, screen, waitFor, cleanup, act } = rtl;
  const user = userEventApi.setup({ document: windowInstance.document as unknown as Document });

  const roomId = '00000000-0000-4000-8000-000000000010';
  const threadId = '00000000-0000-4000-8000-000000000020';
  const agent: Agent = {
    id: '00000000-0000-4000-8000-000000000030',
    roomId,
    modelId: 'mock-alpha',
    label: 'Analyst',
    role: 'Research analyst',
    responsibilities: '',
    context: '',
    enabled: true,
    version: 1,
    permissions: { tools: 'human_approval' },
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  };

  const pending: Array<{ query: string; cursor: string | null; signal: AbortSignal; resolve: (page: SearchPage) => void }> = [];
  const jumps: Array<{ kind: 'thread' | 'objective'; id: string; msgId?: string }> = [];

  const view = render(createElement(SearchPanelComponent, {
    roomId,
    threadId,
    agents: [agent],
    search: (params, signal) => new Promise<SearchPage>(resolve => {
      pending.push({
        query: params.get('q') ?? '',
        cursor: params.get('cursor'),
        signal,
        resolve,
      });
    }),
    openThread: (tid, mid) => jumps.push({ kind: 'thread', id: tid, msgId: mid }),
    openObjective: oid => jumps.push({ kind: 'objective', id: oid }),
  }));

  try {
    await user.click(screen.getByText('Search room history'));
    const input = screen.getByLabelText('Search query') as HTMLInputElement;
    await user.type(input, 'stale');
    await user.click(screen.getByRole('button', { name: 'Search history' }));
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.query, 'stale');

    await user.clear(input);
    await user.type(input, 'fresh');
    // Submit button text transitions to 'Searching…' while the first request is in flight.
    await user.click(screen.getByRole('button', { name: 'Searching…' }));
    assert.equal(pending.length, 2);
    assert.equal(pending[0]!.signal.aborted, true, 'Superseded search request must be aborted');
    assert.equal(pending[1]!.query, 'fresh');

    // Late response for stale query must be ignored.
    await act(async () => {
      pending[0]!.resolve({
        roomId,
        query: 'stale',
        scope: 'all',
        hits: [{
          kind: 'message',
          id: 'msg-stale',
          roomId,
          threadId,
          title: 'Stale hit',
          snippet: 'Should never render',
          createdAt: '2026-11-20T00:00:00.000Z',
          cursor: 'c0',
        }],
        hasMore: false,
        limit: 20,
      });
    });

    await act(async () => {
      pending[1]!.resolve({
        roomId,
        query: 'fresh',
        scope: 'all',
        hits: [{
          kind: 'message',
          id: 'msg-1',
          roomId,
          threadId,
          title: 'agent · message',
          snippet: 'First matching message',
          createdAt: '2026-11-20T01:00:00.000Z',
          cursor: 'c1',
        }],
        nextCursor: 'c1',
        hasMore: true,
        limit: 20,
      });
    });

    await screen.findByText('First matching message');
    assert.equal(screen.queryByText('Should never render'), null);

    await user.click(screen.getByRole('button', { name: 'Load more results' }));
    assert.equal(pending.length, 3);
    assert.equal(pending[2]!.cursor, 'c1');

    await act(async () => {
      pending[2]!.resolve({
        roomId,
        query: 'fresh',
        scope: 'all',
        hits: [{
          kind: 'objective',
          id: 'obj-1',
          roomId,
          title: 'Target Objective',
          snippet: 'Objective snippet text',
          status: 'open',
          createdAt: '2026-11-20T00:30:00.000Z',
          cursor: 'c2',
        }],
        hasMore: false,
        limit: 20,
      });
    });

    await screen.findByText('Objective snippet text');
    assert.ok(screen.getByText('First matching message'));

    await user.click(screen.getByRole('button', { name: 'Open message' }));
    await user.click(screen.getByRole('button', { name: 'Inspect objective' }));
    await waitFor(() => {
      assert.deepEqual(jumps, [
        { kind: 'thread', id: threadId, msgId: 'msg-1' },
        { kind: 'objective', id: 'obj-1' },
      ]);
    });
  } finally {
    view.unmount();
    cleanup();
  }
});

test('ObjectivesPanel creates linked objectives, protects stale edits until explicit reload, and safely inspects evidence', async () => {
  const { render, screen, waitFor, cleanup, act } = rtl;
  const user = userEventApi.setup({ document: windowInstance.document as unknown as Document });

  const roomId = '00000000-0000-4000-8000-000000000010';
  const threadId = '00000000-0000-4000-8000-000000000020';
  const thread: Thread = { id: threadId, roomId, title: 'Main Discussion', createdAt: '2026-11-20T00:00:00.000Z' };
  const agent: Agent = {
    id: '00000000-0000-4000-8000-000000000030',
    roomId,
    modelId: 'mock-alpha',
    label: 'Lead',
    role: 'Planner',
    responsibilities: '',
    context: '',
    enabled: true,
    version: 1,
    permissions: { tools: 'human_approval' },
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  };
  const run: Run = {
    id: '00000000-0000-4000-8000-000000000040',
    roomId,
    threadId,
    promptMessageId: '00000000-0000-4000-8000-000000000041',
    mode: 'manual',
    participants: [],
    models: [],
    limits: { maxConcurrent: 1, maxInvocations: 1, rounds: 1, maxDepth: 0, maxOutputTokens: 1024, timeoutMs: 10000, maxRetries: 0, budgetUsd: 1 },
    state: 'completed',
    spentUsd: 0,
    reservedUsd: 0,
    invocations: 1,
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    requestKey: 'rk-run',
  };
  const artifact: Artifact = {
    id: '00000000-0000-4000-8000-000000000050',
    roomId,
    runId: run.id,
    name: 'Audit Note',
    content: 'Verified evidence text',
    createdAt: '2026-11-20T00:00:00.000Z',
  };
  const message: Message = {
    id: '00000000-0000-4000-8000-000000000060',
    roomId,
    threadId,
    runId: run.id,
    origin: 'agent',
    kind: 'message',
    content: 'Completed baseline output',
    references: [],
    status: 'complete',
    createdAt: '2026-11-20T00:00:00.000Z',
  };

  const obj1: Objective = {
    id: '00000000-0000-4000-8000-000000000101',
    roomId,
    threadId,
    title: 'First Objective',
    description: 'Initial v1 description',
    status: 'open',
    ownerAgentId: agent.id,
    version: 1,
    links: [{ kind: 'artifact', id: artifact.id, label: 'Audit Note', addedAt: '2026-11-20T00:00:00.000Z' }],
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  };
  const obj2: Objective = {
    ...obj1,
    id: '00000000-0000-4000-8000-000000000102',
    title: 'Second Objective',
    description: 'Second description',
  };

  const saved: Array<{ id: string | undefined; input: Record<string, unknown> }> = [];
  const pendingDetails: Array<{ id: string; signal: AbortSignal; resolve: (detail: ObjectiveDetail) => void }> = [];
  const openedThreads: Array<{ threadId: string; messageId?: string }> = [];

  const props = {
    roomId,
    threadId,
    objectives: [obj1, obj2],
    agents: [agent],
    threads: [thread],
    runs: [run],
    artifacts: [artifact],
    messages: [message],
    busy: false,
    save: async (id: string | undefined, input: Record<string, unknown>) => {
      saved.push({ id, input });
      return true;
    },
    loadDetail: (id: string, signal: AbortSignal) => new Promise<ObjectiveDetail>(resolve => {
      pendingDetails.push({ id, signal, resolve });
    }),
    openThread: (tid: string, mid?: string) => openedThreads.push({ threadId: tid, messageId: mid }),
  };

  const view = render(createElement(ObjectivesPanelComponent, props));

  try {
    await user.click(screen.getByText('Objectives', { selector: 'summary' }));

    // Create a new objective with a linked artifact.
    await user.type(screen.getByLabelText('Objective title'), 'New Objective');
    await user.type(screen.getByLabelText('Objective description'), 'Track results');
    await user.selectOptions(screen.getByLabelText('Link evidence'), `artifact:${artifact.id}`);
    await user.click(screen.getByRole('button', { name: 'Add evidence link' }));
    await user.click(screen.getByRole('button', { name: 'Create objective' }));
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0]!.id, undefined);
    assert.equal(saved[0]!.input.title, 'New Objective');
    assert.equal((saved[0]!.input.links as Array<{ kind: string; id: string }>)[0]!.id, artifact.id);
    assert.equal(typeof saved[0]!.input.requestKey, 'string');

    // Edit obj1, then receive remote v2 update before saving.
    await user.click(screen.getByRole('button', { name: 'Edit First Objective' }));
    const titleField = screen.getByLabelText('Objective title') as HTMLInputElement;
    await user.clear(titleField);
    await user.type(titleField, 'My unsaved draft');

    const obj1v2: Objective = { ...obj1, title: 'Remote v2 Objective', description: 'Updated remotely', version: 2 };
    view.rerender(createElement(ObjectivesPanelComponent, { ...props, objectives: [obj1v2, obj2] }));

    const saveBtn = screen.getByRole('button', { name: 'Save objective changes' }) as HTMLButtonElement;
    await waitFor(() => assert.equal(saveBtn.disabled, true));
    assert.equal(titleField.value, 'My unsaved draft');
    await user.click(saveBtn);
    assert.equal(saved.length, 1, 'Stale objective edit must not submit');

    await user.click(screen.getByRole('button', { name: 'Reload saved objective' }));
    assert.equal(titleField.value, 'Remote v2 Objective');
    assert.equal(saveBtn.disabled, false);

    await user.clear(titleField);
    await user.type(titleField, 'Merged v2 Title');
    await user.click(saveBtn);
    await waitFor(() => assert.equal(saved.length, 2));
    assert.equal(saved[1]!.id, obj1.id);
    assert.equal(saved[1]!.input.expectedVersion, 2);
    assert.equal(saved[1]!.input.title, 'Merged v2 Title');

    // Inspect evidence: rapid switch aborts stale load and focuses heading.
    await user.click(screen.getByRole('button', { name: 'Evidence for Remote v2 Objective' }));
    assert.equal(pendingDetails.length, 1);
    await user.click(screen.getByRole('button', { name: 'Evidence for Second Objective' }));
    assert.equal(pendingDetails.length, 2);
    assert.equal(pendingDetails[0]!.signal.aborted, true);

    const heading = await screen.findByRole('heading', { name: 'Evidence · Second Objective' });
    assert.equal(heading.getAttribute('tabindex'), '-1');
    await waitFor(() => assert.equal(windowInstance.document.activeElement, heading));

    // Late obj1 evidence must not replace obj2 evidence.
    await act(async () => {
      pendingDetails[0]!.resolve({
        objective: obj1v2,
        evidence: [{
          kind: 'artifact',
          id: artifact.id,
          addedAt: '2026-11-20T00:00:00.000Z',
          title: 'Stale artifact',
          snippet: 'Stale evidence should not render',
          missing: false,
        }],
      });
    });

    await act(async () => {
      pendingDetails[1]!.resolve({
        objective: obj2,
        evidence: [{
          kind: 'message',
          id: message.id,
          threadId,
          addedAt: '2026-11-20T00:00:00.000Z',
          title: 'agent · message',
          snippet: 'Live obj2 evidence snippet',
          missing: false,
        }],
      });
    });

    await screen.findByText('Live obj2 evidence snippet');
    assert.equal(screen.queryByText('Stale evidence should not render'), null);

    await user.click(screen.getByRole('button', { name: 'Open discussion' }));
    assert.deepEqual(openedThreads, [{ threadId, messageId: message.id }]);
  } finally {
    view.unmount();
    cleanup();
  }
});

test('SearchPanel supports monitor_proposals scope and ObjectivesPanel links untrusted MonitorProposals', async () => {
  const { render, screen, waitFor, cleanup } = rtl;
  const user = userEventApi.setup({ document: windowInstance.document as unknown as Document });

  const roomId = '00000000-0000-4000-8000-000000000010';
  const threadId = '00000000-0000-4000-8000-000000000020';
  const proposal: MonitorProposal = {
    id: '00000000-0000-4000-8000-000000000999',
    roomId,
    monitorId: '00000000-0000-4000-8000-000000000998',
    bindingId: '00000000-0000-4000-8000-000000000997',
    threadId,
    targetAgentId: '00000000-0000-4000-8000-000000000030',
    dedupeKey: 'dedupe-ui-1',
    reason: 'revision_changed',
    title: 'Detector Watch: main @ 12345678 [untrusted]',
    summary: '1 new revision alert',
    revision: '12345678abcdef',
    ref: 'main',
    evidenceIds: [],
    state: 'proposed',
    version: 1,
    untrustedData: true,
    createdAt: '2026-11-24T01:00:00.000Z',
    updatedAt: '2026-11-24T01:00:00.000Z',
  };

  const submittedScopes: Array<string | null> = [];
  const savedObjectives: Array<Record<string, unknown>> = [];

  const view = render(
    createElement(
      'div',
      null,
      createElement(SearchPanelComponent, {
        roomId,
        threadId,
        agents: [],
        search: async params => {
          submittedScopes.push(params.get('scope'));
          return { roomId, query: params.get('q') ?? '', scope: 'monitor_proposals', hits: [], hasMore: false, limit: 20 };
        },
        openThread: () => {},
        openObjective: () => {},
      }),
      createElement(ObjectivesPanelComponent, {
        roomId,
        threadId,
        objectives: [],
        agents: [],
        threads: [{ id: threadId, roomId, title: 'Main', createdAt: '2026-11-24T00:00:00.000Z' }],
        runs: [],
        artifacts: [],
        messages: [],
        monitorProposals: [proposal],
        busy: false,
        save: async (_id, input) => {
          savedObjectives.push(input);
          return true;
        },
        loadDetail: async () => {
          throw new Error('Not expected');
        },
        openThread: () => {},
      }),
    ),
  );

  try {
    await user.click(screen.getByText('Search room history'));
    await user.selectOptions(screen.getByLabelText('Search scope'), 'monitor_proposals');
    await user.type(screen.getByLabelText('Search query'), 'Detector');
    await user.click(screen.getByRole('button', { name: 'Search history' }));
    await waitFor(() => assert.deepEqual(submittedScopes, ['monitor_proposals']));

    await user.click(screen.getByText('Objectives', { selector: 'summary' }));
    await user.type(screen.getByLabelText('Objective title'), 'Track Monitor Alert');
    await user.selectOptions(screen.getByLabelText('Link evidence'), `monitor_proposal:${proposal.id}`);
    await user.click(screen.getByRole('button', { name: 'Add evidence link' }));
    await user.click(screen.getByRole('button', { name: 'Create objective' }));
    await waitFor(() => assert.equal(savedObjectives.length, 1));
    const links = savedObjectives[0]!.links as Array<{ kind: string; id: string }>;
    assert.equal(links.length, 1);
    assert.equal(links[0]!.kind, 'monitor_proposal');
    assert.equal(links[0]!.id, proposal.id);
  } finally {
    view.unmount();
    cleanup();
  }
});
