import { useCallback, useEffect, useRef, useState } from 'react';
import { SYNC_PROTOCOL_VERSION } from '../shared/types.js';
import { api, ApiError, emptyState, parseEvent, statePath } from './api.js';
import type { ForumState } from './api.js';

const eventTypes = ['run.updated', 'job.updated', 'message.updated', 'approval.updated', 'artifact.created', 'usage.recorded', 'room.created', 'thread.created', 'agent.created', 'agent.updated', 'objective.created', 'objective.updated', 'project.created', 'project.updated', 'project.synced', 'monitor.created', 'monitor.updated', 'monitor.proposed', 'monitor.proposal_updated'];
const firstRecoveryDelayMs = 100;
const maxRecoveryDelayMs = 5_000;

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
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let recoveryDelay = firstRecoveryDelayMs;
    let recovering = false;
    let controller: AbortController | undefined;
    let version = 0;
    let inFlight = false;
    let refreshAgain = false;
    setLoading(true);
    setStream(roomId ? 'connecting' : 'idle');
    setState(previous => ({ ...emptyState, rooms: previous.rooms, models: previous.models, agents: previous.agents.filter(agent => agent.roomId === roomId) }));

    const scheduleRecovery = (): void => {
      if (!alive || source || recoveryTimer !== undefined) return;
      recoveryTimer = setTimeout(() => {
        recoveryTimer = undefined;
        void load();
      }, recoveryDelay);
      recoveryDelay = Math.min(recoveryDelay * 2, maxRecoveryDelayMs);
    };

    const load = async (): Promise<void> => {
      if (!alive || recoveryTimer !== undefined) return;
      if (inFlight) { refreshAgain = true; return; }
      inFlight = true;
      const ownVersion = ++version;
      controller = new AbortController();
      try {
        const payload = await api<unknown>(statePath(roomId, threadId), undefined, 'GET', controller.signal);
        if (!alive || ownVersion !== version) return;
        if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
          throw new Error('Invalid server snapshot');
        }
        if ('protocolVersion' in payload && payload.protocolVersion !== SYNC_PROTOCOL_VERSION) {
          throw new ApiError('Unsupported synchronization protocol version', 406);
        }
        const next = payload as ForumState;
        setState({ ...emptyState, ...next });
        setError('');
        if (roomId && !source) {
          const query = new URLSearchParams({
            roomId, after: String(next.eventCursor ?? 0), protocolVersion: String(SYNC_PROTOCOL_VERSION),
          });
          const current = new EventSource(`/api/events?${query.toString()}`);
          source = current;
          const changed = (event: MessageEvent<string>) => {
            if (!alive || source !== current || timer !== undefined) return;
            const parsed = parseEvent(event.data);
            if (parsed?.roomId && parsed.roomId !== roomId) return;
            timer = setTimeout(() => { timer = undefined; void load(); }, 40);
          };
          current.onmessage = changed;
          for (const type of eventTypes) current.addEventListener(type, changed as EventListener);
          current.onopen = () => {
            if (!alive || source !== current) return;
            recovering = false;
            recoveryDelay = firstRecoveryDelayMs;
            setStream('connected');
            void load();
          };
          current.onerror = () => {
            if (!alive || source !== current) return;
            setStream('reconnecting');
            if (current.readyState !== EventSource.CLOSED) return;
            source = undefined;
            current.close();
            if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
            // A read begun before the terminal error may still carry the old cursor.
            version++;
            controller?.abort();
            refreshAgain = false;
            recovering = true;
            scheduleRecovery();
          };
        }
      } catch (cause) {
        if (alive && ownVersion === version && !(cause instanceof DOMException && cause.name === 'AbortError')) {
          if (cause instanceof ApiError && cause.status === 406) {
            const obsolete = source;
            source = undefined;
            obsolete?.close();
            if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
            refreshAgain = false;
            recovering = false;
            recoveryDelay = firstRecoveryDelayMs;
            setStream('idle');
            setError('Unsupported synchronization protocol version');
            return;
          }
          setError(cause instanceof Error ? cause.message : 'Unable to load local forum');
          if (recovering) scheduleRecovery();
        }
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
      if (timer !== undefined) clearTimeout(timer);
      if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
    };
  }, [roomId, threadId]);

  const refresh = useCallback(async () => { await refreshRef.current(); }, []);
  return { state, loading, error, stream, refresh };
}
