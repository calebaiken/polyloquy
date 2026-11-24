import { SYNC_PROTOCOL_VERSION } from '../shared/types.js';
import type { Agent, Approval, Artifact, AuditEvent, Job, Message, ModelConfig, MonitorProposal, Objective, ProjectBinding, ProjectEvidence, ProjectMonitor, Room, Run, Thread, UsageRecord } from '../shared/types.js';

export type BrowserModel = ModelConfig & { credentialConfigured?: boolean };
export interface ForumState {
  protocolVersion?: typeof SYNC_PROTOCOL_VERSION;
  rooms: Room[]; threads: Thread[]; messages: Message[]; runs: Run[]; jobs: Job[];
  usage: UsageRecord[]; approvals: Approval[]; artifacts: Artifact[];
  models: BrowserModel[]; agents: Agent[]; objectives: Objective[];
  projectBindings: ProjectBinding[]; projectEvidence: ProjectEvidence[];
  projectMonitors: ProjectMonitor[]; monitorProposals: MonitorProposal[];
  eventCursor: number;
}
export const emptyState: ForumState = {
  rooms: [], threads: [], messages: [], runs: [], jobs: [], usage: [], approvals: [], artifacts: [], models: [], agents: [], objectives: [], projectBindings: [], projectEvidence: [], projectMonitors: [], monitorProposals: [], eventCursor: 0,
};

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown, method = 'POST', signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (body === undefined && path.startsWith('/state?') && response.status === 406) {
    throw new ApiError('Unsupported synchronization protocol version', response.status);
  }
  const result: unknown = await response.json();
  if (!response.ok) {
    const reason = result && typeof result === 'object' && 'error' in result ? String(result.error) : `Request failed (${response.status})`;
    throw new ApiError(reason, response.status);
  }
  return result as T;
}

export function statePath(roomId: string, threadId: string): string {
  const query = new URLSearchParams();
  if (roomId) query.set('roomId', roomId);
  if (threadId) query.set('threadId', threadId);
  query.set('protocolVersion', String(SYNC_PROTOCOL_VERSION));
  return `/state?${query.toString()}`;
}

export function parseEvent(raw: string): AuditEvent | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && 'id' in value && 'type' in value) return value as AuditEvent;
  } catch { /* A malformed event cannot mutate the local snapshot. */ }
  return undefined;
}
