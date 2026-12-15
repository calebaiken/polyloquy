import type { Message, Run } from '../shared/types.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, StatusBadge } from './Icons.js';

function MessageBody({ content, status }: { content: string; status: Message['status'] }) {
  const [expanded, setExpanded] = useState(false);
  const long = content.length > 1600;
  return <><div className="message-content">{content ? long && !expanded ? `${content.slice(0, 1200)}…` : content : status === 'streaming' ? 'Waiting for content…' : '(No text response)'}</div>{long && <button className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse response' : `Read full response (${content.length.toLocaleString()} characters)`}</button>}</>;
}

interface Props { messages: Message[]; runs: Run[]; threadTitle?: string; browse: () => void }
export function Conversation({ messages, runs, threadTitle, browse }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => { following.current = true; }, [threadTitle]);
  useEffect(() => { if (following.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight; }, [messages]);
  const labels = useMemo(() => {
    const byRun = new Map(runs.map(run => [run.id, run]));
    const authors = new Map<string, string>();
    for (const message of messages) {
      const run = message.runId ? byRun.get(message.runId) : undefined;
      const label = message.origin === 'user' ? 'You' : message.origin === 'system' ? 'System' :
        run?.participants.find(p => p.id === message.participantId)?.label ?? message.participantId ?? 'Agent';
      authors.set(message.id, label);
    }
    return authors;
  }, [messages, runs]);

  return <section aria-labelledby="conversation-heading" className="panel conversation-panel">
    <div className="section-heading"><div><p className="eyebrow">Discussion / {messages.length} messages</p><h2 id="conversation-heading">{threadTitle ?? 'A place for the next question'}</h2></div><a className="quiet-link" href="#composer-heading" aria-label="Go to message composer"><Icon name="plus" />Compose</a></div>
    <p className="muted conversation-guidance">Multiple perspectives, with clear origins and a traceable thread.</p>
    {!messages.length && <div className="empty-state"><span className="empty-mark"><Icon name="message" size={28} /></span><h3>{threadTitle ? 'Begin a conversation' : 'Make room for an idea'}</h3><p>{threadTitle ? 'Choose your models below. Ask one question, compare their responses, and follow the evidence together.' : 'Create a room and a thread to keep your work and its context together.'}</p>{threadTitle ? <a className="quiet-link" href="#composer-heading">Choose models & compose <span aria-hidden="true">↗</span></a> : <button className="text-button" onClick={browse}>Start with a room <span aria-hidden="true">↗</span></button>}</div>}
    <div ref={viewport} className="conversation-viewport" tabIndex={messages.length ? 0 : undefined} role="region" aria-label="Conversation history" onScroll={() => { const el = viewport.current; if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
    <div className="message-grid" aria-label="Conversation messages">{messages.map(message => {
      const author = labels.get(message.id)!;
      return <article key={message.id} id={`message-${message.id}`} tabIndex={-1} className={`message ${message.origin}`} aria-label={`${author} ${message.kind}`}>
        <header><div className="message-author"><span className="author-mark" aria-hidden="true">{message.origin === 'user' ? 'Y' : author.replace('Mock ', '').slice(0, 1)}</span><strong>{author}</strong></div><StatusBadge state={message.status} /></header>
        <p className="metadata">{message.origin} · {message.kind.replaceAll('_', ' ')}{message.modelId ? ` · ${message.modelId}` : ''}<br /><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time></p>
        {message.replyTo && <p className="reply">Reply to <a href={`#message-${message.replyTo}`}>{labels.get(message.replyTo) ?? message.replyTo}</a></p>}
        <MessageBody content={message.content} status={message.status} />
        {message.origin === 'user' && !!message.images?.length && <div className="image-attachments" aria-label="Attached images">{message.images.map((image, index) => <img key={index} className="image-thumbnail" src={`data:${image.mimeType};base64,${image.data}`} alt={`Image ${index + 1} attached to your message from ${new Date(message.createdAt).toLocaleString()}`} loading="lazy" />)}</div>}
        {!!message.references.length && <details><summary>{message.references.length} referenced message{message.references.length === 1 ? '' : 's'}</summary><ul>{message.references.map(id => <li key={id}><a href={`#message-${id}`}>{labels.get(id) ?? id}</a></li>)}</ul></details>}
        <details><summary>Provenance</summary><dl className="compact-data"><dt>Message</dt><dd>{message.id}</dd>{message.agentId && <><dt>Agent</dt><dd>{message.agentId}</dd><dt>Profile version</dt><dd>{message.agentVersion ?? 'unavailable'}</dd></>}{message.runId && <><dt>Run</dt><dd>{message.runId}</dd></>}{message.jobId && <><dt>Job</dt><dd>{message.jobId}</dd></>}</dl></details>
      </article>;
    })}</div></div>
  </section>;
}
