import { useCallback, useEffect, useRef, useState } from 'react';
import { api, emptyState, parseEvent, statePath } from './api.js';
import type { ForumState } from './api.js';

const eventTypes = ['run.updated', 'job.updated', 'message.updated', 'approval.updated', 'artifact.created', 'usage.recorded', 'room.created', 'thread.created', 'agent.created', 'agent.updated'];

export function useForum(roomId: string, threadId: string) {
  const [state, setState] = useState<ForumState>(emptyState);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stream, setStream] = useState<'connecting' | 'connected' | 'reconnecting' | 'idle'>('idle');
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let alive = true;
    let source: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let version = 0;
    let inFlight = false;
    let refreshAgain = false;
    setLoading(true);
    setStream(roomId ? 'connecting' : 'idle');
    setState(previous => ({ ...emptyState, rooms: previous.rooms, models: previous.models, agents: previous.agents.filter(agent => agent.roomId === roomId) }));

    const load = async (): Promise<void> => {
      if (!alive) return;
      if (inFlight) { refreshAgain = true; return; }
      inFlight = true;
      const ownVersion = ++version;
      controller = new AbortController();
      try {
        const next = await api<ForumState>(statePath(roomId, threadId), undefined, 'GET', controller.signal);
        if (!alive || ownVersion !== version) return;
        setState({ ...emptyState, ...next });
        setError('');
        if (roomId && !source) {
          const query = new URLSearchParams({ roomId, after: String(next.eventCursor ?? 0) });
          source = new EventSource(`/api/events?${query.toString()}`);
          const changed = (event: MessageEvent<string>) => {
            const parsed = parseEvent(event.data);
            if (parsed?.roomId && parsed.roomId !== roomId) return;
            if (!alive || timer) return;
            timer = setTimeout(() => { timer = undefined; void load(); }, 40);
          };
          source.onmessage = changed;
          for (const type of eventTypes) source.addEventListener(type, changed as EventListener);
          source.onopen = () => { if (alive) { setStream('connected'); void load(); } };
          source.onerror = () => { if (alive) setStream('reconnecting'); };
        }
      } catch (cause) {
        if (alive && !(cause instanceof DOMException && cause.name === 'AbortError')) setError(cause instanceof Error ? cause.message : 'Unable to load local forum');
      } finally {
        inFlight = false;
        if (alive) setLoading(false);
        if (alive && refreshAgain) { refreshAgain = false; void load(); }
      }
    };
    refreshRef.current = load;
    void load();
    return () => {
      alive = false;
      version++;
      controller?.abort();
      source?.close();
      if (timer) clearTimeout(timer);
    };
  }, [roomId, threadId]);

  const refresh = useCallback(async () => { await refreshRef.current(); }, []);
  return { state, loading, error, stream, refresh };
}
