import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createElement } from 'react';
import type { Agent } from '../shared/types.js';
import type { BrowserModel } from '../web/api.js';
import type { AgentHistory, AgentMutation } from '../web/AgentsPanel.js';

test('agent UI preserves stale drafts until explicit reload, saves the current version, and focuses the selected history without accepting late results', async () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const set = (key: string, value: unknown) => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement', 'Node', 'Element', 'Document', 'MutationObserver', 'File', 'FileReader', 'getComputedStyle']) {
    const source = window as unknown as Record<string, unknown>;
    set(key, key === 'window' ? window : key === 'getComputedStyle' ? window.getComputedStyle.bind(window) : source[key]);
  }
  set('IS_REACT_ACT_ENVIRONMENT', true);
  const { render, screen, waitFor, cleanup, act } = await import('@testing-library/react');
  const { userEvent } = await import('@testing-library/user-event');
  const { AgentsPanel } = await import('../web/AgentsPanel.js');
  const user = userEvent.setup({ document: window.document as unknown as Document });
  const model: BrowserModel = {
    id: 'mock-alpha', label: 'Mock Alpha', provider: 'mock', model: 'mock-alpha', enabled: true,
    tier: 'balanced', capabilities: { contextTokens: 32000, maxOutputTokens: 4096, streaming: true, tools: true, images: false, reasoning: [], usage: true },
    pricing: { inputPerMillion: 0, outputPerMillion: 0 }, latencyMs: 0, quality: 1,
  };
  const initial: Agent = {
    id: '00000000-0000-4000-8000-000000000001', roomId: '00000000-0000-4000-8000-000000000010', modelId: model.id,
    label: 'Analyst', role: 'Research analyst', responsibilities: 'Compare evidence', context: 'Saved version one', enabled: true, version: 1,
    permissions: { tools: 'human_approval' }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const reviewer: Agent = { ...initial, id: '00000000-0000-4000-8000-000000000002', label: 'Reviewer', role: 'Independent reviewer', context: 'Seek contrary evidence' };
  const saved: Array<{ id: string | undefined; input: AgentMutation }> = [];
  const pending: Array<{ id: string; signal: AbortSignal; resolve: (history: AgentHistory) => void }> = [];
  const props = {
    roomId: initial.roomId, agents: [initial, reviewer], models: [model], busy: false,
    save: async (id: string | undefined, input: AgentMutation) => { saved.push({ id, input }); return true; },
    loadHistory: (id: string, signal: AbortSignal) => new Promise<AgentHistory>(resolve => { pending.push({ id, signal, resolve }); }),
    openThread: () => {},
  };
  const view = render(createElement(AgentsPanel, props));
  const history = (agentId: string, totalRuns: number): AgentHistory => ({ agentId, runs: [], messages: [], truncated: totalRuns > 0, limit: 50, totalRuns });
  try {
    await user.click(screen.getByText(/^Agent directory/));
    await user.click(screen.getByRole('button', { name: 'Edit Analyst' }));
    const name = screen.getByLabelText('Agent name') as HTMLInputElement;
    const context = screen.getByLabelText('Agent working context') as HTMLTextAreaElement;
    await user.clear(name); await user.type(name, 'Unsaved local draft');
    await user.clear(context); await user.type(context, 'Keep my draft until I explicitly replace it');
    const newer: Agent = { ...initial, label: 'Remote analyst', context: 'Saved version two', version: 2, updatedAt: '2026-01-02T00:00:00.000Z' };
    view.rerender(createElement(AgentsPanel, { ...props, agents: [newer, reviewer] }));
    await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Save agent changes' }) as HTMLButtonElement).disabled, true));
    assert.equal(name.value, 'Unsaved local draft');
    assert.equal(context.value, 'Keep my draft until I explicitly replace it');
    await user.click(screen.getByRole('button', { name: 'Save agent changes' }));
    assert.equal(saved.length, 0, 'A stale edit must not be sent again');
    await user.click(screen.getByRole('button', { name: 'Reload saved profile' }));
    assert.equal(name.value, 'Remote analyst'); assert.equal(context.value, 'Saved version two');
    assert.equal((screen.getByRole('button', { name: 'Save agent changes' }) as HTMLButtonElement).disabled, false);
    await user.clear(name); await user.type(name, 'Reviewed current profile');
    await user.click(screen.getByRole('button', { name: 'Save agent changes' }));
    await waitFor(() => assert.equal(saved.length, 1));
    assert.equal(saved[0]?.id, initial.id);
    assert.equal((saved[0]?.input as Partial<AgentMutation> & { expectedVersion?: number }).expectedVersion, 2);
    assert.equal(saved[0]?.input.label, 'Reviewed current profile');
    assert.equal(saved[0]?.input.context, 'Saved version two');

    await user.click(screen.getByRole('button', { name: 'History for Remote analyst' }));
    const heading = await screen.findByRole('heading', { name: 'History · Remote analyst' });
    await waitFor(() => assert.equal(window.document.activeElement, heading));
    assert.equal(heading.getAttribute('tabindex'), '-1');
    assert.equal(pending[0]?.id, initial.id);
    await user.click(screen.getByRole('button', { name: 'History for Reviewer' }));
    const reviewerHeading = await screen.findByRole('heading', { name: 'History · Reviewer' });
    await waitFor(() => assert.equal(window.document.activeElement, reviewerHeading));
    assert.equal(pending[0]?.signal.aborted, true);
    assert.equal(pending[1]?.id, reviewer.id);
    await act(async () => { pending[1]!.resolve(history(reviewer.id, 0)); });
    await screen.findByText('This identity has no recorded executions yet.');
    await act(async () => { pending[0]!.resolve(history(initial.id, 99)); });
    assert.equal(screen.queryByText(/99 recorded runs/), null, 'A late previous response cannot replace the selected identity history');
    assert.ok(screen.getByText(/Showing 0 of 0 recorded runs/));
    assert.equal(window.document.activeElement, reviewerHeading);

    // A fast cached/local response may batch away the loading=true render.
    // Selecting the same history again must still move focus from its button.
    let immediateLoads = 0;
    view.rerender(createElement(AgentsPanel, {
      ...props, agents: [newer, reviewer],
      loadHistory: (agentId: string) => { immediateLoads++; return Promise.resolve(history(agentId, 0)); },
    }));
    await user.click(screen.getByRole('button', { name: 'History for Remote analyst' }));
    await waitFor(() => {
      assert.equal(immediateLoads, 1);
      assert.equal(window.document.activeElement, screen.getByRole('heading', { name: 'History · Remote analyst' }));
      assert.equal(screen.queryByText('Loading agent history…'), null);
    });
    await user.click(screen.getByRole('button', { name: 'History for Remote analyst' }));
    await waitFor(() => {
      assert.equal(immediateLoads, 2);
      assert.equal(window.document.activeElement, screen.getByRole('heading', { name: 'History · Remote analyst' }));
      assert.equal(screen.queryByText('Loading agent history…'), null);
    });
  } finally {
    cleanup(); await window.happyDOM.abort();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
