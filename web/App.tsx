import { useEffect, useRef, useState } from 'react';
import type { ModelConfig, MonitorCheckResult, ObjectiveDetail, ProjectFileInspection, ProjectSyncResult, Room, SearchPage, Thread } from '../shared/types.js';
import { api } from './api.js';
import { useForum } from './useForum.js';
import { Sidebar } from './Sidebar.js';
import { Composer } from './Composer.js';
import type { RunDraft } from './Composer.js';
import { Conversation } from './Conversation.js';
import { RunInspector } from './RunInspector.js';
import { ModelRegistry } from './ModelRegistry.js';
import { RoutingPanel } from './RoutingPanel.js';
import { RoomContext } from './RoomContext.js';
import { ToolsPanel } from './ToolsPanel.js';
import { Icon, StatusBadge } from './Icons.js';
import { AgentsPanel } from './AgentsPanel.js';
import type { AgentHistory } from './AgentsPanel.js';
import { InboxPanel } from './InboxPanel.js';
import { MonitorsPanel } from './MonitorsPanel.js';
import { ObjectivesPanel } from './ObjectivesPanel.js';
import { ProjectsPanel } from './ProjectsPanel.js';
import { SearchPanel } from './SearchPanel.js';

export function App() {
  const [roomId, setRoomId] = useState('');
  const [threadId, setThreadId] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationButton = useRef<HTMLButtonElement>(null);
  const wasNavigationOpen = useRef(false);
  const [messageTarget, setMessageTarget] = useState('');
  const [focusedObjectiveId, setFocusedObjectiveId] = useState('');
  const { state, loading, error, stream, refresh } = useForum(roomId, threadId);
  const room = state.rooms.find(candidate => candidate.id === roomId);
  const thread = state.threads.find(candidate => candidate.id === threadId);
  const threadRuns = state.runs.filter(run => run.threadId === threadId);
  const roomAgents = state.agents.filter(agent => agent.roomId === roomId);
  const runIds = new Set(threadRuns.map(run => run.id));
  const otherApprovals = state.approvals.filter(approval => approval.state === 'pending' && !runIds.has(approval.runId));
  const currentApprovals = state.approvals.filter(approval => approval.state === 'pending' && runIds.has(approval.runId));
  const activeRuns = threadRuns.filter(run => ['queued', 'running', 'waiting_approval', 'paused', 'interrupted'].includes(run.state));

  useEffect(() => {
    const shouldRestore = wasNavigationOpen.current && !navigationOpen;
    wasNavigationOpen.current = navigationOpen;
    if (!shouldRestore) return;
    const frame = requestAnimationFrame(() => {
      const target = window.matchMedia('(max-width: 800px)').matches ? navigationButton.current : document.getElementById('main-content');
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [navigationOpen]);

  useEffect(() => {
    if (!navigationOpen) return;
    const shell = document.getElementById('workspace-navigation');
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    shell?.querySelector<HTMLButtonElement>('button')?.focus();
    const close = () => { setNavigationOpen(false); };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key !== 'Tab' || !shell) return;
      const controls = Array.from(shell.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, a[href]'));
      const first = controls[0]; const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const compact = window.matchMedia('(max-width: 800px)');
    const resize = () => { if (!compact.matches) close(); };
    document.addEventListener('keydown', keyboard); compact.addEventListener('change', resize);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', keyboard); compact.removeEventListener('change', resize); };
  }, [navigationOpen]);

  useEffect(() => {
    if (!messageTarget || !state.messages.some(message => message.id === messageTarget)) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(`message-${messageTarget}`);
      target?.scrollIntoView({ block: 'nearest' }); target?.focus({ preventScroll: true }); setMessageTarget('');
    });
    return () => cancelAnimationFrame(frame);
  }, [messageTarget, state.messages]);

  useEffect(() => {
    if (loading) return;
    if (!roomId && state.rooms[0]) setRoomId(state.rooms[0].id);
    const firstThread = state.threads.find(candidate => candidate.roomId === roomId);
    if (roomId && !threadId && firstThread) setThreadId(firstThread.id);
  }, [loading, roomId, threadId, state.rooms, state.threads]);

  const selectRoom = (id: string) => { setThreadId(''); setRoomId(id); setFocusedObjectiveId(''); setActionError(''); setNotice(''); setNavigationOpen(false); };
  const selectThread = (id: string) => { setThreadId(id); setActionError(''); setNotice(''); setNavigationOpen(false); };
  const attempt = async (work: () => Promise<void>, success: string): Promise<boolean> => {
    setBusy(true); setActionError(''); setNotice('');
    try { await work(); setNotice(success); await refresh(); return true; }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : 'The action failed'); return false; }
    finally { setBusy(false); }
  };
  const createRoom = async (name: string) => attempt(async () => {
    const created = await api<Room>('/rooms', { name }); selectRoom(created.id);
  }, 'Room created.');
  const createThread = async (title: string) => attempt(async () => {
    const created = await api<Thread>(`/rooms/${encodeURIComponent(roomId)}/threads`, { title }); setThreadId(created.id); setNavigationOpen(false);
  }, 'Thread created.');
  const send = async (draft: RunDraft) => attempt(async () => {
    await api(`/threads/${encodeURIComponent(threadId)}/runs`, draft);
  }, 'Run submitted. Streaming responses and execution states appear below.');
  const saveModel = async (config: ModelConfig) => attempt(async () => {
    await api(`/models/${encodeURIComponent(config.id)}`, config, 'PUT');
  }, 'Model metadata saved.');

  return <>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="app-header" inert={navigationOpen || undefined}>
      <div className="brand"><span className="brand-mark"><Icon name="book" size={24} /></span><div><p className="eyebrow">Crimson Archive</p><h1>Polyloquy</h1></div></div>
      <div className="header-actions"><span className="local-label">The always-on workspace for collaborative AI agents.</span><div className="connection" role="status"><StatusBadge state={loading ? 'loading' : roomId ? stream : 'idle'} /><button className="icon-button" type="button" aria-label="Refresh" title="Refresh current state" disabled={loading} onClick={() => { void refresh(); }}><Icon name="refresh" /></button></div><button className="mobile-navigation" ref={navigationButton} aria-expanded={navigationOpen} aria-controls="workspace-navigation" onClick={() => setNavigationOpen(true)}><Icon name="menu" />Browse rooms</button></div>
    </header>
    <div className="app-layout">
      {navigationOpen && <div className="navigation-backdrop" aria-hidden="true" onClick={() => { setNavigationOpen(false); }} />}
      <div id="workspace-navigation" className="navigation-shell" data-open={navigationOpen} role={navigationOpen ? 'dialog' : undefined} aria-modal={navigationOpen || undefined} aria-label={navigationOpen ? 'Browse workspace' : undefined}>
        <button className="close-navigation" onClick={() => { setNavigationOpen(false); }}><Icon name="close" />Close navigation</button>
        <Sidebar rooms={state.rooms} threads={state.threads} roomId={roomId} threadId={threadId} busy={busy} selectRoom={selectRoom} selectThread={selectThread} createRoom={createRoom} createThread={createThread} />
      </div>
      <main id="main-content" tabIndex={-1} inert={navigationOpen || undefined}>
        <div className="workspace-heading"><div><p className="eyebrow">Workspace / {room?.name ?? 'Getting started'}</p><p className="workspace-subtitle">Independent perspectives. A common thread.</p></div><a className="activity-link" href="#execution-heading"><Icon name="activity" />{activeRuns.length} active<span className="sr-only"> runs in this thread</span></a></div>
        {(actionError || error) && <div role="alert" className="error"><strong>Action needs attention:</strong> {actionError || error}</div>}
        {notice && <p className="notice" role="status"><span aria-hidden="true">✓</span> {notice}</p>}
        {!!currentApprovals.length && <div className="approval-notice" role="status"><Icon name="shield" /><span>{currentApprovals.length} action{currentApprovals.length === 1 ? '' : 's'} awaiting your approval.</span><a className="quiet-link" href="#approval-requests">Review exact action <span aria-hidden="true">↗</span></a></div>}
        {otherApprovals.map(approval => { const related = state.runs.find(run => run.id === approval.runId); return related && <div className="approval-notice" key={approval.id}><Icon name="shield" /><span>An action in another thread needs your review.</span><button onClick={() => { selectThread(related.threadId); setMessageTarget(related.promptMessageId); }}>Review request</button></div>; })}
        <div className="workspace-grid"><div className="conversation-column">
        {loading && <p className="loading-state" role="status">Loading this workspace…</p>}
        <Conversation messages={state.messages} runs={state.runs} threadTitle={thread?.title} browse={() => {
          if (window.matchMedia('(max-width: 800px)').matches) setNavigationOpen(true);
          else document.querySelector<HTMLButtonElement>('.nav-add')?.focus();
        }} />
        <Composer models={state.models} agents={roomAgents} busy={busy} enabled={!!thread && !loading} send={send} />
        {room && <InboxPanel key={`inbox-${room.id}-${threadId}`} roomId={room.id} threadId={threadId} agents={roomAgents} models={state.models} messages={state.messages} runs={state.runs} eventCursor={state.eventCursor} refresh={refresh} openThread={selectThread} />}
        </div><aside className="activity-column" aria-label="Thread activity">
        <RunInspector runs={threadRuns} jobs={state.jobs} usage={state.usage} approvals={state.approvals.filter(item => runIds.has(item.runId))} artifacts={state.artifacts.filter(item => runIds.has(item.runId))} busy={busy}
          control={async (id, action) => { await attempt(async () => { await api(`/runs/${encodeURIComponent(id)}/control`, { action }); }, `Run ${action} requested.`); }}
          decide={async (id, decision, digest) => {
            const accepted = await attempt(async () => {
              await api(`/approvals/${encodeURIComponent(id)}`, { decision, digest });
            }, decision === 'approve' ? 'Exact action approved.' : 'Action denied.');
            if (!accepted) await refresh();
          }} />
        {room && <AgentsPanel key={`agents-${room.id}`} roomId={room.id} agents={roomAgents} models={state.models} busy={busy}
          save={async (agentId, input) => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/agents${agentId ? `/${encodeURIComponent(agentId)}` : ''}`, input, agentId ? 'PATCH' : 'POST'); }, agentId ? 'Agent profile updated. Future runs use these changes.' : 'Persistent agent created. Select it in the composer.')}
          loadHistory={(agentId, signal) => api<AgentHistory>(`/rooms/${encodeURIComponent(room.id)}/agents/${encodeURIComponent(agentId)}/history`, undefined, 'GET', signal)}
          openThread={(id, promptId) => { selectThread(id); setMessageTarget(promptId); }} />}
        {room && <SearchPanel key={`search-${room.id}`} roomId={room.id} threadId={threadId} agents={roomAgents}
          search={(params, signal) => api<SearchPage>(`/rooms/${encodeURIComponent(room.id)}/search?${params.toString()}`, undefined, 'GET', signal)}
          openThread={(id, messageId) => { selectThread(id); if (messageId) setMessageTarget(messageId); }}
          openObjective={objectiveId => { setFocusedObjectiveId(objectiveId); }} />}
        {room && <ObjectivesPanel key={`objectives-${room.id}`} roomId={room.id} threadId={threadId}
          objectives={state.objectives} agents={roomAgents} threads={state.threads} runs={state.runs}
          artifacts={state.artifacts} messages={state.messages} projectEvidence={state.projectEvidence}
          monitorProposals={state.monitorProposals} busy={busy} focusedObjectiveId={focusedObjectiveId}
          save={async (objectiveId, input) => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/objectives${objectiveId ? `/${encodeURIComponent(objectiveId)}` : ''}`, input, objectiveId ? 'PATCH' : 'POST'); }, objectiveId ? 'Objective updated.' : 'Durable objective created.')}
          loadDetail={(objectiveId, signal) => api<ObjectiveDetail>(`/rooms/${encodeURIComponent(room.id)}/objectives/${encodeURIComponent(objectiveId)}`, undefined, 'GET', signal)}
          openThread={(id, messageId) => { selectThread(id); if (messageId) setMessageTarget(messageId); }} />}
        {room && <ProjectsPanel key={`projects-${room.id}`} roomId={room.id}
          bindings={state.projectBindings} evidence={state.projectEvidence} busy={busy}
          createBinding={async input => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/projects`, input, 'POST'); }, 'Read-only project binding added.')}
          updateBinding={async (bindingId, expectedVersion, patch) => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/projects/${encodeURIComponent(bindingId)}`, { expectedVersion, ...patch }, 'PATCH'); }, 'Project binding updated.')}
          syncBinding={async (bindingId, input) => {
            const result = await api<ProjectSyncResult>(`/rooms/${encodeURIComponent(room.id)}/projects/${encodeURIComponent(bindingId)}/sync`, input, 'POST');
            await refresh();
            return result;
          }}
          readFile={async (bindingId, input) => {
            const result = await api<ProjectFileInspection>(`/rooms/${encodeURIComponent(room.id)}/projects/${encodeURIComponent(bindingId)}/file`, input, 'POST');
            if (result.evidence) await refresh();
            return result;
          }} />}
        {room && <MonitorsPanel key={`monitors-${room.id}`} roomId={room.id} threadId={threadId}
          bindings={state.projectBindings} agents={roomAgents} monitors={state.projectMonitors}
          proposals={state.monitorProposals} busy={busy}
          createMonitor={async input => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/monitors`, input, 'POST'); }, 'Proactive monitor created.')}
          updateMonitor={async (monitorId, expectedVersion, patch) => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/monitors/${encodeURIComponent(monitorId)}`, { expectedVersion, ...patch }, 'PATCH'); }, 'Proactive monitor updated.')}
          checkMonitor={async monitorId => {
            const result = await api<MonitorCheckResult>(`/rooms/${encodeURIComponent(room.id)}/monitors/${encodeURIComponent(monitorId)}/check`, {}, 'POST');
            await refresh();
            return result;
          }}
          decideProposal={async (proposalId, expectedVersion, decision) => attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}/monitor-proposals/${encodeURIComponent(proposalId)}/decide`, { expectedVersion, decision }, 'POST'); }, decision === 'deliver' ? 'Proposal delivered to Agent Inbox.' : 'Proposal dismissed.')} />}
        <details className="panel workspace-settings" id="workspace-settings"><summary>Workspace settings</summary><p className="muted">Context, tools and model configuration for this room.</p>
        {room && <RoomContext key={`context-${room.id}`} room={room} busy={busy} save={async context => { await attempt(async () => { await api(`/rooms/${encodeURIComponent(room.id)}`, { context }, 'PATCH'); }, 'Project context saved.'); }} />}
        {room && <ToolsPanel key={`tools-${room.id}`} runs={state.runs} busy={busy} request={async (runId, tool, args) => attempt(async () => { await api('/tools/request', { runId, tool, args }); }, 'Approval request created. Review the exact action above.')} />}
        <RoutingPanel models={state.models} busy={busy} saveWeights={async value => attempt(async () => { await api('/routing', value, 'PUT'); }, 'Routing preferences saved.')} />
        <ModelRegistry models={state.models} busy={busy} save={saveModel} />
        </details><p className="workspace-footnote"><Icon name="shield" size={14} />Stored locally. The server must stay running for access and execution; remote models run only when configured.</p>
        </aside></div>
      </main>
    </div>
  </>;
}
