import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Agent, AgentCommunication, AgentDelivery, AgentTask, Message, Run } from '../shared/types.js';
import { api } from './api.js';
import type { BrowserModel } from './api.js';
import { StatusBadge } from './Icons.js';

export interface CommunicationPage {
  items: Array<{ cursor: number; communication: AgentCommunication; deliveries: AgentDelivery[]; tasks: AgentTask[] }>;
  nextCursor: number; hasMore: boolean;
}
interface Props {
  roomId: string; threadId: string; agents: Agent[]; models: BrowserModel[];
  messages: Message[]; runs: Run[]; eventCursor: number;
  refresh: () => Promise<void>; openThread: (threadId: string) => void;
}
const empty: CommunicationPage = { items: [], nextCursor: 0, hasMore: false };
// Bounded in-memory development-client drafts, never credentials or an offline command queue.
const drafts = new Map<string, { body: string; kind: 'note' | 'work_request'; mentions: string[]; source: string; requestKey: string }>();

export function InboxPanel({ roomId, threadId, agents, models, messages, runs, eventCursor, refresh, openThread }: Props) {
  const draftKey = `${roomId}/${threadId}`;
  const savedDraft = drafts.get(draftKey);
  const [opened, setOpened] = useState(false);
  const [address, setAddress] = useState('');
  const [direction, setDirection] = useState('inbox');
  const [page, setPage] = useState<CommunicationPage>(empty);
  const [after, setAfter] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [body, setBody] = useState(savedDraft?.body ?? '');
  const [kind, setKind] = useState<'note' | 'work_request'>(savedDraft?.kind ?? 'work_request');
  const [mentions, setMentions] = useState<string[]>(savedDraft?.mentions ?? []);
  const [source, setSource] = useState(savedDraft?.source ?? '');
  const [reload, setReload] = useState(0);
  const requestKey = useRef(savedDraft?.requestKey ?? crypto.randomUUID());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    drafts.set(draftKey, { body, kind, mentions, source, requestKey: requestKey.current });
    if (drafts.size > 20) drafts.delete(drafts.keys().next().value!);
  }, [draftKey, body, kind, mentions, source]);
  const endpoint = `/rooms/${encodeURIComponent(roomId)}`;
  const query = useCallback(() => new URLSearchParams({ direction, after: String(after), limit: '25', ...(address ? { agentId: address } : {}) }).toString(), [address, direction, after]);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController(); let alive = true;
    setLoading(true);
    void api<CommunicationPage>(`${endpoint}/communications?${query()}`, undefined, 'GET', controller.signal).then(result => {
      if (alive) { setPage(result); setError(''); }
    }).catch(cause => { if (alive && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to read inbox'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; controller.abort(); };
  }, [endpoint, opened, query, eventCursor, reload]);
  const edit = () => { requestKey.current = crypto.randomUUID(); setNotice(''); };
  const perform = async (work: () => Promise<unknown>, success: string) => {
    if (busy) return false;
    setBusy(true); setError(''); setNotice('');
    try {
      await work();
      if (mounted.current) { setNotice(success); setReload(value => value + 1); await refresh(); }
      return true;
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : 'Action failed; your draft is preserved.'); return false; }
    finally { if (mounted.current) setBusy(false); }
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await perform(() => api(`${endpoint}/communications`, {
      requestKey: requestKey.current, threadId, kind,
      mentions: mentions.map(agentId => ({ kind: 'agent', agentId })),
      ...(source ? { sourceMessageId: source } : { body }),
    }), 'Delivered. Work requests need explicit activation in the addressed agent inbox.');
    if (saved && mounted.current) { setBody(''); setSource(''); requestKey.current = crypto.randomUUID(); }
  };
  const completedRuns = new Set(runs.filter(run => run.state === 'completed').map(run => run.id));
  const forwardable = messages.filter(message => message.origin === 'agent' && message.agentId && message.status === 'complete' && message.runId && completedRuns.has(message.runId));
  const label = (id?: string) => id ? agents.find(agent => agent.id === id)?.label ?? 'Saved agent' : 'Owner';
  return <details className="panel inbox-panel" open={opened} onToggle={event => setOpened(event.currentTarget.open)}>
    <summary>Agent communication</summary>
    <p className="muted">Durable inboxes. Delivery does not run a model. Activation currently uses deterministic mock agents.</p>
    {error && <p role="alert" className="error">{error} Your draft is preserved; retry the same unchanged request if its result is uncertain.</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!agents.length && <p>Create a persistent agent in the directory to address a message.</p>}
    {!!agents.length && <form onSubmit={event => { void send(event); }}>
      <fieldset disabled={busy || !threadId}>
        <legend>Address agents in this discussion</legend>
        <div className="inbox-mentions">{agents.map(agent => <label key={agent.id}><input type="checkbox" checked={mentions.includes(agent.id)} disabled={!mentions.includes(agent.id) && mentions.length >= 8} onChange={event => { edit(); setMentions(current => event.target.checked ? [...current, agent.id] : current.filter(id => id !== agent.id)); }} />{agent.label}{!agent.enabled && ' (disabled for activation)'}</label>)}</div>
        <label>Communication type<select value={kind} onChange={event => { edit(); setKind(event.target.value as typeof kind); }}><option value="work_request">Work request — activate separately</option><option value="note">Note — no activation</option></select></label>
        <label>Message source<select value={source} onChange={event => { edit(); setSource(event.target.value); }}><option value="">Write as owner</option>{forwardable.map(message => <option key={message.id} value={message.id}>Forward {label(message.agentId)}: {message.content.slice(0, 60)}</option>)}</select></label>
        {source ? <p className="muted">You authorize forwarding the exact saved response. Its agent identity and execution provenance are resolved on the server. No text automatically sends or activates work.</p> : <label>Inbox message<textarea value={body} maxLength={24000} required onChange={event => { edit(); setBody(event.target.value); }} /></label>}
        <button type="submit" disabled={!mentions.length || (!source && !body.trim())}>{busy ? 'Delivering…' : 'Deliver to agent inboxes'}</button>
      </fieldset>
    </form>}
    <div className="inbox-filters"><label>Mailbox<select value={address} disabled={busy} onChange={event => { setAddress(event.target.value); setAfter(0); setPage(empty); }}><option value="">Owner</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.label}</option>)}</select></label>
      <label>Direction<select value={direction} disabled={busy} onChange={event => { setDirection(event.target.value); setAfter(0); setPage(empty); }}><option value="inbox">Incoming</option><option value="outbox">Outgoing</option></select></label>
      <button type="button" disabled={loading || busy} onClick={() => setReload(value => value + 1)}>Refresh mailbox</button>
    </div>
    {loading && <p role="status">Refreshing mailbox…</p>}
    {!loading && !page.items.length && <p className="muted">No messages on this page. Reading a mailbox does not consume deliveries or activate agents.</p>}
    <ol className="inbox-list" aria-label="Mailbox communications">{page.items.map(({ communication, deliveries, tasks }) => <li key={communication.id}>
      <article aria-label={`${communication.kind} from ${communication.sender.kind === 'human' ? 'Owner' : label(communication.sender.agentId)}`}>
        <header><strong>{communication.sender.kind === 'human' ? 'Owner' : label(communication.sender.agentId)}</strong><span>{communication.kind.replace('_', ' ')}</span></header>
        <p className="inbox-body">{communication.body}</p>
        <p className="muted">To {communication.recipientHuman ? 'Owner' : communication.recipientAgentIds.map(id => label(id)).join(', ')} · {new Date(communication.createdAt).toLocaleString()}</p>
        <button type="button" onClick={() => openThread(communication.threadId)}>Open discussion</button>
        {deliveries.filter(delivery => direction === 'outbox' || delivery.agentId === (address || undefined)).map(delivery => {
          const agent = agents.find(item => item.id === delivery.agentId); const model = models.find(item => item.id === agent?.modelId);
          const task = tasks.find(item => item.id === delivery.taskId);
          return <div className="inbox-delivery" key={delivery.id}>
            <p>{label(delivery.agentId)} · {delivery.status}{delivery.readBy === 'owner' ? ' by owner' : delivery.readBy === 'activation' ? ' for activation' : ''}</p>
            {task ? <><StatusBadge state={task.state} /><p className="muted">Task {task.id.slice(0, 8)} · {task.resultMessageIds.length} linked result(s)</p>
              {['queued','running','waiting_approval'].includes(task.state) && <button type="button" disabled={busy} onClick={() => { void perform(() => api(`${endpoint}/tasks/${task.id}/control`, { action: 'pause', expectedControlRevision: task.controlRevision }), 'Task pause requested.'); }}>Pause task</button>}
              {['paused','interrupted','waiting_approval'].includes(task.state) && <button type="button" disabled={busy} onClick={() => { void perform(() => api(`${endpoint}/tasks/${task.id}/control`, { action: 'resume', expectedControlRevision: task.controlRevision }), 'Task resume requested after your explicit action.'); }}>Resume task</button>}
              {!['completed','failed','cancelled','blocked'].includes(task.state) && <button type="button" disabled={busy} onClick={() => { void perform(() => api(`${endpoint}/tasks/${task.id}/control`, { action: 'cancel', expectedControlRevision: task.controlRevision }), 'Task cancelled.'); }}>Cancel task</button>}
            </> : communication.kind === 'work_request' && agent && <><button type="button" disabled={busy || !agent.enabled || model?.provider !== 'mock'} onClick={() => { void perform(() => api(`${endpoint}/deliveries/${delivery.id}/activate`, { expectedAgentVersion: agent.version }), 'Task activated using the existing scheduler and limits.'); }}>Activate {agent.label}</button>{model?.provider !== 'mock' && <p className="muted">Live-provider inbox activation is not enabled.</p>}</>}
            {delivery.status !== 'read' && <button type="button" disabled={busy} onClick={() => { void perform(() => api(`${endpoint}/deliveries/${delivery.id}/read`, {}), 'Marked read by owner.'); }}>Mark read by owner</button>}
          </div>;
        })}
      </article>
    </li>)}</ol>
    <div className="inbox-pages"><button type="button" disabled={!after || loading || busy} onClick={() => { setAfter(0); setPage(empty); }}>First page</button><button type="button" disabled={!page.hasMore || loading || busy} onClick={() => { setAfter(page.nextCursor); setPage(empty); }}>Next 25 messages</button></div>
  </details>;
}
