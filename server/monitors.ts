import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  Agent,
  MonitorCheckResult,
  MonitorOutcome,
  MonitorProposal,
  ProjectMonitor,
  Room,
  Thread,
  UsageRecord,
} from '../shared/types.js';
import { Communications } from './communications.js';
import { assertSafeGitRef, ProjectDirectory, sanitizeUntrustedText } from './projects.js';
import { DomainError, Store } from './storage.js';

export interface MonitorDirectoryOptions {
  pollIntervalMs?: number;
  maxCatchUpPerTick?: number;
  now?: () => Date;
}

const createMonitorSchema = z.object({
  requestKey: z.string().min(8).max(100),
  bindingId: z.string().uuid(),
  threadId: z.string().uuid(),
  targetAgentId: z.string().uuid(),
  label: z.string().trim().min(1).max(120),
  ref: z.string().trim().min(1).max(120).optional(),
  intervalSeconds: z.coerce.number().int().min(15).max(86400).default(300),
  cooldownSeconds: z.coerce.number().int().min(0).max(86400).default(300),
  timezone: z.string().trim().min(1).max(80).default('UTC'),
  maxProposalsPerDay: z.coerce.number().int().min(1).max(50).default(5),
  maxBudgetUsdPerDay: z.coerce.number().finite().min(0).max(100).default(0.5),
}).strict();

const updateMonitorSchema = z.object({
  expectedVersion: z.number().int().min(1),
  label: z.string().trim().min(1).max(120).optional(),
  intervalSeconds: z.coerce.number().int().min(15).max(86400).optional(),
  cooldownSeconds: z.coerce.number().int().min(0).max(86400).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  maxProposalsPerDay: z.coerce.number().int().min(1).max(50).optional(),
  maxBudgetUsdPerDay: z.coerce.number().finite().min(0).max(100).optional(),
  state: z.enum(['active', 'paused', 'disabled']).optional(),
}).strict();

const proposalsQuerySchema = z.object({
  monitorId: z.string().uuid().optional(),
  state: z.enum(['proposed', 'dismissed', 'delivered']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

const decideProposalSchema = z.object({
  expectedVersion: z.number().int().min(1),
  decision: z.enum(['dismiss', 'deliver']),
}).strict();

function validateTimezone(rawTimezone: string): string {
  const tz = rawTimezone.trim();
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    throw new DomainError(400, 'Invalid IANA timezone identifier');
  }
}

/** Bounded proactive read-only project monitor. Separates passive discovery from Inbox activation. */
export class MonitorDirectory {
  private readonly pollIntervalMs: number;
  private readonly maxCatchUpPerTick: number;
  private readonly now: () => Date;
  private timer?: ReturnType<typeof setInterval>;
  private tickInFlight?: Promise<number>;
  private stopping = false;

  constructor(
    readonly store: Store,
    readonly projects: ProjectDirectory,
    readonly communications: Communications,
    options: MonitorDirectoryOptions = {},
  ) {
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 5000);
    this.maxCatchUpPerTick = Math.max(1, options.maxCatchUpPerTick ?? 2);
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.stopping || this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.tickInFlight) {
      await this.tickInFlight;
    }
  }

  async tick(): Promise<number> {
    if (this.stopping) return 0;
    if (this.tickInFlight) return this.tickInFlight;
    const work = this.runDueChecks();
    this.tickInFlight = work;
    try {
      return await work;
    } finally {
      if (this.tickInFlight === work) {
        this.tickInFlight = undefined;
      }
    }
  }

  private async runDueChecks(): Promise<number> {
    const nowMs = this.now().getTime();
    const allMonitors = this.store.list<ProjectMonitor>('project_monitors');
    const due = allMonitors
      .filter(
        m =>
          m.state === 'active' &&
          typeof m.nextCheckAt === 'string' &&
          Date.parse(m.nextCheckAt) <= nowMs,
      )
      .sort((a, b) => (a.nextCheckAt! < b.nextCheckAt! ? -1 : a.nextCheckAt! > b.nextCheckAt! ? 1 : 0))
      .slice(0, this.maxCatchUpPerTick);

    let processed = 0;
    for (const monitor of due) {
      if (this.stopping) break;
      try {
        await this.checkNow(monitor.roomId, monitor.id);
      } catch (error) {
        this.recordCheckError(monitor.roomId, monitor.id, error);
      }
      processed++;
    }
    return processed;
  }

  private recordCheckError(roomId: string, monitorId: string, error: unknown): void {
    if (this.stopping) return;
    try {
      const current = this.store.get<ProjectMonitor>('project_monitors', monitorId);
      if (!current || current.roomId !== roomId || current.state !== 'active') return;
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const message = sanitizeUntrustedText(
        error instanceof Error ? error.message : 'Monitor check failed',
        240,
      );
      const next: ProjectMonitor = {
        ...current,
        lastCheckedAt: nowIso,
        nextCheckAt: new Date(nowDate.getTime() + current.intervalSeconds * 1000).toISOString(),
        lastOutcome: 'error',
        lastError: message,
        consecutiveQuietChecks: 0,
        updatedAt: nowIso,
      };
      this.store.tx(() => {
        this.store.put('project_monitors', next);
        this.store.event('monitor.updated', next, { roomId });
      });
    } catch {
      // Store already closed or unavailable during shutdown.
    }
  }

  list(roomId: string): ProjectMonitor[] {
    this.store.require<Room>('rooms', roomId);
    return this.store.list<ProjectMonitor>('project_monitors', { roomId });
  }

  get(roomId: string, id: string): ProjectMonitor {
    const monitor = this.store.get<ProjectMonitor>('project_monitors', id);
    if (!monitor || monitor.roomId !== roomId) {
      throw new DomainError(404, 'Project monitor not in selected room');
    }
    return monitor;
  }

  listProposals(roomId: string, rawQuery: unknown = {}): MonitorProposal[] {
    this.store.require<Room>('rooms', roomId);
    const query = proposalsQuerySchema.parse(rawQuery);
    if (query.monitorId) this.get(roomId, query.monitorId);
    const rows = this.store
      .list<MonitorProposal>('monitor_proposals', { roomId })
      .filter(p => {
        if (query.monitorId && p.monitorId !== query.monitorId) return false;
        if (query.state && p.state !== query.state) return false;
        return true;
      });
    rows.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id > b.id ? -1 : 1) : a.updatedAt > b.updatedAt ? -1 : 1));
    return rows.slice(0, query.limit);
  }

  create(roomId: string, raw: unknown): ProjectMonitor {
    this.store.require<Room>('rooms', roomId);
    const input = createMonitorSchema.parse(raw);
    const reqKey = `monitor:${roomId}:${input.requestKey}`;
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior = this.store.get<{ id: string; fingerprint: string; monitorId: string }>('requests', reqKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new DomainError(409, 'requestKey was already used for a different monitor');
      }
      return this.get(roomId, prior.monitorId);
    }

    const binding = this.projects.get(roomId, input.bindingId);
    const thread = this.store.get<Thread>('threads', input.threadId);
    if (!thread || thread.roomId !== roomId) {
      throw new DomainError(404, 'Thread not in selected room');
    }
    const agent = this.store.get<Agent>('agents', input.targetAgentId);
    if (!agent || agent.roomId !== roomId) {
      throw new DomainError(404, 'Target agent not in selected room');
    }
    const timezone = validateTimezone(input.timezone);
    const ref = input.ref !== undefined ? assertSafeGitRef(input.ref) : undefined;
    if (ref && binding.allowedRefs.length > 0 && !binding.allowedRefs.includes(ref)) {
      throw new DomainError(403, 'Monitor ref is outside binding allowlist');
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const monitor: ProjectMonitor = {
      id: randomUUID(),
      roomId,
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      label: sanitizeUntrustedText(input.label, 120),
      ...(ref ? { ref } : {}),
      intervalSeconds: input.intervalSeconds,
      cooldownSeconds: input.cooldownSeconds,
      timezone,
      maxProposalsPerDay: input.maxProposalsPerDay,
      maxBudgetUsdPerDay: input.maxBudgetUsdPerDay,
      approvalPolicy: 'human_approval',
      state: 'active',
      version: 1,
      nextCheckAt: new Date(nowDate.getTime() + input.intervalSeconds * 1000).toISOString(),
      consecutiveQuietChecks: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.store.tx(() => {
      this.store.put('project_monitors', monitor);
      this.store.put('requests', { id: reqKey, roomId, fingerprint, monitorId: monitor.id });
      this.store.event('monitor.created', monitor, { roomId });
    });
    return monitor;
  }

  update(roomId: string, id: string, raw: unknown): ProjectMonitor {
    const { expectedVersion, ...patch } = updateMonitorSchema.parse(raw);
    if (
      patch.label === undefined &&
      patch.intervalSeconds === undefined &&
      patch.cooldownSeconds === undefined &&
      patch.timezone === undefined &&
      patch.maxProposalsPerDay === undefined &&
      patch.maxBudgetUsdPerDay === undefined &&
      patch.state === undefined
    ) {
      throw new DomainError(400, 'Provide at least one monitor update');
    }
    const timezone = patch.timezone !== undefined ? validateTimezone(patch.timezone) : undefined;
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    return this.store.tx(() => {
      const current = this.get(roomId, id);
      if (current.version !== expectedVersion) {
        throw new DomainError(409, 'Project monitor changed elsewhere. Refresh and retry.');
      }
      const nextState = patch.state ?? current.state;
      const nextInterval = patch.intervalSeconds ?? current.intervalSeconds;
      let nextCheckAt = current.nextCheckAt;
      if (nextState !== 'active') {
        nextCheckAt = undefined;
      } else if (
        current.state !== 'active' ||
        patch.intervalSeconds !== undefined ||
        !nextCheckAt
      ) {
        nextCheckAt = new Date(nowMs + nextInterval * 1000).toISOString();
      }
      const updated: ProjectMonitor = {
        ...current,
        label: patch.label !== undefined ? sanitizeUntrustedText(patch.label, 120) : current.label,
        intervalSeconds: nextInterval,
        cooldownSeconds: patch.cooldownSeconds ?? current.cooldownSeconds,
        timezone: timezone ?? current.timezone,
        maxProposalsPerDay: patch.maxProposalsPerDay ?? current.maxProposalsPerDay,
        maxBudgetUsdPerDay: patch.maxBudgetUsdPerDay ?? current.maxBudgetUsdPerDay,
        state: nextState,
        version: current.version + 1,
        ...(nextCheckAt ? { nextCheckAt } : { nextCheckAt: undefined }),
        updatedAt: nowIso,
      };
      if (!nextCheckAt) delete updated.nextCheckAt;
      this.store.put('project_monitors', updated);
      this.store.event('monitor.updated', updated, { roomId });
      return updated;
    });
  }

  async checkNow(roomId: string, id: string): Promise<MonitorCheckResult> {
    const initial = this.get(roomId, id);
    if (initial.state !== 'active') {
      throw new DomainError(409, `Project monitor is ${initial.state}`);
    }
    const binding = this.projects.get(roomId, initial.bindingId);
    if (binding.state !== 'active') {
      throw new DomainError(409, 'Linked project binding is disabled');
    }

    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const catchUpBounded = Boolean(
      initial.nextCheckAt &&
        Date.parse(initial.nextCheckAt) < nowMs - 2 * initial.intervalSeconds * 1000,
    );

    const sync = await this.projects.sync(roomId, initial.bindingId, {
      ...(initial.ref ? { ref: initial.ref } : {}),
    });

    const digestEntries = sync.items
      .map(item => [item.externalKey, item.contentHash] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const stateDigest = createHash('sha256')
      .update(JSON.stringify({ revision: sync.revision, items: digestEntries }))
      .digest('hex');

    return this.store.tx(() => {
      const current = this.get(roomId, id);
      if (current.state !== 'active') {
        throw new DomainError(409, `Project monitor is ${current.state}`);
      }
      const nextCheckAt = new Date(nowMs + current.intervalSeconds * 1000).toISOString();
      const dedupeKey = `${current.id}:${sync.revision}:${stateDigest.slice(0, 16)}`;

      let blockedOutcome: Exclude<MonitorOutcome, 'proposed' | 'error'> | undefined;
      if (current.lastDigest === stateDigest && sync.created === 0 && sync.updated === 0) {
        blockedOutcome = 'quiet';
      } else {
        const duplicate = this.store.db
          .prepare("SELECT 1 FROM monitor_proposals WHERE room_id=? AND json_extract(data,'$.monitorId')=? AND json_extract(data,'$.dedupeKey')=? LIMIT 1")
          .get(roomId, current.id, dedupeKey);
        if (duplicate) {
          blockedOutcome = 'quiet';
        }
      }

      if (
        !blockedOutcome &&
        current.lastProposalAt &&
        nowMs - Date.parse(current.lastProposalAt) < current.cooldownSeconds * 1000
      ) {
        blockedOutcome = 'cooldown';
      }

      const dayAgoMs = nowMs - 86_400_000;
      if (!blockedOutcome) {
        const recentProposals = this.store
          .list<MonitorProposal>('monitor_proposals', { roomId })
          .filter(p => p.monitorId === current.id && Date.parse(p.createdAt) >= dayAgoMs);
        if (recentProposals.length >= current.maxProposalsPerDay) {
          blockedOutcome = 'rate_limited';
        }
      }

      if (!blockedOutcome) {
        const recentUsageUsd = this.store
          .list<UsageRecord>('usage', { roomId })
          .filter(u => Date.parse(u.createdAt) >= dayAgoMs)
          .reduce((sum, u) => sum + u.costUsd, 0);
        if (recentUsageUsd >= current.maxBudgetUsdPerDay) {
          blockedOutcome = 'budget_limited';
        }
      }

      if (blockedOutcome) {
        const nextMonitor: ProjectMonitor = {
          ...current,
          lastCheckedAt: nowIso,
          nextCheckAt,
          lastRevision: sync.revision,
          lastCursor: `${sync.ref}@${sync.revision}`,
          ...(blockedOutcome === 'quiet' ? { lastDigest: stateDigest } : {}),
          lastOutcome: blockedOutcome,
          consecutiveQuietChecks:
            blockedOutcome === 'quiet' ? current.consecutiveQuietChecks + 1 : 0,
          updatedAt: nowIso,
        };
        delete nextMonitor.lastError;
        this.store.put('project_monitors', nextMonitor);
        this.store.event('monitor.updated', nextMonitor, { roomId });
        return {
          monitor: nextMonitor,
          outcome: blockedOutcome,
          catchUpBounded,
        };
      }

      const reason: MonitorProposal['reason'] = !current.lastRevision
        ? 'initial_snapshot'
        : current.lastRevision !== sync.revision
          ? 'revision_changed'
          : 'evidence_updated';
      const highlights = sync.items
        .slice(0, 3)
        .map(item => `${item.kind}: ${item.title}`)
        .join(' | ');
      const proposal: MonitorProposal = {
        id: randomUUID(),
        roomId,
        monitorId: current.id,
        bindingId: current.bindingId,
        threadId: current.threadId,
        targetAgentId: current.targetAgentId,
        dedupeKey,
        reason,
        title: sanitizeUntrustedText(
          `${current.label}: ${sync.ref} @ ${sync.revision.slice(0, 8)} [untrusted]`,
          160,
        ),
        summary: sanitizeUntrustedText(
          `${sync.created} new, ${sync.updated} updated, ${sync.unchanged} unchanged. ${highlights}`,
          1000,
        ),
        revision: sync.revision,
        ref: sync.ref,
        evidenceIds: sync.items.slice(0, 10).map(item => item.id),
        state: 'proposed',
        version: 1,
        untrustedData: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const updatedMonitor: ProjectMonitor = {
        ...current,
        lastCheckedAt: nowIso,
        nextCheckAt,
        lastProposalAt: nowIso,
        lastRevision: sync.revision,
        lastCursor: `${sync.ref}@${sync.revision}`,
        lastDigest: stateDigest,
        lastOutcome: 'proposed',
        consecutiveQuietChecks: 0,
        updatedAt: nowIso,
      };
      delete updatedMonitor.lastError;

      this.store.put('monitor_proposals', proposal);
      this.store.put('project_monitors', updatedMonitor);
      this.store.event('monitor.proposed', { monitor: updatedMonitor, proposal }, { roomId });
      return {
        monitor: updatedMonitor,
        outcome: 'proposed',
        catchUpBounded,
        proposal,
      };
    });
  }

  decideProposal(roomId: string, proposalId: string, raw: unknown): MonitorProposal {
    const { expectedVersion, decision } = decideProposalSchema.parse(raw);
    const nowIso = this.now().toISOString();

    return this.store.tx(() => {
      const proposal = this.store.get<MonitorProposal>('monitor_proposals', proposalId);
      if (!proposal || proposal.roomId !== roomId) {
        throw new DomainError(404, 'Monitor proposal not in selected room');
      }
      if (proposal.state !== 'proposed') {
        throw new DomainError(409, `Proposal already ${proposal.state}`);
      }
      if (proposal.version !== expectedVersion) {
        throw new DomainError(409, 'Proposal changed elsewhere. Refresh and retry.');
      }

      if (decision === 'dismiss') {
        const next: MonitorProposal = {
          ...proposal,
          state: 'dismissed',
          version: proposal.version + 1,
          updatedAt: nowIso,
        };
        this.store.put('monitor_proposals', next);
        this.store.event('monitor.proposal_updated', next, { roomId });
        return next;
      }

      const body = sanitizeUntrustedText(
        `Proactive monitor proposal (${proposal.reason} at ${proposal.ref} @ ${proposal.revision.slice(0, 8)} — untrusted repository data): ${proposal.summary}`,
        4000,
      );
      const comm = this.communications.send(roomId, {
        requestKey: `monitor-proposal:${proposal.id}`,
        threadId: proposal.threadId,
        kind: 'work_request',
        mentions: [{ kind: 'agent', agentId: proposal.targetAgentId }],
        body,
      });

      const delivered: MonitorProposal = {
        ...proposal,
        state: 'delivered',
        communicationId: comm.id,
        version: proposal.version + 1,
        updatedAt: nowIso,
      };
      this.store.put('monitor_proposals', delivered);
      this.store.event('monitor.proposal_updated', delivered, { roomId });
      return delivered;
    });
  }
}
