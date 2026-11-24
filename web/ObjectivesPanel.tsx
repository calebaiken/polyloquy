import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Agent,
  Artifact,
  EvidenceLinkKind,
  Message,
  MonitorProposal,
  Objective,
  ObjectiveDetail,
  ObjectiveEvidenceLink,
  ObjectiveStatus,
  ProjectEvidence,
  Run,
  Thread,
} from '../shared/types.js';
import { Icon, StatusBadge } from './Icons.js';

interface Props {
  roomId: string;
  threadId: string;
  objectives: Objective[];
  agents: Agent[];
  threads: Thread[];
  runs: Run[];
  artifacts: Artifact[];
  messages: Message[];
  projectEvidence?: ProjectEvidence[];
  monitorProposals?: MonitorProposal[];
  busy: boolean;
  focusedObjectiveId?: string;
  save: (objectiveId: string | undefined, input: Record<string, unknown>) => Promise<boolean>;
  loadDetail: (objectiveId: string, signal: AbortSignal) => Promise<ObjectiveDetail>;
  openThread: (threadId: string, messageId?: string) => void;
}

const STATUS_LABELS: Record<ObjectiveStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  blocked: 'Blocked',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

function linkKey(link: { kind: EvidenceLinkKind; id: string }): string {
  return `${link.kind}:${link.id}`;
}

export function ObjectivesPanel({
  roomId,
  threadId,
  objectives,
  agents,
  threads,
  runs,
  artifacts,
  messages,
  projectEvidence = [],
  monitorProposals = [],
  busy,
  focusedObjectiveId,
  save,
  loadDetail,
  openThread,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | ObjectiveStatus>('all');
  const [editing, setEditing] = useState<Objective>();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<ObjectiveStatus>('open');
  const [blocker, setBlocker] = useState('');
  const [linkedThreadId, setLinkedThreadId] = useState('');
  const [ownerAgentId, setOwnerAgentId] = useState('');
  const [pendingLinks, setPendingLinks] = useState<ObjectiveEvidenceLink[]>([]);
  const [selectedEvidence, setSelectedEvidence] = useState('');
  const [detail, setDetail] = useState<ObjectiveDetail>();
  const [detailId, setDetailId] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [evidenceFocusRequest, setEvidenceFocusRequest] = useState(0);
  const evidenceRequest = useRef<AbortController | undefined>(undefined);
  const evidenceSequence = useRef(0);
  const titleInput = useRef<HTMLInputElement>(null);
  const evidenceHeading = useRef<HTMLHeadingElement>(null);
  const requestKey = useRef(crypto.randomUUID());

  const savedObjective = editing && objectives.find(item => item.id === editing.id);
  const staleEdit = !!editing && (!savedObjective || savedObjective.version !== editing.version);

  const showEvidence = useCallback(async (objectiveId: string) => {
    evidenceRequest.current?.abort();
    const sequence = ++evidenceSequence.current;
    setEvidenceFocusRequest(sequence);
    const controller = new AbortController();
    evidenceRequest.current = controller;
    setDetailId(objectiveId);
    setDetail(undefined);
    setDetailError('');
    setDetailLoading(true);
    try {
      const result = await loadDetail(objectiveId, controller.signal);
      if (sequence === evidenceSequence.current && !controller.signal.aborted) {
        setDetail(result);
      }
    } catch (cause) {
      if (sequence === evidenceSequence.current && !controller.signal.aborted) {
        setDetailError(cause instanceof Error ? cause.message : 'Objective evidence could not be loaded.');
      }
    } finally {
      if (sequence === evidenceSequence.current && !controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }, [loadDetail]);

  useEffect(() => {
    if (detailId) {
      evidenceHeading.current?.focus();
      evidenceHeading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [detailId, evidenceFocusRequest]);

  useEffect(() => {
    if (focusedObjectiveId && objectives.some(item => item.id === focusedObjectiveId)) {
      setOpened(true);
      void showEvidence(focusedObjectiveId);
    }
  }, [focusedObjectiveId, objectives, showEvidence]);

  useEffect(() => () => {
    evidenceSequence.current++;
    evidenceRequest.current?.abort();
  }, [roomId]);

  const edit = (objective: Objective) => {
    setEditing(objective);
    setTitle(objective.title);
    setDescription(objective.description);
    setStatus(objective.status);
    setBlocker(objective.blocker ?? '');
    setLinkedThreadId(objective.threadId ?? '');
    setOwnerAgentId(objective.ownerAgentId ?? '');
    setPendingLinks([...objective.links]);
    setSelectedEvidence('');
    titleInput.current?.focus();
  };

  const touchDraft = () => {
    if (!editing) requestKey.current = crypto.randomUUID();
  };

  const reset = () => {
    setEditing(undefined);
    setTitle('');
    setDescription('');
    setStatus('open');
    setBlocker('');
    setLinkedThreadId('');
    setOwnerAgentId('');
    setPendingLinks([]);
    setSelectedEvidence('');
    requestKey.current = crypto.randomUUID();
    titleInput.current?.focus();
  };

  const evidenceOptions: Array<{ key: string; kind: EvidenceLinkKind; id: string; label: string }> = [
    ...runs.map(run => ({
      key: `run:${run.id}`,
      kind: 'run' as const,
      id: run.id,
      label: `Run · ${run.mode} (${run.state})`,
    })),
    ...artifacts.map(artifact => ({
      key: `artifact:${artifact.id}`,
      kind: 'artifact' as const,
      id: artifact.id,
      label: `Artifact · ${artifact.name}`,
    })),
    ...messages
      .filter(message => message.status === 'complete')
      .map(message => ({
        key: `message:${message.id}`,
        kind: 'message' as const,
        id: message.id,
        label: `Message · ${message.origin}: ${message.content.slice(0, 48)}`,
      })),
    ...projectEvidence.map(ev => ({
      key: `project_evidence:${ev.id}`,
      kind: 'project_evidence' as const,
      id: ev.id,
      label: `Project ${ev.kind} · ${ev.title} [untrusted]`,
    })),
    ...monitorProposals.map(proposal => ({
      key: `monitor_proposal:${proposal.id}`,
      kind: 'monitor_proposal' as const,
      id: proposal.id,
      label: `Proposal (${proposal.state}) · ${proposal.title}${proposal.title.includes('[untrusted]') ? '' : ' [untrusted]'}`,
    })),
  ].filter(option => !pendingLinks.some(link => linkKey(link) === option.key));

  const addSelectedEvidence = () => {
    const match = evidenceOptions.find(option => option.key === selectedEvidence);
    if (!match) return;
    touchDraft();
    setPendingLinks(current => [
      ...current,
      { kind: match.kind, id: match.id, label: match.label, addedAt: new Date().toISOString() },
    ]);
    setSelectedEvidence('');
  };

  const removePendingLink = (target: { kind: EvidenceLinkKind; id: string }) => {
    touchDraft();
    const key = linkKey(target);
    setPendingLinks(current => current.filter(item => linkKey(item) !== key));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (staleEdit || !title.trim()) return;
    if (!editing) {
      const payload: Record<string, unknown> = {
        requestKey: requestKey.current,
        title: title.trim(),
        description,
        status,
        ...(blocker.trim() ? { blocker: blocker.trim() } : {}),
        ...(linkedThreadId || threadId ? { threadId: linkedThreadId || threadId } : {}),
        ...(ownerAgentId ? { ownerAgentId } : {}),
        links: pendingLinks.map(link => ({
          kind: link.kind,
          id: link.id,
          ...(link.label ? { label: link.label } : {}),
        })),
      };
      if (await save(undefined, payload)) {
        requestKey.current = crypto.randomUUID();
        reset();
      }
      return;
    }

    const originalKeys = new Set(editing.links.map(linkKey));
    const nextKeys = new Set(pendingLinks.map(linkKey));
    const addLinks = pendingLinks
      .filter(link => !originalKeys.has(linkKey(link)))
      .map(link => ({ kind: link.kind, id: link.id, ...(link.label ? { label: link.label } : {}) }));
    const removeLinks = editing.links
      .filter(link => !nextKeys.has(linkKey(link)))
      .map(link => ({ kind: link.kind, id: link.id }));

    const payload: Record<string, unknown> = {
      expectedVersion: editing.version,
      title: title.trim(),
      description,
      status,
      blocker: blocker.trim() ? blocker.trim() : null,
      threadId: linkedThreadId || null,
      ownerAgentId: ownerAgentId || null,
      ...(addLinks.length ? { addLinks } : {}),
      ...(removeLinks.length ? { removeLinks } : {}),
    };
    if (await save(editing.id, payload)) {
      reset();
    }
  };

  const visibleObjectives = statusFilter === 'all'
    ? objectives
    : objectives.filter(item => item.status === statusFilter);
  const agentLabel = (id?: string) => (id ? agents.find(agent => agent.id === id)?.label ?? 'Saved agent' : 'Unassigned');
  const threadLabel = (id?: string) => (id ? threads.find(thread => thread.id === id)?.title : undefined);

  return (
    <details className="panel objectives-panel" id="room-objectives" open={opened} onToggle={event => setOpened(event.currentTarget.open)}>
      <summary>Objectives <span className="count-label">{objectives.length}</span></summary>
      <p className="muted">Durable goals and linked evidence for this room. Objectives are passive records and never start model execution.</p>
      <label htmlFor="objective-status-filter">
        Filter objectives by status
        <select
          id="objective-status-filter"
          value={statusFilter}
          onChange={event => setStatusFilter(event.target.value as 'all' | ObjectiveStatus)}
        >
          <option value="all">All statuses</option>
          {(Object.keys(STATUS_LABELS) as ObjectiveStatus[]).map(value => (
            <option key={value} value={value}>{STATUS_LABELS[value]}</option>
          ))}
        </select>
      </label>
      {!visibleObjectives.length && (
        <p className="muted">No objectives recorded for this filter yet.</p>
      )}
      <ul className="objective-list">
        {visibleObjectives.map(objective => {
          const linkedTitle = threadLabel(objective.threadId);
          return (
            <li key={objective.id} className="objective-card">
              <div className="objective-card-heading">
                <strong>{objective.title}</strong>
                <StatusBadge state={objective.status} />
              </div>
              {objective.description && <p>{objective.description}</p>}
              {objective.blocker && <p className="muted">Blocker: {objective.blocker}</p>}
              <p className="metadata">
                v{objective.version} · Owner: {agentLabel(objective.ownerAgentId)} · {objective.links.length} evidence link(s)
                {linkedTitle ? ` · Discussion: ${linkedTitle}` : ''}
              </p>
              <div className="button-row">
                <button type="button" disabled={busy} onClick={() => edit(objective)}>Edit {objective.title}</button>
                <button
                  type="button"
                  disabled={detailLoading && detailId === objective.id}
                  onClick={() => { void showEvidence(objective.id); }}
                >
                  Evidence for {objective.title}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <form onSubmit={event => { void submit(event); }} className="objective-form">
        <h3>{editing ? `Edit ${editing.title}` : 'Create a durable objective'}</h3>
        {staleEdit && (
          <div role="alert" className="error">
            <p>A newer saved objective is available. Your draft is preserved. Reloading replaces this draft with the saved objective; cancel to leave it unchanged.</p>
            {savedObjective && (
              <button type="button" disabled={busy} onClick={() => edit(savedObjective)}>
                Reload saved objective
              </button>
            )}
          </div>
        )}
        <fieldset disabled={busy}>
          <legend>Objective record</legend>
          <label htmlFor="objective-title">
            Objective title
            <input
              ref={titleInput}
              id="objective-title"
              value={title}
              maxLength={160}
              onChange={event => { touchDraft(); setTitle(event.target.value); }}
              required
            />
          </label>
          <label htmlFor="objective-description">
            Objective description
            <textarea
              id="objective-description"
              rows={3}
              value={description}
              maxLength={8000}
              onChange={event => { touchDraft(); setDescription(event.target.value); }}
            />
          </label>
          <div className="field-grid">
            <label htmlFor="objective-status">
              Objective status
              <select
                id="objective-status"
                value={status}
                onChange={event => { touchDraft(); setStatus(event.target.value as ObjectiveStatus); }}
              >
                {(Object.keys(STATUS_LABELS) as ObjectiveStatus[]).map(value => (
                  <option key={value} value={value}>{STATUS_LABELS[value]}</option>
                ))}
              </select>
            </label>
            <label htmlFor="objective-owner">
              Owner agent
              <select
                id="objective-owner"
                value={ownerAgentId}
                onChange={event => { touchDraft(); setOwnerAgentId(event.target.value); }}
              >
                <option value="">Unassigned</option>
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>{agent.label}</option>
                ))}
              </select>
            </label>
          </div>
          <label htmlFor="objective-thread">
            Linked discussion
            <select
              id="objective-thread"
              value={linkedThreadId}
              onChange={event => { touchDraft(); setLinkedThreadId(event.target.value); }}
            >
              <option value="">{!editing && threadId ? 'Current discussion (default)' : 'None'}</option>
              {threads.map(item => (
                <option key={item.id} value={item.id}>{item.title}</option>
              ))}
            </select>
          </label>
          <label htmlFor="objective-blocker">
            Blocker note
            <input
              id="objective-blocker"
              value={blocker}
              maxLength={500}
              placeholder="Optional blocker summary"
              onChange={event => { touchDraft(); setBlocker(event.target.value); }}
            />
          </label>
          <label htmlFor="objective-evidence-picker">
            Link evidence
            <select
              id="objective-evidence-picker"
              value={selectedEvidence}
              onChange={event => setSelectedEvidence(event.target.value)}
            >
              <option value="">Select run, artifact, or message</option>
              {evidenceOptions.map(option => (
                <option key={option.key} value={option.key}>{option.label}</option>
              ))}
            </select>
          </label>
          <div className="button-row">
            <button type="button" disabled={!selectedEvidence || pendingLinks.length >= 50} onClick={addSelectedEvidence}>
              Add evidence link
            </button>
          </div>
          {!!pendingLinks.length && (
            <ul className="evidence-pending-list" aria-label="Pending evidence links">
              {pendingLinks.map(link => (
                <li key={linkKey(link)}>
                  <span>{link.label ?? `${link.kind} ${link.id}`}</span>
                  <button type="button" onClick={() => removePendingLink(link)}>
                    Remove {link.label ?? link.kind}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="agent-permissions">
            <Icon name="shield" size={16} />
            Objectives are durable records. Creating or updating an objective never runs a model.
          </p>
          <div className="button-row">
            <button className="primary-button" disabled={staleEdit || !title.trim()}>
              {busy ? 'Saving objective…' : editing ? 'Save objective changes' : 'Create objective'}
            </button>
            {editing && (
              <button type="button" onClick={reset}>Cancel objective edit</button>
            )}
          </div>
        </fieldset>
      </form>

      {!!detailId && (
        <section className="objective-evidence" aria-labelledby="objective-evidence-heading">
          <div className="section-heading">
            <h3 id="objective-evidence-heading" ref={evidenceHeading} tabIndex={-1}>
              Evidence · {objectives.find(item => item.id === detailId)?.title ?? 'Objective'}
            </h3>
            <button type="button" disabled={detailLoading} onClick={() => { void showEvidence(detailId); }}>
              Refresh evidence
            </button>
          </div>
          {detailLoading && <p role="status">Loading objective evidence…</p>}
          {detailError && <p className="error" role="alert">{detailError} Use Refresh evidence to retry.</p>}
          {detail && (
            <>
              <p className="muted">
                {detail.evidence.length} linked evidence record{detail.evidence.length === 1 ? '' : 's'}
              </p>
              {!detail.evidence.length && <p className="muted">No evidence links attached to this objective yet.</p>}
              {!!detail.evidence.length && (
                <ul className="evidence-list">
                  {detail.evidence.map(item => (
                    <li key={`${item.kind}:${item.id}`} className="evidence-item">
                      <div className="search-hit-header">
                        <span className="count-label">{item.kind}</span>
                        <strong>{item.title ?? item.label ?? item.id}</strong>
                        {item.state && <StatusBadge state={item.state} />}
                      </div>
                      {item.missing ? (
                        <p className="muted">Missing or out of scope ({item.id})</p>
                      ) : (
                        item.snippet && <p>{item.snippet}</p>
                      )}
                      {item.threadId && (
                        <button
                          type="button"
                          onClick={() => openThread(item.threadId!, item.kind === 'message' ? item.id : undefined)}
                        >
                          Open discussion
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      )}
    </details>
  );
}
