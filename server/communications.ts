import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentCommunication, AgentDelivery, AgentTask, AuditEvent, Message, Run, Thread } from '../shared/types.js';
import { DomainError, Store } from './storage.js';
import { Engine, limitsSchema } from './orchestration.js';

const address = z.object({ kind: z.literal('agent'), agentId: z.string().uuid() }).strict();
const sendSchema = z.object({
  requestKey: z.string().min(8).max(100), threadId: z.string().uuid(),
  kind: z.enum(['note', 'work_request']), mentions: z.array(address).min(1).max(8),
  body: z.string().trim().min(1).max(24000).optional(), sourceMessageId: z.string().uuid().optional(),
  replyToCommunicationId: z.string().uuid().optional(),
}).strict().refine(value => (value.body !== undefined) !== (value.sourceMessageId !== undefined), 'Provide body or sourceMessageId, exclusively');
const activateSchema = z.object({ expectedAgentVersion: z.number().int().min(1), limits: limitsSchema.optional() }).strict();
const now = () => new Date().toISOString();
const upToDate = (task: AgentTask, state: string, revision: unknown) =>
  task.state === state && task.controlRevision === (revision ?? undefined) &&
  (state !== 'completed' || !!task.responseCommunicationId);

function readableTask(task: AgentTask) {
  return task.controlRevision === undefined ? { ...task, controlRevision: task.runId } : task;
}

/** Durable delivery is passive. Only an explicit local-owner API command activates work. */
export class Communications {
  private taskForRun(runId: string) {
    const row = this.store.db.prepare('SELECT data FROM agent_tasks WHERE run_id=?').get(runId);
    return row ? JSON.parse(String(row.data)) as AgentTask : undefined;
  }
  private readonly changed = (event: AuditEvent) => {
    if (event.type !== 'run.updated' || !event.runId) return;
    const task = this.taskForRun(event.runId);
    if (task) this.reconcile(task);
  };
  constructor(readonly store: Store, readonly engine: Engine, options: { deferRecovery?: boolean } = {}) {
    store.events.on('event', this.changed);
    if (!options.deferRecovery) this.recover();
  }
  recover() {
    // Notifications are best effort. Repair projections from authoritative runs after a crash,
    // reading bounded batches so a missed callback cannot strand a completed task forever.
    let cursor = 0;
    for (;;) {
      const rows = this.store.db.prepare('SELECT rowid AS cursor,data FROM agent_tasks WHERE rowid>? ORDER BY rowid LIMIT 100').all(cursor);
      for (const row of rows) { cursor = Number(row.cursor); this.reconcile(JSON.parse(String(row.data)) as AgentTask); }
      if (rows.length < 100) break;
    }
  }
  close() { this.store.events.off('event', this.changed); }
  private communication(roomId: string, id: string) {
    const item = this.store.get<AgentCommunication>('communications', id);
    if (!item || item.roomId !== roomId) throw new DomainError(404, 'Communication not in selected room');
    return item;
  }
  private delivery(roomId: string, id: string) {
    const item = this.store.get<AgentDelivery>('deliveries', id);
    if (!item || item.roomId !== roomId) throw new DomainError(404, 'Delivery not in selected room');
    return item;
  }
  private publish(item: AgentCommunication) {
    this.store.put('communications', item);
    this.store.event('communication.created', item, { roomId: item.roomId });
    for (const agentId of [...item.recipientAgentIds, ...(item.recipientHuman ? [undefined] : [])]) {
      const delivery: AgentDelivery = { id: randomUUID(), roomId: item.roomId, threadId: item.threadId, communicationId: item.id, ...(agentId ? { agentId } : {}), status: 'delivered', createdAt: item.createdAt };
      this.store.put('deliveries', delivery);
      this.store.event('delivery.updated', delivery, { roomId: item.roomId });
    }
    return item;
  }
  send(roomId: string, raw: unknown) {
    const input = sendSchema.parse(raw);
    const thread = this.store.require<Thread>('threads', input.threadId);
    if (thread.roomId !== roomId) throw new DomainError(404, 'Thread not in selected room');
    const recipientAgentIds = input.mentions.map(mention => mention.agentId);
    if (new Set(recipientAgentIds).size !== recipientAgentIds.length) throw new DomainError(400, 'Agent mentions must be unique');
    for (const id of recipientAgentIds) this.engine.agents.get(roomId, id);
    const key = `communication:${roomId}:${input.requestKey}`;
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior = this.store.get<{ id: string; fingerprint: string; communicationId: string }>('requests', key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new DomainError(409, 'requestKey was already used for different communication');
      return this.communication(roomId, prior.communicationId);
    }
    let parent = input.replyToCommunicationId ? this.communication(roomId, input.replyToCommunicationId) : undefined;
    let sender: AgentCommunication['sender'] = { kind: 'human' };
    let body = input.body!;
    if (input.sourceMessageId) {
      const source = this.store.require<Message>('messages', input.sourceMessageId);
      if (source.roomId !== roomId || source.threadId !== thread.id || source.origin !== 'agent' || source.status !== 'complete' || !source.agentId || !source.runId) throw new DomainError(400, 'Forward only a completed saved-agent response from this discussion');
      const run = this.store.require<Run>('runs', source.runId);
      if (run.state !== 'completed' || !run.participants.some(p => p.agentId === source.agentId && p.id === source.participantId)) throw new DomainError(400, 'Agent provenance is not a completed execution');
      this.engine.agents.get(roomId, source.agentId);
      sender = { kind: 'agent', agentId: source.agentId, messageId: source.id };
      body = source.content.slice(0, 24000);
      const task = this.taskForRun(run.id);
      if (task) {
        const causal = this.communication(roomId, task.communicationId);
        if (parent && parent.rootId !== causal.rootId) throw new DomainError(400, 'Cannot reset the task communication lineage');
        parent = causal;
      }
    }
    if (parent && parent.threadId !== thread.id) throw new DomainError(400, 'Reply must stay in its discussion');
    if (parent && parent.depth >= 3) throw new DomainError(400, 'Communication depth limit reached');
    const id = randomUUID();
    const item: AgentCommunication = { id, roomId, threadId: thread.id, kind: input.kind, body, sender, recipientAgentIds, recipientHuman: false, rootId: parent?.rootId ?? id, depth: parent ? parent.depth + 1 : 0, ...(parent ? { parentId: parent.id } : {}), ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}), createdAt: now() };
    return this.store.tx(() => {
      this.publish(item);
      this.store.put('requests', { id: key, roomId, fingerprint, communicationId: id });
      return item;
    });
  }
  list(roomId: string, agentId: string | undefined, direction: 'inbox' | 'outbox', after: number, limit: number, order?: 'newest') {
    this.store.require('rooms', roomId);
    if (agentId) this.engine.agents.get(roomId, agentId);
    // Select the addressed IDs once via deliveries_agent, including NULL for the human inbox.
    const predicate = direction === 'inbox'
      ? `c.id IN (SELECT json_extract(data,'$.communicationId') FROM deliveries
                   WHERE room_id=? AND json_extract(data,'$.agentId') IS ?)`
      : agentId ? "json_extract(c.data,'$.sender.agentId')=?" : "json_extract(c.data,'$.sender.kind')='human'";
    // An exclusive cursor follows the requested order. Zero starts at the live
    // edge, so later arrivals never shift a page already anchored in history.
    const newest = order === 'newest';
    const boundary = newest && after === 0 ? '' : newest ? 'AND c.rowid<?' : 'AND c.rowid>?';
    const params: Array<string | number | null> = [roomId];
    if (boundary) params.push(after);
    if (direction === 'inbox') params.push(roomId, agentId ?? null);
    else if (agentId) params.push(agentId);
    params.push(limit + 1);
    const rows = this.store.db.prepare(`SELECT c.rowid AS cursor,c.data FROM communications c
      WHERE c.room_id=? ${boundary} AND ${predicate} ORDER BY c.rowid ${newest ? 'DESC' : 'ASC'} LIMIT ?`).all(...params);
    const items = rows.slice(0, limit).map(row => ({
      cursor: Number(row.cursor), communication: JSON.parse(String(row.data)) as AgentCommunication,
      deliveries: [] as AgentDelivery[], tasks: [] as AgentTask[],
    }));
    // Page before expanding recipients. Each item retains all deliveries in insertion order.
    if (items.length) {
      const byId = new Map(items.map(item => [item.communication.id, item]));
      const deliveries = this.store.db.prepare(`
        SELECT d.data, t.data AS task, json_extract(r.data,'$.state') AS run_state,
          json_extract(r.data,'$.controlRevision') AS run_revision
        FROM deliveries d
        LEFT JOIN agent_tasks t ON t.id=json_extract(d.data,'$.taskId') AND t.room_id=d.room_id
        LEFT JOIN runs r ON r.id=t.run_id AND r.room_id=t.room_id
        WHERE d.room_id=? AND json_extract(d.data,'$.communicationId') IN (SELECT value FROM json_each(?))
        ORDER BY d.rowid`).all(roomId, JSON.stringify([...byId.keys()]));
      for (const row of deliveries) {
        const delivery = JSON.parse(String(row.data)) as AgentDelivery;
        const item = byId.get(delivery.communicationId)!;
        item.deliveries.push(delivery);
        if (!delivery.taskId) continue;
        const task = row.task ? JSON.parse(String(row.task)) as AgentTask : undefined;
        if (!task || task.roomId !== roomId || task.deliveryId !== delivery.id || typeof row.run_state !== 'string') {
          throw new DomainError(404, 'Task not in selected room');
        }
        // Re-read stale projections before repair. A previous repair can synchronously publish events.
        item.tasks.push(upToDate(task, row.run_state, row.run_revision)
          ? readableTask(task) : this.task(roomId, delivery.taskId));
      }
    }
    return { items, nextCursor: items.at(-1)?.cursor ?? after, hasMore: rows.length > limit, limit, ...(newest && { order }) };
  }
  read(roomId: string, id: string) {
    const delivery = this.delivery(roomId, id);
    if (delivery.status === 'read') return delivery;
    delivery.status = 'read'; delivery.readAt = now(); delivery.readBy = 'owner';
    return this.store.tx(() => { this.store.put('deliveries', delivery); this.store.event('delivery.updated', delivery, { roomId }); return delivery; });
  }
  activate(roomId: string, id: string, raw: unknown) {
    const input = activateSchema.parse(raw);
    const activationFingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const task = this.store.tx(() => {
      const delivery = this.delivery(roomId, id);
      if (!delivery.agentId) throw new DomainError(400, 'Only an addressed agent can activate');
      const communication = this.communication(roomId, delivery.communicationId);
      if (delivery.taskId) {
        const prior = this.task(roomId, delivery.taskId);
        if (prior.activationFingerprint !== activationFingerprint) throw new DomainError(409, 'Delivery was already activated with different input');
        return prior;
      }
      if (communication.kind !== 'work_request') throw new DomainError(400, 'Notes and results cannot activate inference');
      const agent = this.engine.agents.get(roomId, delivery.agentId);
      if (agent.version !== input.expectedAgentVersion) throw new DomainError(409, 'Agent profile changed. Review the latest profile before activation.');
      const model = this.engine.registry.get(agent.modelId);
      if (model.provider !== 'mock') throw new DomainError(400, 'Inbox activation is mock-only until protocol verification and a separate live-provider increment');
      const count = this.store.db.prepare("SELECT COUNT(*) AS count FROM agent_tasks t JOIN communications c ON json_extract(t.data,'$.communicationId')=c.id WHERE c.room_id=? AND json_extract(c.data,'$.rootId')=?").get(roomId, communication.rootId);
      if (Number(count?.count) >= 8) throw new DomainError(409, 'Communication lineage activation limit reached');
      const limits = limitsSchema.parse({ ...input.limits, maxConcurrent: 1, maxInvocations: 1, rounds: 1, maxDepth: 0, maxRetries: 0 });
      const taskId = randomUUID();
      const run = this.engine.create(communication.threadId, { prompt: communication.body, mode: 'manual', participants: [{ agentId: agent.id }], requestKey: `inbox-task:${taskId}`, limits }, false);
      const timestamp = now();
      const created: AgentTask = { id: taskId, roomId, threadId: communication.threadId, communicationId: communication.id,
        deliveryId: id, agentId: agent.id, runId: run.id, state: run.state, controlRevision: run.controlRevision,
        activationFingerprint, resultMessageIds: [], createdAt: timestamp, updatedAt: timestamp };
      delivery.taskId = taskId; delivery.status = 'read'; delivery.readAt ??= timestamp; delivery.readBy = 'activation';
      this.store.put('deliveries', delivery); this.store.put('agent_tasks', created);
      this.store.event('delivery.updated', delivery, { roomId, runId: run.id });
      this.store.event('task.updated', created, { roomId, runId: run.id });
      return created;
    });
    this.engine.tick();
    return this.task(roomId, task.id);
  }
  task(roomId: string, id: string) {
    const task = this.store.get<AgentTask>('agent_tasks', id);
    if (!task || task.roomId !== roomId) throw new DomainError(404, 'Task not in selected room');
    return readableTask(this.reconcile(task));
  }
  control(roomId: string, id: string, action: 'pause' | 'resume' | 'cancel', expectedControlRevision?: string) {
    const task = this.task(roomId, id);
    this.engine.control(task.runId, action, expectedControlRevision);
    // Control can synchronously publish the completed result. Repair only the
    // latest durable projection, never the copy from before the transition.
    return this.task(roomId, id);
  }
  private reconcile(task: AgentTask) {
    const run = this.store.require<Run>('runs', task.runId);
    if (upToDate(task, run.state, run.controlRevision)) return task;
    const messages = this.store.list<Message>('messages', { runId: run.id }).filter(message => message.agentId === task.agentId);
    return this.store.tx(() => {
      task.controlRevision = run.controlRevision;
      task.state = run.state; task.updatedAt = now(); task.resultMessageIds = messages.map(message => message.id);
      if (run.state === 'completed' && !task.responseCommunicationId) {
        const original = this.communication(task.roomId, task.communicationId);
        const result = messages.find(message => message.status === 'complete');
        if (result) {
          const id = randomUUID();
          this.publish({ id, roomId: task.roomId, threadId: task.threadId, kind: 'result', body: result.content.slice(0, 24000), sender: { kind: 'agent', agentId: task.agentId, messageId: result.id }, recipientAgentIds: original.sender.kind === 'agent' ? [original.sender.agentId] : [], recipientHuman: original.sender.kind === 'human', rootId: original.rootId, depth: original.depth, parentId: original.id, taskId: task.id, sourceMessageId: result.id, createdAt: now() });
          task.responseCommunicationId = id;
        }
      }
      this.store.put('agent_tasks', task);
      this.store.event('task.updated', task, { roomId: task.roomId, runId: task.runId });
      return task;
    });
  }
}
