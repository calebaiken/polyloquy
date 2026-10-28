import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Agent, Message, Run } from '../shared/types.js';
import type { BrowserModel } from './api.js';
import { Icon, StatusBadge } from './Icons.js';

export interface AgentInput {
  modelId: string; label: string; role: string; responsibilities: string; context: string;
  reasoning?: string; enabled: boolean;
}
export type AgentMutation = AgentInput | (Partial<AgentInput> & { expectedVersion: number });
export interface AgentHistory { agentId: string; runs: Run[]; messages: Message[]; truncated: boolean; limit: number; totalRuns: number }
interface Props {
  roomId: string; agents: Agent[]; models: BrowserModel[]; busy: boolean;
  save: (agentId: string | undefined, input: AgentMutation) => Promise<boolean>;
  loadHistory: (agentId: string, signal: AbortSignal) => Promise<AgentHistory>;
  openThread: (threadId: string, promptId: string) => void;
}

export function AgentsPanel({ roomId, agents, models, busy, save, loadHistory, openThread }: Props) {
  const initial = (): AgentInput => ({ modelId: models.find(model => model.enabled)?.id ?? '', label: '', role: 'Collaborator', responsibilities: '', context: '', enabled: true });
  const [editing, setEditing] = useState<Agent>();
  const [draft, setDraft] = useState<AgentInput>(initial);
  const [history, setHistory] = useState<AgentHistory>();
  const [historyId, setHistoryId] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyFocusRequest, setHistoryFocusRequest] = useState(0);
  const historyRequest = useRef<AbortController | undefined>(undefined);
  const historySequence = useRef(0);
  const labelInput = useRef<HTMLInputElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const model = models.find(item => item.id === draft.modelId);
  const savedProfile = editing && agents.find(agent => agent.id === editing.id);
  const staleEdit = !!editing && (!savedProfile || savedProfile.version !== editing.version);

  useEffect(() => {
    if (!draft.modelId && models.some(item => item.enabled)) setDraft(current => ({ ...current, modelId: models.find(item => item.enabled)!.id }));
  }, [draft.modelId, models]);
  useEffect(() => { if (editing) labelInput.current?.focus(); }, [editing]);
  useEffect(() => {
    if (historyId) {
      historyHeading.current?.focus();
      historyHeading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [historyId, historyFocusRequest]);
  useEffect(() => () => { historySequence.current++; historyRequest.current?.abort(); }, [roomId]);

  const edit = (agent: Agent) => {
    setEditing(agent);
    setDraft({ modelId: agent.modelId, label: agent.label, role: agent.role, responsibilities: agent.responsibilities, context: agent.context, reasoning: agent.reasoning, enabled: agent.enabled });
  };
  const reset = () => { setEditing(undefined); setDraft(initial()); labelInput.current?.focus(); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (staleEdit) return;
    const input = { ...draft, label: draft.label.trim(), role: draft.role.trim(), reasoning: editing ? draft.reasoning ?? '' : draft.reasoning || undefined };
    if (await save(editing?.id, editing ? { ...input, expectedVersion: editing.version } : input)) reset();
  };
  const showHistory = async (agentId: string) => {
    historyRequest.current?.abort();
    const sequence = ++historySequence.current;
    setHistoryFocusRequest(sequence);
    const controller = new AbortController(); historyRequest.current = controller;
    setHistoryId(agentId); setHistory(undefined); setHistoryError(''); setHistoryLoading(true);
    try {
      const result = await loadHistory(agentId, controller.signal);
      if (sequence === historySequence.current && !controller.signal.aborted) setHistory(result);
    } catch (cause) {
      if (sequence === historySequence.current && !controller.signal.aborted) setHistoryError(cause instanceof Error ? cause.message : 'Agent history could not be loaded.');
    } finally { if (sequence === historySequence.current && !controller.signal.aborted) setHistoryLoading(false); }
  };

  return <details className="panel agents-panel" id="agent-directory">
    <summary>Agent directory <span className="count-label">{agents.length}</span></summary>
    <p className="muted">Persistent identities for this room. An enabled identity is available for selection; it does not mean a model is running. This server must stay running for execution and access.</p>
    {!agents.length && <p>No saved agents yet. Create one below, then select it in the composer.</p>}
    <ul className="agent-directory-list">{agents.map(agent => <li key={agent.id} className="agent-directory-card">
      <div className="agent-directory-heading"><strong>{agent.label}</strong><span className="agent-availability">{!agent.enabled ? 'Disabled for new runs' : models.some(item => item.id === agent.modelId && item.enabled) ? 'Available for selection' : 'Model disabled'}</span></div>
      <p>{agent.role} · {models.find(item => item.id === agent.modelId)?.label ?? agent.modelId}</p>
      <p className="metadata">Profile v{agent.version} · {agent.id}</p>
      <div className="button-row"><button type="button" disabled={busy} onClick={() => edit(agent)}>Edit {agent.label}</button><button type="button" disabled={busy} onClick={() => { void save(agent.id, { enabled: !agent.enabled, expectedVersion: agent.version }); }}>{agent.enabled ? 'Disable' : 'Enable'} {agent.label}</button><button type="button" disabled={historyLoading && historyId === agent.id} onClick={() => { void showHistory(agent.id); }}>History for {agent.label}</button></div>
    </li>)}</ul>
    <form onSubmit={event => { void submit(event); }} className="agent-profile-form">
      <h3>{editing ? `Edit ${editing.label}` : 'Create a persistent agent'}</h3>
      <p className="muted">Profile changes apply to future runs. Previous and active executions keep the identity and context they started with.</p>
      {staleEdit && <div role="alert"><p>A newer saved profile is available. Your draft is preserved. Reloading replaces this draft with the saved profile; cancel to leave it unchanged.</p>{savedProfile && <button type="button" disabled={busy} onClick={() => edit(savedProfile)}>Reload saved profile</button>}</div>}
      <fieldset disabled={busy}><legend>Agent profile</legend>
        <label htmlFor="agent-label">Agent name<input ref={labelInput} id="agent-label" value={draft.label} maxLength={80} onChange={event => setDraft({ ...draft, label: event.target.value })} required /></label>
        <label htmlFor="agent-model">Agent model<select id="agent-model" value={draft.modelId} onChange={event => setDraft({ ...draft, modelId: event.target.value, reasoning: undefined })} required><option value="" disabled>Choose a configured model</option>{models.map(item => <option key={item.id} value={item.id}>{item.label}{item.enabled ? '' : ' · model disabled'}</option>)}</select></label>
        <label htmlFor="agent-role">Agent role<input id="agent-role" value={draft.role} maxLength={160} onChange={event => setDraft({ ...draft, role: event.target.value })} required /></label>
        <label htmlFor="agent-responsibilities">Responsibilities<textarea id="agent-responsibilities" rows={3} value={draft.responsibilities} maxLength={2000} onChange={event => setDraft({ ...draft, responsibilities: event.target.value })} /></label>
        <label htmlFor="agent-context">Agent working context<textarea id="agent-context" rows={4} value={draft.context} maxLength={8000} onChange={event => setDraft({ ...draft, context: event.target.value })} /></label>
        {!!model?.capabilities.reasoning.length && <label htmlFor="agent-reasoning">Agent reasoning<select id="agent-reasoning" value={draft.reasoning ?? ''} onChange={event => setDraft({ ...draft, reasoning: event.target.value || undefined })}><option value="">Provider default</option>{model.capabilities.reasoning.map(value => <option key={value}>{value}</option>)}</select></label>}
        <label><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />Available for new runs</label>
        <p className="agent-permissions"><Icon name="shield" size={16} />Tools keep the room's existing exact-action human approval boundary. A profile grants no additional access.</p>
        <div className="button-row"><button className="primary-button" disabled={staleEdit || !draft.label.trim() || !draft.role.trim() || !draft.modelId}>{busy ? 'Saving agent…' : editing ? 'Save agent changes' : 'Create agent'}</button>{editing && <button type="button" onClick={reset}>Cancel profile edit</button>}</div>
      </fieldset>
    </form>
    {!!historyId && <section className="agent-history" aria-labelledby="agent-history-heading">
      <div className="section-heading"><h3 id="agent-history-heading" ref={historyHeading} tabIndex={-1}>History · {agents.find(agent => agent.id === historyId)?.label ?? 'Agent'}</h3><button type="button" disabled={historyLoading} onClick={() => { void showHistory(historyId); }}>Refresh history</button></div>
      {historyLoading && <p role="status">Loading agent history…</p>}
      {historyError && <p className="error" role="alert">{historyError} Use Refresh history to retry.</p>}
      {history && <>
        <p className="muted">Showing {history.runs.length} of {history.totalRuns} recorded runs{history.truncated ? ' · history is limited; older runs or messages may not be shown' : ''}.</p>
        {!history.runs.length && <p>This identity has no recorded executions yet.</p>}
        {history.runs.map(run => {
          const participant = run.participants.find(item => item.agentId === historyId);
          const messages = history.messages.filter(message => message.runId === run.id);
          return <article className="agent-history-run" key={run.id}><h4>{run.mode} <StatusBadge state={run.state} /></h4><p>{participant?.label ?? 'Agent'} · profile v{participant?.agentVersion ?? 'unavailable'}</p><p className="metadata">{new Date(run.createdAt).toLocaleString()} · {run.id}</p><button type="button" onClick={() => openThread(run.threadId, run.promptMessageId)}>Open conversation</button><details><summary>Agent results <span className="count-label">{messages.length}</span></summary>{messages.map(message => <div key={message.id}><p className="metadata">{message.kind} · {message.status}</p><pre>{message.content || '(No text response)'}</pre></div>)}</details></article>;
        })}
      </>}
    </section>}
  </details>;
}
