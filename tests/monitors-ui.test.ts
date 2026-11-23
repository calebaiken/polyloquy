import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Window } from 'happy-dom';
import { createElement, useState } from 'react';
import type {
  Agent,
  MonitorCheckResult,
  MonitorProposal,
  ProjectBinding,
  ProjectMonitor,
} from '../shared/types.js';

let windowInstance: Window;
const originals = new Map<string, PropertyDescriptor | undefined>();
let rtl: typeof import('@testing-library/react');
let userEventApi: typeof import('@testing-library/user-event').userEvent;
let MonitorsPanelComponent: typeof import('../web/MonitorsPanel.js').MonitorsPanel;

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
    'getComputedStyle',
  ]) {
    const source = windowInstance as unknown as Record<string, unknown>;
    set(
      key,
      key === 'window'
        ? windowInstance
        : key === 'getComputedStyle'
          ? windowInstance.getComputedStyle.bind(windowInstance)
          : source[key],
    );
  }
  set('IS_REACT_ACT_ENVIRONMENT', true);
  rtl = await import('@testing-library/react');
  userEventApi = (await import('@testing-library/user-event')).userEvent;
  MonitorsPanelComponent = (await import('../web/MonitorsPanel.js')).MonitorsPanel;
});

after(async () => {
  rtl.cleanup();
  await windowInstance.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('MonitorsPanel creates bounded monitors, runs checks, renders untrusted proposals, and executes deliver/dismiss/pause/resume', async () => {
  const { render, screen, waitFor, cleanup } = rtl;
  const user = userEventApi.setup({ document: windowInstance.document as unknown as Document });

  const roomId = randomUUID();
  const threadId = randomUUID();
  const now = new Date().toISOString();
  const binding: ProjectBinding = {
    id: randomUUID(),
    roomId,
    kind: 'local_git',
    canonicalTarget: '/approved/projects/detector',
    label: 'Detector Repo',
    allowedRefs: ['main'],
    state: 'active',
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const agent: Agent = {
    id: randomUUID(),
    roomId,
    label: 'Researcher',
    role: 'analyst',
    responsibilities: 'Inspect detector diffs',
    context: '',
    modelId: 'mock-alpha',
    enabled: true,
    version: 1,
    permissions: { tools: 'human_approval' },
    createdAt: now,
    updatedAt: now,
  };

  const createdPayloads: Array<Record<string, unknown>> = [];
  const updatedCalls: Array<{ monitorId: string; expectedVersion: number; patch: Record<string, unknown> }> = [];
  const decidedCalls: Array<{ proposalId: string; expectedVersion: number; decision: 'dismiss' | 'deliver' }> = [];
  let checkCount = 0;

  function Harness() {
    const [monitors, setMonitors] = useState<ProjectMonitor[]>([]);
    const [proposals, setProposals] = useState<MonitorProposal[]>([]);

    const createMonitor = async (input: Record<string, unknown>) => {
      createdPayloads.push(input);
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const created: ProjectMonitor = {
        id,
        roomId,
        bindingId: String(input.bindingId),
        threadId: String(input.threadId),
        targetAgentId: String(input.targetAgentId),
        label: String(input.label),
        ref: typeof input.ref === 'string' ? input.ref : 'main',
        intervalSeconds: Number(input.intervalSeconds ?? 300),
        cooldownSeconds: Number(input.cooldownSeconds ?? 300),
        timezone: String(input.timezone ?? 'UTC'),
        maxProposalsPerDay: Number(input.maxProposalsPerDay ?? 5),
        maxBudgetUsdPerDay: Number(input.maxBudgetUsdPerDay ?? 0.5),
        approvalPolicy: 'human_approval',
        state: 'active',
        consecutiveQuietChecks: 0,
        nextCheckAt: createdAt,
        version: 1,
        createdAt,
        updatedAt: createdAt,
      };
      setMonitors(prev => [created, ...prev]);
      return true;
    };

    const checkMonitor = async (monitorId: string): Promise<MonitorCheckResult> => {
      checkCount++;
      const current = monitors.find(m => m.id === monitorId)!;
      const rev = `rev${checkCount}abcdef`;
      const proposalNow = new Date().toISOString();
      const proposal: MonitorProposal = {
        id: randomUUID(),
        roomId,
        monitorId: current.id,
        bindingId: current.bindingId,
        threadId: current.threadId,
        targetAgentId: current.targetAgentId,
        dedupeKey: `${current.id}:${rev}`,
        reason: 'revision_changed',
        title: `Proposal #${checkCount} from ${current.label}`,
        summary: `New commit ${rev} observed in ${binding.label}`,
        revision: rev,
        ref: 'main',
        evidenceIds: [randomUUID()],
        untrustedData: true,
        state: 'proposed',
        version: 1,
        createdAt: proposalNow,
        updatedAt: proposalNow,
      };
      const updatedMonitor: ProjectMonitor = {
        ...current,
        lastCheckedAt: proposalNow,
        lastProposalAt: proposalNow,
        lastRevision: rev,
        lastOutcome: 'proposed',
        version: current.version + 1,
        updatedAt: proposalNow,
      };
      setMonitors(prev => prev.map(m => (m.id === monitorId ? updatedMonitor : m)));
      setProposals(prev => [proposal, ...prev]);
      return {
        monitor: updatedMonitor,
        outcome: 'proposed',
        catchUpBounded: false,
        proposal,
      };
    };

    const updateMonitor = async (
      monitorId: string,
      expectedVersion: number,
      patch: Record<string, unknown>,
    ) => {
      updatedCalls.push({ monitorId, expectedVersion, patch });
      setMonitors(prev =>
        prev.map(m =>
          m.id === monitorId
            ? {
                ...m,
                ...(patch.state ? { state: patch.state as ProjectMonitor['state'] } : {}),
                version: m.version + 1,
                updatedAt: new Date().toISOString(),
              }
            : m,
        ),
      );
      return true;
    };

    const decideProposal = async (
      proposalId: string,
      expectedVersion: number,
      decision: 'dismiss' | 'deliver',
    ) => {
      decidedCalls.push({ proposalId, expectedVersion, decision });
      setProposals(prev =>
        prev.map(p =>
          p.id === proposalId
            ? {
                ...p,
                state: decision === 'deliver' ? 'delivered' : 'dismissed',
                ...(decision === 'deliver' ? { communicationId: randomUUID() } : {}),
                updatedAt: new Date().toISOString(),
                version: p.version + 1,
              }
            : p,
        ),
      );
      return true;
    };

    return createElement(MonitorsPanelComponent, {
      roomId,
      threadId,
      bindings: [binding],
      agents: [agent],
      monitors,
      proposals,
      busy: false,
      createMonitor,
      updateMonitor,
      checkMonitor,
      decideProposal,
    });
  }

  const view = render(createElement(Harness));
  try {
    // Expand the collapsible panel.
    await user.click(screen.getByText('Proactive monitors'));

    // Fill out bounded monitor creation form.
    await user.selectOptions(screen.getByLabelText('Project binding'), binding.id);
    await user.selectOptions(screen.getByLabelText('Target agent'), agent.id);
    await user.type(screen.getByLabelText('Monitor label'), 'Nightly Repo Watch');

    const intervalInput = screen.getByLabelText('Check interval (seconds)') as HTMLInputElement;
    await user.clear(intervalInput);
    await user.type(intervalInput, '120');

    const cooldownInput = screen.getByLabelText('Cooldown (seconds)') as HTMLInputElement;
    await user.clear(cooldownInput);
    await user.type(cooldownInput, '180');

    const tzInput = screen.getByLabelText('Timezone (IANA)') as HTMLInputElement;
    await user.clear(tzInput);
    await user.type(tzInput, 'America/New_York');

    const maxPropInput = screen.getByLabelText('Max proposals / 24h') as HTMLInputElement;
    await user.clear(maxPropInput);
    await user.type(maxPropInput, '4');

    const maxBudgetInput = screen.getByLabelText('Max room budget USD / 24h') as HTMLInputElement;
    await user.clear(maxBudgetInput);
    await user.type(maxBudgetInput, '1.25');

    await user.click(screen.getByRole('button', { name: 'Create proactive monitor' }));

    await screen.findByText('Nightly Repo Watch');
    assert.equal(createdPayloads.length, 1);
    assert.equal(typeof createdPayloads[0]!.requestKey, 'string');
    assert.ok((createdPayloads[0]!.requestKey as string).length >= 16);
    assert.equal(createdPayloads[0]!.bindingId, binding.id);
    assert.equal(createdPayloads[0]!.threadId, threadId);
    assert.equal(createdPayloads[0]!.targetAgentId, agent.id);
    assert.equal(createdPayloads[0]!.label, 'Nightly Repo Watch');
    assert.equal(createdPayloads[0]!.intervalSeconds, 120);
    assert.equal(createdPayloads[0]!.cooldownSeconds, 180);
    assert.equal(createdPayloads[0]!.timezone, 'America/New_York');
    assert.equal(createdPayloads[0]!.maxProposalsPerDay, 4);
    assert.equal(createdPayloads[0]!.maxBudgetUsdPerDay, 1.25);

    // Trigger check #1 -> renders proposal + outcome notice.
    await user.click(screen.getByRole('button', { name: 'Check Nightly Repo Watch' }));
    await screen.findByText(/Proposal #1 from Nightly Repo Watch/);
    await screen.findByText('Monitor Nightly Repo Watch: proposed @ rev1abcd · revision_changed');

    // Operator sends proposal #1 to Inbox.
    await user.click(screen.getByRole('button', { name: 'Send proposal to Inbox' }));
    await waitFor(() => assert.equal(decidedCalls.length, 1));
    assert.equal(decidedCalls[0]!.decision, 'deliver');
    assert.equal(decidedCalls[0]!.expectedVersion, 1);

    // Trigger check #2 -> renders proposal #2, then dismisses it.
    await user.click(screen.getByRole('button', { name: 'Check Nightly Repo Watch' }));
    await screen.findByText(/Proposal #2 from Nightly Repo Watch/);
    await user.click(screen.getByRole('button', { name: 'Dismiss proposal' }));
    await waitFor(() => assert.equal(decidedCalls.length, 2));
    assert.equal(decidedCalls[1]!.decision, 'dismiss');

    // Pause then resume monitor with advancing expectedVersion.
    const pauseBtn = screen.getByRole('button', { name: 'Pause Nightly Repo Watch' });
    await user.click(pauseBtn);
    await waitFor(() => assert.equal(updatedCalls.length, 1));
    assert.deepEqual(updatedCalls[0]!.patch, { state: 'paused' });
    assert.equal(updatedCalls[0]!.expectedVersion, 3);

    const resumeBtn = await screen.findByRole('button', { name: 'Resume Nightly Repo Watch' });
    await user.click(resumeBtn);
    await waitFor(() => assert.equal(updatedCalls.length, 2));
    assert.deepEqual(updatedCalls[1]!.patch, { state: 'active' });
    assert.equal(updatedCalls[1]!.expectedVersion, 4);

    assert.equal(view.container.querySelectorAll('script').length, 0);
  } finally {
    cleanup();
  }
});
