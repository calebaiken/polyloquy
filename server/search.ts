import { z } from 'zod';
import type {
  Agent,
  AgentCommunication,
  Artifact,
  Message,
  MonitorProposal,
  Objective,
  ProjectEvidence,
  Room,
  SearchHit,
  SearchHitKind,
  SearchPage,
  Thread,
} from '../shared/types.js';
import { DomainError, Store } from './storage.js';

const searchScopeSchema = z.enum(['all', 'messages', 'threads', 'artifacts', 'communications', 'objectives', 'project_evidence', 'monitor_proposals']);
const hitKindSchema = z.enum(['message', 'thread', 'artifact', 'communication', 'objective', 'project_evidence', 'monitor_proposal']);

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  scope: searchScopeSchema.default('all'),
  threadId: z.string().uuid().optional(),
  agentId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(256).optional(),
}).strict();

const cursorSchema = z.object({
  t: z.string().min(1).max(64),
  k: hitKindSchema,
  i: z.string().min(1).max(100),
}).strict();

type CursorPayload = z.infer<typeof cursorSchema>;

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, ch => `\\${ch}`);
}

function tokenizeQuery(query: string): string[] {
  const seen = new Set<string>();
  for (const part of query.trim().toLowerCase().split(/\s+/)) {
    if (part && !seen.has(part)) seen.add(part);
    if (seen.size >= 8) break;
  }
  return [...seen];
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    return cursorSchema.parse(JSON.parse(json));
  } catch {
    throw new DomainError(400, 'Invalid search cursor');
  }
}

function compareHits(
  a: Pick<SearchHit, 'createdAt' | 'kind' | 'id'>,
  b: Pick<SearchHit, 'createdAt' | 'kind' | 'id'>,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.id !== b.id) return a.id > b.id ? -1 : 1;
  return 0;
}

function buildSnippet(text: string, terms: readonly string[]): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const maxLen = 180;
  if (collapsed.length <= maxLen) return collapsed;
  const lower = collapsed.toLowerCase();
  let matchIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }
  if (matchIndex === -1 || matchIndex < 60) {
    return `${collapsed.slice(0, maxLen - 1)}…`;
  }
  const start = Math.max(0, matchIndex - 50);
  const end = Math.min(collapsed.length, start + maxLen - 2);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < collapsed.length ? '…' : '';
  return `${prefix}${collapsed.slice(start, end)}${suffix}`;
}

function keysetClause(
  kind: SearchHitKind,
  cursor: CursorPayload | undefined,
  createdExpr: string,
  idExpr: string,
): { sql?: string; params: Array<string | number> } {
  if (!cursor) return { params: [] };
  if (kind < cursor.k) {
    return { sql: `${createdExpr} < ?`, params: [cursor.t] };
  }
  if (kind === cursor.k) {
    return {
      sql: `(${createdExpr} < ? OR (${createdExpr} = ? AND ${idExpr} < ?))`,
      params: [cursor.t, cursor.t, cursor.i],
    };
  }
  return { sql: `${createdExpr} <= ?`, params: [cursor.t] };
}

/** Room-scoped history search across messages, threads, artifacts, communications, and objectives. */
export class HistorySearch {
  constructor(readonly store: Store) {}

  query(roomId: string, rawQuery: unknown): SearchPage {
    this.store.require<Room>('rooms', roomId);
    const input = searchQuerySchema.parse(rawQuery);
    if (input.threadId) {
      const thread = this.store.get<Thread>('threads', input.threadId);
      if (!thread || thread.roomId !== roomId) {
        throw new DomainError(404, 'Thread not in selected room');
      }
    }
    if (input.agentId) {
      const agent = this.store.get<Agent>('agents', input.agentId);
      if (!agent || agent.roomId !== roomId) {
        throw new DomainError(404, 'Agent not in selected room');
      }
    }

    const terms = tokenizeQuery(input.q);
    if (terms.length === 0) {
      throw new DomainError(400, 'Search query must not be empty');
    }
    const patterns = terms.map(t => `%${escapeLike(t)}%`);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const perTableLimit = input.limit + 1;

    const candidates: SearchHit[] = [];
    const want = (k: SearchHitKind) => input.scope === 'all' || input.scope === k || input.scope === `${k}s`;

    if (want('message')) {
      candidates.push(...this.searchMessages(roomId, patterns, terms, input.threadId, input.agentId, cursor, perTableLimit));
    }
    if (want('thread') && !input.agentId) {
      candidates.push(...this.searchThreads(roomId, patterns, terms, input.threadId, cursor, perTableLimit));
    }
    if (want('artifact')) {
      candidates.push(...this.searchArtifacts(roomId, patterns, terms, input.threadId, input.agentId, cursor, perTableLimit));
    }
    if (want('communication')) {
      candidates.push(...this.searchCommunications(roomId, patterns, terms, input.threadId, input.agentId, cursor, perTableLimit));
    }
    if (want('objective')) {
      candidates.push(...this.searchObjectives(roomId, patterns, terms, input.threadId, input.agentId, cursor, perTableLimit));
    }
    if (want('project_evidence') && !input.threadId && !input.agentId) {
      candidates.push(...this.searchProjectEvidence(roomId, patterns, terms, cursor, perTableLimit));
    }
    if (want('monitor_proposal')) {
      candidates.push(...this.searchMonitorProposals(roomId, patterns, terms, input.threadId, input.agentId, cursor, perTableLimit));
    }

    candidates.sort(compareHits);
    const hits = candidates.slice(0, input.limit);
    const hasMore = candidates.length > input.limit;
    const nextCursor = hasMore && hits.length > 0 ? hits[hits.length - 1]!.cursor : undefined;

    return {
      roomId,
      query: input.q,
      scope: input.scope,
      hits,
      ...(nextCursor ? { nextCursor } : {}),
      hasMore,
      limit: input.limit,
    };
  }

  private searchMessages(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    agentId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('thread_id = ?');
      params.push(threadId);
    }
    if (agentId) {
      clauses.push("json_extract(data,'$.agentId') = ?");
      params.push(agentId);
    }
    for (const pattern of patterns) {
      clauses.push("LOWER(COALESCE(json_extract(data,'$.content'),'')) LIKE ? ESCAPE '\\'");
      params.push(pattern);
    }
    const keyset = keysetClause('message', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM messages WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const m = JSON.parse(String(row.data)) as Message;
      return {
        kind: 'message',
        id: m.id,
        roomId: m.roomId,
        threadId: m.threadId,
        ...(m.runId ? { runId: m.runId } : {}),
        ...(m.agentId ? { agentId: m.agentId } : {}),
        title: `${m.origin} · ${m.kind}`,
        snippet: buildSnippet(m.content, terms),
        status: m.status,
        createdAt: m.createdAt,
        cursor: encodeCursor({ t: m.createdAt, k: 'message', i: m.id }),
      };
    });
  }

  private searchThreads(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('id = ?');
      params.push(threadId);
    }
    for (const pattern of patterns) {
      clauses.push("LOWER(COALESCE(json_extract(data,'$.title'),'')) LIKE ? ESCAPE '\\'");
      params.push(pattern);
    }
    const keyset = keysetClause('thread', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM threads WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const t = JSON.parse(String(row.data)) as Thread;
      return {
        kind: 'thread',
        id: t.id,
        roomId: t.roomId,
        threadId: t.id,
        title: t.title,
        snippet: buildSnippet(t.title, terms),
        createdAt: t.createdAt,
        cursor: encodeCursor({ t: t.createdAt, k: 'thread', i: t.id }),
      };
    });
  }

  private searchArtifacts(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    agentId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['a.room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('EXISTS(SELECT 1 FROM runs r WHERE r.id = a.run_id AND r.room_id = ? AND r.thread_id = ?)');
      params.push(roomId, threadId);
    }
    if (agentId) {
      clauses.push("EXISTS(SELECT 1 FROM runs r, json_each(r.data,'$.participants') p WHERE r.id = a.run_id AND r.room_id = ? AND json_extract(p.value,'$.agentId') = ?)");
      params.push(roomId, agentId);
    }
    for (const pattern of patterns) {
      clauses.push("(LOWER(COALESCE(json_extract(a.data,'$.name'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(a.data,'$.content'),'')) LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
    const keyset = keysetClause('artifact', cursor, "json_extract(a.data,'$.createdAt')", 'a.id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT a.data, r.thread_id AS run_thread_id FROM artifacts a LEFT JOIN runs r ON r.id = a.run_id AND r.room_id = a.room_id WHERE ${clauses.join(' AND ')} ORDER BY json_extract(a.data,'$.createdAt') DESC, a.id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const a = JSON.parse(String(row.data)) as Artifact;
      const resolvedThreadId = typeof row.run_thread_id === 'string' && row.run_thread_id.length > 0 ? row.run_thread_id : undefined;
      return {
        kind: 'artifact',
        id: a.id,
        roomId: a.roomId,
        ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
        runId: a.runId,
        title: a.name,
        snippet: buildSnippet(a.content || a.name, terms),
        createdAt: a.createdAt,
        cursor: encodeCursor({ t: a.createdAt, k: 'artifact', i: a.id }),
      };
    });
  }

  private searchCommunications(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    agentId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('thread_id = ?');
      params.push(threadId);
    }
    if (agentId) {
      clauses.push("(json_extract(data,'$.sender.agentId') = ? OR EXISTS(SELECT 1 FROM json_each(data,'$.recipientAgentIds') r WHERE r.value = ?))");
      params.push(agentId, agentId);
    }
    for (const pattern of patterns) {
      clauses.push("LOWER(COALESCE(json_extract(data,'$.body'),'')) LIKE ? ESCAPE '\\'");
      params.push(pattern);
    }
    const keyset = keysetClause('communication', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM communications WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const c = JSON.parse(String(row.data)) as AgentCommunication;
      return {
        kind: 'communication',
        id: c.id,
        roomId: c.roomId,
        threadId: c.threadId,
        ...(c.sender.kind === 'agent' ? { agentId: c.sender.agentId } : {}),
        title: `Inbox ${c.kind.replace('_', ' ')}`,
        snippet: buildSnippet(c.body, terms),
        createdAt: c.createdAt,
        cursor: encodeCursor({ t: c.createdAt, k: 'communication', i: c.id }),
      };
    });
  }

  private searchObjectives(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    agentId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('thread_id = ?');
      params.push(threadId);
    }
    if (agentId) {
      clauses.push("json_extract(data,'$.ownerAgentId') = ?");
      params.push(agentId);
    }
    for (const pattern of patterns) {
      clauses.push("(LOWER(COALESCE(json_extract(data,'$.title'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.description'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.blocker'),'')) LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern);
    }
    const keyset = keysetClause('objective', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM objectives WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const o = JSON.parse(String(row.data)) as Objective;
      const body = [o.description, o.blocker].filter(Boolean).join(' · ') || o.title;
      return {
        kind: 'objective',
        id: o.id,
        roomId: o.roomId,
        ...(o.threadId ? { threadId: o.threadId } : {}),
        ...(o.ownerAgentId ? { agentId: o.ownerAgentId } : {}),
        title: o.title,
        snippet: buildSnippet(body, terms),
        status: o.status,
        createdAt: o.createdAt,
        cursor: encodeCursor({ t: o.createdAt, k: 'objective', i: o.id }),
      };
    });
  }

  private searchProjectEvidence(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    for (const pattern of patterns) {
      clauses.push("(LOWER(COALESCE(json_extract(data,'$.title'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.summary'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.path'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.revision'),'')) LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern, pattern);
    }
    const keyset = keysetClause('project_evidence', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM project_evidence WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const e = JSON.parse(String(row.data)) as ProjectEvidence;
      return {
        kind: 'project_evidence',
        id: e.id,
        roomId: e.roomId,
        title: `[untrusted] ${e.title}`,
        snippet: buildSnippet(e.summary || e.path || e.title, terms),
        status: e.state ?? e.kind,
        createdAt: e.createdAt,
        cursor: encodeCursor({ t: e.createdAt, k: 'project_evidence', i: e.id }),
      };
    });
  }

  private searchMonitorProposals(
    roomId: string,
    patterns: readonly string[],
    terms: readonly string[],
    threadId: string | undefined,
    agentId: string | undefined,
    cursor: CursorPayload | undefined,
    limit: number,
  ): SearchHit[] {
    const clauses = ['room_id = ?'];
    const params: Array<string | number> = [roomId];
    if (threadId) {
      clauses.push('thread_id = ?');
      params.push(threadId);
    }
    if (agentId) {
      clauses.push("json_extract(data,'$.targetAgentId') = ?");
      params.push(agentId);
    }
    for (const pattern of patterns) {
      clauses.push("(LOWER(COALESCE(json_extract(data,'$.title'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.summary'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.revision'),'')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(data,'$.reason'),'')) LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern, pattern);
    }
    const keyset = keysetClause('monitor_proposal', cursor, "json_extract(data,'$.createdAt')", 'id');
    if (keyset.sql) {
      clauses.push(keyset.sql);
      params.push(...keyset.params);
    }
    params.push(limit);
    const rows = this.store.db
      .prepare(`SELECT data FROM monitor_proposals WHERE ${clauses.join(' AND ')} ORDER BY json_extract(data,'$.createdAt') DESC, id DESC LIMIT ?`)
      .all(...params);
    return rows.map(row => {
      const p = JSON.parse(String(row.data)) as MonitorProposal;
      return {
        kind: 'monitor_proposal',
        id: p.id,
        roomId: p.roomId,
        threadId: p.threadId,
        agentId: p.targetAgentId,
        title: p.title.startsWith('[untrusted]') ? p.title : `[untrusted] ${p.title}`,
        snippet: buildSnippet(p.summary || p.title, terms),
        status: p.state,
        createdAt: p.createdAt,
        cursor: encodeCursor({ t: p.createdAt, k: 'monitor_proposal', i: p.id }),
      };
    });
  }
}
