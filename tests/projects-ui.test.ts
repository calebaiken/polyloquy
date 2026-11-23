import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createElement } from 'react';
import type {
  ProjectBinding,
  ProjectEvidence,
  ProjectFileInspection,
  ProjectSyncResult,
} from '../shared/types.js';

let windowInstance: Window;
const originals = new Map<string, PropertyDescriptor | undefined>();
let rtl: typeof import('@testing-library/react');
let userEventApi: typeof import('@testing-library/user-event').userEvent;
let ProjectsPanelComponent: typeof import('../web/ProjectsPanel.js').ProjectsPanel;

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
  ProjectsPanelComponent = (await import('../web/ProjectsPanel.js')).ProjectsPanel;
});

after(async () => {
  rtl.cleanup();
  await windowInstance.happyDOM.abort();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('ProjectsPanel creates bindings, syncs evidence, inspects untrusted file excerpts, and sends versioned state updates', async () => {
  const { render, screen, waitFor, cleanup } = rtl;
  const user = userEventApi.setup({ document: windowInstance.document as unknown as Document });

  const roomId = '00000000-0000-4000-8000-000000000050';
  const bindingId = '00000000-0000-4000-8000-000000000051';
  const sha = 'b'.repeat(40);
  const createdPayloads: Array<Record<string, unknown>> = [];
  const updateCalls: Array<{ id: string; expectedVersion: number; patch: Record<string, unknown> }> = [];

  let bindings: ProjectBinding[] = [];
  let evidence: ProjectEvidence[] = [];

  const renderPanel = (rerender?: (ui: ReturnType<typeof createElement>) => void) => {
    const ui = createElement(ProjectsPanelComponent, {
      roomId,
      bindings,
      evidence,
      busy: false,
      createBinding: async input => {
        createdPayloads.push(input);
        bindings = [
          {
            id: bindingId,
            roomId,
            kind: 'github',
            label: 'Demo Repo',
            canonicalTarget: 'calebaiken/demo',
            apiOrigin: 'https://api.github.com',
            credentialEnv: 'GITHUB_TOKEN',
            credentialConfigured: true,
            allowedRefs: ['main'],
            state: 'active',
            version: 1,
            createdAt: '2026-11-23T10:00:00.000Z',
            updatedAt: '2026-11-23T10:00:00.000Z',
          },
        ];
        return true;
      },
      updateBinding: async (id, expectedVersion, patch) => {
        updateCalls.push({ id, expectedVersion, patch });
        bindings = bindings.map(b =>
          b.id === id
            ? {
                ...b,
                state: (patch.state as ProjectBinding['state']) ?? b.state,
                version: b.version + 1,
              }
            : b,
        );
        return true;
      },
      syncBinding: async (): Promise<ProjectSyncResult> => {
        const revItem: ProjectEvidence = {
          id: '00000000-0000-4000-8000-000000000052',
          roomId,
          bindingId,
          kind: 'revision',
          externalKey: `revision:${sha}`,
          title: `Commit ${sha.slice(0, 8)}: Verify CI`,
          summary: `main @ ${sha}`,
          revision: sha,
          ref: 'main',
          state: 'resolved',
          contentHash: 'hash1',
          untrustedData: true,
          metadata: {},
          createdAt: '2026-11-23T10:01:00.000Z',
          updatedAt: '2026-11-23T10:01:00.000Z',
        };
        evidence = [revItem];
        bindings = bindings.map(b => ({ ...b, lastRevision: sha, lastRef: 'main' }));
        return {
          binding: bindings[0]!,
          revision: sha,
          ref: 'main',
          created: 1,
          updated: 0,
          unchanged: 0,
          syncedAt: '2026-11-23T10:01:00.000Z',
          items: [revItem],
        };
      },
      readFile: async (_id, input): Promise<ProjectFileInspection> => ({
        bindingId,
        path: String(input.path),
        revision: sha,
        ref: 'main',
        content: '# Untrusted README excerpt',
        byteLength: 26,
        truncated: false,
        untrustedData: true,
      }),
    });
    if (rerender) {
      rerender(ui);
      return undefined;
    }
    return render(ui);
  };

  try {
    const view = renderPanel()!;
    await user.click(screen.getByText('Project bindings'));

    await user.selectOptions(screen.getByLabelText('Binding source'), 'github');
    await user.type(screen.getByLabelText('Repository target'), 'calebaiken/demo');
    await user.type(screen.getByLabelText('Binding label (optional)'), 'Demo Repo');
    await user.type(screen.getByLabelText('Token environment variable (optional)'), 'GITHUB_TOKEN');
    await user.click(screen.getByRole('button', { name: 'Bind read-only project' }));

    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0]!.kind, 'github');
    assert.equal(createdPayloads[0]!.target, 'calebaiken/demo');
    assert.equal(createdPayloads[0]!.credentialEnv, 'GITHUB_TOKEN');
    assert(typeof createdPayloads[0]!.requestKey === 'string');

    renderPanel(view.rerender);
    await waitFor(() => {
      assert(screen.getByText('Demo Repo'));
    });

    await user.click(screen.getByRole('button', { name: 'Sync Demo Repo' }));
    renderPanel(view.rerender);
    await waitFor(() => {
      assert(screen.getByText(/1 created, 0 updated, 0 unchanged/));
    });
    assert(screen.getByText(`Commit ${sha.slice(0, 8)}: Verify CI`));

    await user.click(screen.getByRole('button', { name: 'Inspect file · Demo Repo' }));
    await user.type(screen.getByLabelText('Relative file path'), 'README.md');
    await user.click(screen.getByRole('button', { name: 'Read file excerpt' }));

    await waitFor(() => {
      assert(screen.getByText(/Untrusted repository data — read-only/));
      assert(screen.getByText('# Untrusted README excerpt'));
    });

    await user.click(screen.getByRole('button', { name: 'Disable Demo Repo' }));
    assert.equal(updateCalls.length, 1);
    assert.deepEqual(updateCalls[0], {
      id: bindingId,
      expectedVersion: 1,
      patch: { state: 'disabled' },
    });
  } finally {
    cleanup();
  }
});
