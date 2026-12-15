import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Agent, Message, ModelConfig, Participant, Room, Run } from '../shared/types.js';
import { DomainError, Store } from './storage.js';
import { Registry } from './registry.js';

const fields = {
  modelId: z.string().min(1).max(80), label: z.string().trim().min(1).max(80),
  role: z.string().trim().min(1).max(160), responsibilities: z.string().max(2000),
  context: z.string().max(8000), reasoning: z.string().max(32).nullable(), enabled: z.boolean(),
};
const createSchema = z.object({ ...fields, role: fields.role.default('Collaborator'), responsibilities: fields.responsibilities.default(''), context: fields.context.default(''), reasoning: fields.reasoning.optional(), enabled: fields.enabled.default(true) }).strict();
const updateSchema = z.object({ ...z.object(fields).partial().shape, expectedVersion: z.number().int().min(1) }).strict();

/** Reusable identities; execution, scheduling and action authority remain in the existing engine/broker. */
export class AgentDirectory {
  constructor(readonly store: Store, readonly registry: Registry) {}
  get(roomId: string, id: string): Agent {
    const agent = this.store.get<Agent>('agents', id);
    if (!agent || agent.roomId !== roomId) throw new DomainError(404, 'Agent not in selected room');
    return agent;
  }
  private validate(agent: Pick<Agent, 'modelId' | 'reasoning' | 'enabled'>) {
    const model = this.store.get<ModelConfig>('models', agent.modelId);
    if (!model) throw new DomainError(400, 'Agent model configuration not found');
    if (agent.enabled && !model.enabled) throw new DomainError(400, 'Enable the model configuration before enabling this agent');
    if (agent.reasoning && !model.capabilities.reasoning.includes(agent.reasoning)) throw new DomainError(400, 'Reasoning control not declared by selected model');
  }
  create(roomId: string, raw: unknown): Agent {
    this.store.require<Room>('rooms', roomId);
    const input = createSchema.parse(raw); const timestamp = new Date().toISOString();
    const agent: Agent = { ...input, reasoning: input.reasoning || undefined, id: randomUUID(), roomId, version: 1, permissions: { tools: 'human_approval' }, createdAt: timestamp, updatedAt: timestamp };
    this.validate(agent);
    return this.store.tx(() => { this.store.put('agents', agent); this.store.event('agent.created', agent, { roomId }); return agent; });
  }
  update(roomId: string, id: string, raw: unknown): Agent {
    const { expectedVersion, ...patch } = updateSchema.parse(raw);
    if (!Object.keys(patch).length) throw new DomainError(400, 'Provide at least one profile change');
    return this.store.tx(() => {
      const current = this.get(roomId, id);
      if (current.version !== expectedVersion) throw new DomainError(409, 'Agent profile changed. Refresh before saving again.');
      const agent: Agent = { ...current, ...patch, reasoning: patch.reasoning === undefined ? current.reasoning : patch.reasoning || undefined, version: current.version + 1, updatedAt: new Date().toISOString(), permissions: { tools: 'human_approval' } };
      this.validate(agent); this.store.put('agents', agent); this.store.event('agent.updated', agent, { roomId }); return agent;
    });
  }
  participant(roomId: string, id: string, instanceId: string, expectedMockVersion?: number): Participant {
    const agent = this.get(roomId, id);
    if (expectedMockVersion !== undefined) {
      const model = this.store.get<ModelConfig>('models', agent.modelId);
      if (agent.version !== expectedMockVersion || !agent.enabled || !model?.enabled || model.provider !== 'mock') {
        throw new DomainError(409, 'Mock selection changed. Review the agents before sending again.');
      }
    }
    if (!agent.enabled) throw new DomainError(400, 'Agent is disabled for new runs');
    this.registry.get(agent.modelId);
    return { id: instanceId, modelId: agent.modelId, label: agent.label, role: agent.role, reasoning: agent.reasoning, agentId: agent.id, agentVersion: agent.version, agentContext: agent.context, agentResponsibilities: agent.responsibilities };
  }
  history(roomId: string, id: string) {
    this.get(roomId, id);
    const all = this.store.list<Run>('runs', { roomId }).filter(run => run.participants.some(participant => participant.agentId === id)).reverse();
    const runs = all.slice(0, 50); const runIds = new Set(runs.map(run => run.id));
    const allMessages = this.store.list<Message>('messages', { roomId }).filter(message => message.agentId === id && !!message.runId && runIds.has(message.runId));
    return { agentId: id, runs, messages: allMessages.slice(-500), truncated: all.length > 50 || allMessages.length > 500, limit: 50, totalRuns: all.length };
  }
}
