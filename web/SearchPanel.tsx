import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Agent, SearchHit, SearchPage, SearchScope } from '../shared/types.js';
import { StatusBadge } from './Icons.js';

interface Props {
  roomId: string;
  threadId: string;
  agents: Agent[];
  search: (params: URLSearchParams, signal: AbortSignal) => Promise<SearchPage>;
  openThread: (threadId: string, messageId?: string) => void;
  openObjective?: (objectiveId: string) => void;
}

export function SearchPanel({ roomId, threadId, agents, search, openThread, openObjective }: Props) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const [agentId, setAgentId] = useState('');
  const [currentThreadOnly, setCurrentThreadOnly] = useState(false);
  const [result, setResult] = useState<SearchPage>();
  const [activeParams, setActiveParams] = useState<URLSearchParams>();
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const requestRef = useRef<AbortController | undefined>(undefined);
  const sequenceRef = useRef(0);

  useEffect(() => () => {
    sequenceRef.current++;
    requestRef.current?.abort();
  }, [roomId]);

  const executeSearch = async (params: URLSearchParams, append: boolean) => {
    requestRef.current?.abort();
    const sequence = ++sequenceRef.current;
    const controller = new AbortController();
    requestRef.current = controller;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const page = await search(params, controller.signal);
      if (sequence !== sequenceRef.current || controller.signal.aborted) return;
      if (append) {
        setResult(current => {
          if (!current) return page;
          const seen = new Set(current.hits.map(hit => `${hit.kind}:${hit.id}`));
          const merged: SearchHit[] = [...current.hits];
          for (const hit of page.hits) {
            const key = `${hit.kind}:${hit.id}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(hit);
            }
          }
          return { ...page, hits: merged };
        });
      } else {
        setResult(page);
      }
      setActiveParams(new URLSearchParams(params));
    } catch (cause) {
      if (sequence === sequenceRef.current && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Unable to search room history.');
      }
    } finally {
      if (sequence === sequenceRef.current && !controller.signal.aborted) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    const params = new URLSearchParams({ q: trimmed, scope, limit: '20' });
    if (agentId) params.set('agentId', agentId);
    if (currentThreadOnly && threadId) params.set('threadId', threadId);
    await executeSearch(params, false);
  };

  const loadMore = async () => {
    if (!result?.hasMore || !result.nextCursor || !activeParams || loading || loadingMore) return;
    const params = new URLSearchParams(activeParams);
    params.set('cursor', result.nextCursor);
    await executeSearch(params, true);
  };

  const clear = () => {
    sequenceRef.current++;
    requestRef.current?.abort();
    setQuery('');
    setResult(undefined);
    setActiveParams(undefined);
    setLoading(false);
    setLoadingMore(false);
    setError('');
  };

  return (
    <details className="panel search-panel" id="history-search" open={opened} onToggle={event => setOpened(event.currentTarget.open)}>
      <summary>Search room history</summary>
      <p className="muted">Scoped to the current room. Search matches existing messages, discussions, artifacts, inbox notes, and objectives without starting any model.</p>
      <form onSubmit={event => { void submit(event); }} className="search-form">
        <fieldset disabled={false}>
          <legend>History query</legend>
          <label htmlFor="history-search-query">
            Search query
            <input
              id="history-search-query"
              value={query}
              maxLength={200}
              placeholder="Keywords across room history"
              onChange={event => setQuery(event.target.value)}
              required
            />
          </label>
          <div className="field-grid">
            <label htmlFor="history-search-scope">
              Search scope
              <select id="history-search-scope" value={scope} onChange={event => setScope(event.target.value as SearchScope)}>
                <option value="all">All room records</option>
                <option value="messages">Discussion messages</option>
                <option value="threads">Discussions</option>
                <option value="artifacts">Saved artifacts</option>
                <option value="communications">Inbox communications</option>
                <option value="objectives">Room objectives</option>
                <option value="project_evidence">Project evidence</option>
                <option value="monitor_proposals">Monitor proposals</option>
              </select>
            </label>
            <label htmlFor="history-search-agent">
              Filter by agent
              <select id="history-search-agent" value={agentId} onChange={event => setAgentId(event.target.value)}>
                <option value="">All agents</option>
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>{agent.label}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            <input
              type="checkbox"
              checked={currentThreadOnly && !!threadId}
              disabled={!threadId}
              onChange={event => setCurrentThreadOnly(event.target.checked)}
            />
            Current discussion only
          </label>
          <div className="button-row">
            <button type="submit" className="primary-button" disabled={!query.trim() || loadingMore}>
              {loading ? 'Searching…' : 'Search history'}
            </button>
            {(result || query || error) && (
              <button type="button" onClick={clear}>Clear search</button>
            )}
          </div>
        </fieldset>
      </form>
      {loading && <p role="status" className="loading-state">Searching room history…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {result && !loading && (
        <section className="search-results-section" aria-label="History search results">
          <p className="muted">
            {result.hits.length} result{result.hits.length === 1 ? '' : 's'} for “{result.query}”
            {result.hasMore ? ' · more available' : ''}
          </p>
          {!result.hits.length && <p className="muted">No matching records in this room.</p>}
          {!!result.hits.length && (
            <ol className="search-results" aria-label="Search results">
              {result.hits.map(hit => (
                <li key={`${hit.kind}:${hit.id}`} className="search-hit">
                  <div className="search-hit-header">
                    <span className="count-label">{hit.kind}</span>
                    <strong>{hit.title}</strong>
                    {hit.status && <StatusBadge state={hit.status} />}
                  </div>
                  <p>{hit.snippet}</p>
                  <p className="metadata">{new Date(hit.createdAt).toLocaleString()} · {hit.id}</p>
                  <div className="button-row">
                    {hit.kind === 'objective' && openObjective ? (
                      <button type="button" onClick={() => openObjective(hit.id)}>Inspect objective</button>
                    ) : hit.threadId ? (
                      <button
                        type="button"
                        onClick={() => openThread(hit.threadId!, hit.kind === 'message' ? hit.id : undefined)}
                      >
                        {hit.kind === 'message' ? 'Open message' : 'Open discussion'}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {result.hasMore && result.nextCursor && (
            <button type="button" disabled={loading || loadingMore} onClick={() => { void loadMore(); }}>
              {loadingMore ? 'Loading more…' : 'Load more results'}
            </button>
          )}
        </section>
      )}
    </details>
  );
}
