import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  Agent,
  AgentCommunication,
  AgentTask,
  Artifact,
  EvidenceLinkKind,
  Message,
  MonitorProposal,
  Objective,
  ObjectiveDetail,
  ObjectiveEvidenceLink,
  ObjectiveEvidenceSummary,
  ObjectivePage,
  ProjectEvidence,
  Room,
  Run,
  Thread,
} from '../shared/types.js';
import { DomainError, Store, type Table } from './storage.js';

const objectiveStatusSchema = z.enum(['open', 'in_progress', 'blocked', 'completed', 'cancelled']);
const evidenceKindSchema = z.enum(['message', 'run', 'artifact', 'task', 'communication', 'project_evidence', 'monitor_proposal']);

const linkInputSchema = z.object({
  kind: evidenceKindSchema,
  id: z.string().min(1).max(100),
  label: z.string().trim().min(1).max(120).optional(),
}).strict();

const linkRefSchema = z.object({
  kind: evidenceKindSchema,
  id: z.string().min(1).max(100),
}).strict();

const createObjectiveSchema = z.object({
  requestKey: z.string().min(8).max(100),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(8000).default(''),
  status: objectiveStatusSchema.default('open'),
  blocker: z.string().trim().max(500).optional(),
  threadId: z.string().uuid().optional(),
  ownerAgentId: z.string().uuid().optional(),
  links: z.array(linkInputSchema).max(50).default([]),
}).strict();

const updateObjectiveSchema = z.object({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(8000).optional(),
  status: objectiveStatusSchema.optional(),
  blocker: z.string().trim().max(500).nullable().optional(),
  threadId: z.string().uuid().nullable().optional(),
  ownerAgentId: z.string().uuid().nullable().optional(),
  addLinks: z.array(linkInputSchema).max(20).optional(),
  removeLinks: z.array(linkRefSchema).max(20).optional(),
}).strict();

const listQuerySchema = z.object({
  status: objectiveStatusSchema.optional(),
  threadId: z.string().uuid().optional(),
  ownerAgentId: z.string().uuid().optional(),
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

const LINK_TABLES: Record<EvidenceLinkKind, Table> = {
  message: 'messages',
  run: 'runs',
  artifact: 'artifacts',
  task: 'agent_tasks',
  communication: 'communications',
  project_evidence: 'project_evidence',
  monitor_proposal: 'monitor_proposals',
};

const MAX_OBJECTIVE_LINKS = 50;

function linkKey(link: { kind: EvidenceLinkKind; id: string }): string {
  return `${link.kind}:${link.id}`;
}

/** Room-scoped durable objectives and evidence links. Passive data only; never starts runs. */
export class ObjectiveDirectory {
  constructor(readonly store: Store) {}

  get(roomId: string, id: string): Objective {
    const item = this.store.get<Objective>('objectives', id);
    if (!item || item.roomId !== roomId) {
      throw new DomainError(404, 'Objective not in selected room');
    }
    return item;
  }

  private assertThreadInRoom(roomId: string, threadId: string): Thread {
    const thread = this.store.get<Thread>('threads', threadId);
    if (!thread || thread.roomId !== roomId) {
      throw new DomainError(404, 'Thread not in selected room');
    }
    return thread;
  }

  private assertAgentInRoom(roomId: string, agentId: string): Agent {
    const agent = this.store.get<Agent>('agents', agentId);
    if (!agent || agent.roomId !== roomId) {
      throw new DomainError(404, 'Agent not in selected room');
    }
    return agent;
  }

  private assertLinkInRoom(roomId: string, link: { kind: EvidenceLinkKind; id: string }): void {
    const entity = this.store.get<{ id: string; roomId?: string }>(LINK_TABLES[link.kind], link.id);
    if (!entity || entity.roomId !== roomId) {
      throw new DomainError(404, `Linked ${link.kind} not in selected room`);
    }
  }

  create(roomId: string, raw: unknown): Objective {
    this.store.require<Room>('rooms', roomId);
    const input = createObjectiveSchema.parse(raw);
    const key = `objective:${roomId}:${input.requestKey}`;
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior = this.store.get<{ id: string; fingerprint: string; objectiveId: string }>('requests', key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new DomainError(409, 'requestKey was already used for a different objective');
      }
      return this.get(roomId, prior.objectiveId);
    }
    if (input.threadId) this.assertThreadInRoom(roomId, input.threadId);
    if (input.ownerAgentId) this.assertAgentInRoom(roomId, input.ownerAgentId);
    const timestamp = new Date().toISOString();
    const deduped = new Map<string, ObjectiveEvidenceLink>();
    for (const link of input.links) {
      this.assertLinkInRoom(roomId, link);
      const item: ObjectiveEvidenceLink = {
        kind: link.kind,
        id: link.id,
        ...(link.label ? { label: link.label } : {}),
        addedAt: timestamp,
      };
      deduped.set(linkKey(item), item);
    }
    if (deduped.size > MAX_OBJECTIVE_LINKS) {
      throw new DomainError(400, `Objective link limit reached (max ${MAX_OBJECTIVE_LINKS})`);
    }
    const blocker = input.blocker && input.blocker.length > 0 ? input.blocker : undefined;
    const objective: Objective = {
      id: randomUUID(),
      roomId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      title: input.title,
      description: input.description,
      status: input.status,
      ...(blocker ? { blocker } : {}),
      ...(input.ownerAgentId ? { ownerAgentId: input.ownerAgentId } : {}),
      version: 1,
      links: [...deduped.values()],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return this.store.tx(() => {
      this.store.put('objectives', objective);
      this.store.put('requests', { id: key, roomId, fingerprint, objectiveId: objective.id });
      this.store.event('objective.created', objective, { roomId });
      return objective;
    });
  }

  update(roomId: string, id: string, raw: unknown): Objective {
    const { expectedVersion, ...patch } = updateObjectiveSchema.parse(raw);
    const hasFieldChange =
      patch.title !== undefined ||
      patch.description !== undefined ||
      patch.status !== undefined ||
      patch.blocker !== undefined ||
      patch.threadId !== undefined ||
      patch.ownerAgentId !== undefined ||
      (patch.addLinks !== undefined && patch.addLinks.length > 0) ||
      (patch.removeLinks !== undefined && patch.removeLinks.length > 0);
    if (!hasFieldChange) {
      throw new DomainError(400, 'Provide at least one objective change');
    }
    return this.store.tx(() => {
      const current = this.get(roomId, id);
      if (current.version !== expectedVersion) {
        throw new DomainError(409, 'Objective changed. Refresh before saving again.');
      }
      if (patch.threadId) this.assertThreadInRoom(roomId, patch.threadId);
      if (patch.ownerAgentId) this.assertAgentInRoom(roomId, patch.ownerAgentId);

      const removeSet = new Set((patch.removeLinks ?? []).map(linkKey));
      const merged = new Map<string, ObjectiveEvidenceLink>();
      for (const existing of current.links) {
        const k = linkKey(existing);
        if (!removeSet.has(k)) merged.set(k, existing);
      }
      const timestamp = new Date().toISOString();
      for (const addition of patch.addLinks ?? []) {
        this.assertLinkInRoom(roomId, addition);
        const k = linkKey(addition);
        const prior = merged.get(k);
        merged.set(k, {
          kind: addition.kind,
          id: addition.id,
          ...(addition.label !== undefined
            ? { label: addition.label }
            : prior?.label !== undefined
              ? { label: prior.label }
              : {}),
          addedAt: prior?.addedAt ?? timestamp,
        });
      }
      if (merged.size > MAX_OBJECTIVE_LINKS) {
        throw new DomainError(400, `Objective link limit reached (max ${MAX_OBJECTIVE_LINKS})`);
      }

      const nextStatus = patch.status ?? current.status;
      const nextThreadId = patch.threadId === undefined ? current.threadId : patch.threadId ?? undefined;
      const nextOwnerAgentId = patch.ownerAgentId === undefined ? current.ownerAgentId : patch.ownerAgentId ?? undefined;
      let nextBlocker: string | undefined;
      if (patch.blocker === null) {
        nextBlocker = undefined;
      } else if (patch.blocker !== undefined) {
        nextBlocker = patch.blocker.length > 0 ? patch.blocker : undefined;
      } else if (nextStatus === 'completed' || nextStatus === 'cancelled') {
        nextBlocker = undefined;
      } else {
        nextBlocker = current.blocker;
      }

      const next: Objective = {
        id: current.id,
        roomId: current.roomId,
        ...(nextThreadId ? { threadId: nextThreadId } : {}),
        title: patch.title ?? current.title,
        description: patch.description ?? current.description,
        status: nextStatus,
        ...(nextBlocker ? { blocker: nextBlocker } : {}),
        ...(nextOwnerAgentId ? { ownerAgentId: nextOwnerAgentId } : {}),
        version: current.version + 1,
        links: [...merged.values()],
        createdAt: current.createdAt,
        updatedAt: timestamp,
      };
      this.store.put('objectives', next);
      this.store.event('objective.updated', next, { roomId });
      return next;
    });
  }

  list(roomId: string, rawQuery: unknown): ObjectivePage {
    this.store.require<Room>('rooms', roomId);
    const query = listQuerySchema.parse(rawQuery);
    if (query.threadId) this.assertThreadInRoom(roomId, query.threadId);
    if (query.ownerAgentId) this.assertAgentInRoom(roomId, query.ownerAgentId);

    const clauses = ['room_id = ?', 'rowid > ?'];
    const params: Array<string | number> = [roomId, query.after];
    if (query.threadId) {
      clauses.push('thread_id = ?');
      params.push(query.threadId);
    }
    if (query.status) {
      clauses.push("json_extract(data,'$.status') = ?");
      params.push(query.status);
    }
    if (query.ownerAgentId) {
      clauses.push("json_extract(data,'$.ownerAgentId') = ?");
      params.push(query.ownerAgentId);
    }
    params.push(query.limit + 1);

    const rows = this.store.db
      .prepare(`SELECT rowid AS cursor, data FROM objectives WHERE ${clauses.join(' AND ')} ORDER BY rowid LIMIT ?`)
      .all(...params);
    const slice = rows.slice(0, query.limit);
    const items = slice.map(row => JSON.parse(String(row.data)) as Objective);
    const nextCursor = slice.length > 0 ? Number(slice[slice.length - 1]!.cursor) : query.after;
    return {
      roomId,
      items,
      nextCursor,
      hasMore: rows.length > query.limit,
      limit: query.limit,
    };
  }

  detail(roomId: string, id: string): ObjectiveDetail {
    const objective = this.get(roomId, id);
    const evidence = objective.links.map(link => this.resolveLink(roomId, link));
    return { objective, evidence };
  }

  private resolveLink(roomId: string, link: ObjectiveEvidenceLink): ObjectiveEvidenceSummary {
    const base = {
      kind: link.kind,
      id: link.id,
      ...(link.label ? { label: link.label } : {}),
      addedAt: link.addedAt,
    };
    switch (link.kind) {
      case 'message': {
        const message = this.store.get<Message>('messages', link.id);
        if (!message || message.roomId !== roomId) return { ...base, missing: true };
        return {
          ...base,
          threadId: message.threadId,
          ...(message.runId ? { runId: message.runId } : {}),
          state: message.status,
          title: `${message.origin} · ${message.kind}`,
          snippet: message.content.replace(/\s+/g, ' ').trim().slice(0, 180),
          missing: false,
        };
      }
      case 'run': {
        const run = this.store.get<Run>('runs', link.id);
        if (!run || run.roomId !== roomId) return { ...base, missing: true };
        return {
          ...base,
          threadId: run.threadId,
          runId: run.id,
          state: run.state,
          title: `${run.mode} run`,
          snippet: `${run.invocations} invocation(s) · USD ${run.spentUsd}`,
          missing: false,
        };
      }
      case 'artifact': {
        const artifact = this.store.get<Artifact>('artifacts', link.id);
        if (!artifact || artifact.roomId !== roomId) return { ...base, missing: true };
        const run = this.store.get<Run>('runs', artifact.runId);
        return {
          ...base,
          ...(run && run.roomId === roomId ? { threadId: run.threadId } : {}),
          runId: artifact.runId,
          title: artifact.name,
          snippet: artifact.content.replace(/\s+/g, ' ').trim().slice(0, 180),
          missing: false,
        };
      }
      case 'task': {
        const task = this.store.get<AgentTask>('agent_tasks', link.id);
        if (!task || task.roomId !== roomId) return { ...base, missing: true };
        return {
          ...base,
          threadId: task.threadId,
          runId: task.runId,
          state: task.state,
          title: 'Agent task',
          snippet: `${task.resultMessageIds.length} linked result(s)`,
          missing: false,
        };
      }
      case 'communication': {
        const communication = this.store.get<AgentCommunication>('communications', link.id);
        if (!communication || communication.roomId !== roomId) return { ...base, missing: true };
        return {
          ...base,
          threadId: communication.threadId,
          title: communication.kind.replace('_', ' '),
          snippet: communication.body.replace(/\s+/g, ' ').trim().slice(0, 180),
          missing: false,
        };
      }
      case 'project_evidence': {
        const ev = this.store.get<ProjectEvidence>('project_evidence', link.id);
        if (!ev || ev.roomId !== roomId) return { ...base, missing: true };
        const rev = ev.revision ? ev.revision.slice(0, 8) : undefined;
        return {
          ...base,
          state: ev.state ?? ev.kind,
          title: `${ev.kind}${rev ? ` @ ${rev}` : ''} · ${ev.title} [untrusted]`,
          snippet: ev.summary.replace(/\s+/g, ' ').trim().slice(0, 180),
          missing: false,
        };
      }
      case 'monitor_proposal': {
        const proposal = this.store.get<MonitorProposal>('monitor_proposals', link.id);
        if (!proposal || proposal.roomId !== roomId) return { ...base, missing: true };
        const rev = proposal.revision ? proposal.revision.slice(0, 8) : undefined;
        return {
          ...base,
          threadId: proposal.threadId,
          state: proposal.state,
          title: `${proposal.reason}${rev ? ` @ ${rev}` : ''} · ${proposal.title}${proposal.title.includes('[untrusted]') ? '' : ' [untrusted]'}`,
          snippet: proposal.summary.replace(/\s+/g, ' ').trim().slice(0, 180),
          missing: false,
        };
      }
    }
  }
}
