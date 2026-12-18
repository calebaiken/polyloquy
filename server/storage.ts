import { randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync, openSync, closeSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import type { Approval, Artifact, AuditEvent, Job, Run, UsageRecord } from '../shared/types.js';

export type Table = 'rooms' | 'threads' | 'messages' | 'runs' | 'jobs' | 'snapshots' | 'usage' | 'artifacts' | 'approvals' | 'models' | 'requests' | 'settings' | 'agents' | 'communications' | 'deliveries' | 'agent_tasks';
const tables: Table[] = ['rooms','threads','runs','messages','jobs','snapshots','usage','artifacts','approvals','models','requests','settings'];
export interface Entity { id: string; roomId?: string; threadId?: string; runId?: string }

function stagedDatabaseFile(path: string) {
  const file = lstatSync(path, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n || relative(resolve(path), realpathSync.native(path)) !== '') {
    throw new Error('Recovery requires a regular staged database at its own path');
  }
  return file;
}

export class Store {
  readonly db: DatabaseSync;
  readonly events = new EventEmitter();
  private transactionDepth = 0;
  private pending: AuditEvent[] = [];
  private delivering?: AuditEvent[][];
  private lockPath?: string;
  constructor(path: string, exclusive = true, inspectExisting?: (db: DatabaseSync) => void) {
    const staged = inspectExisting ? stagedDatabaseFile(path) : undefined;
    if (inspectExisting) {
      const inspection = new DatabaseSync(path, { readOnly: true });
      try { inspectExisting(inspection); } finally { inspection.close(); }
    }
    if (path !== ':memory:') {
      if (!inspectExisting) mkdirSync(dirname(path), { recursive: true });
      if (exclusive) {
        this.lockPath = `${path}.lock`;
        for (let attempt = 0; attempt < 2; attempt++) {
          try { const fd = openSync(this.lockPath, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd); break; }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            const pid = Number(readFileSync(this.lockPath, 'utf8'));
            let alive = true;
            try { if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('invalid lock'); process.kill(pid, 0); }
            catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
            if (alive || attempt === 1) throw new Error('Database already owned by a live process or an unverifiable lock.');
            unlinkSync(this.lockPath);
          }
        }
      }
    }
    let opened:DatabaseSync|undefined;
    try {
      // SQLite's rw URI mode refuses a missing target even if it disappeared
      // after inspection. Binding and schema are checked on this connection.
      this.db = opened = new DatabaseSync(inspectExisting ? pathToFileURL(path).href + '?mode=rw' : path);
      if (inspectExisting && staged) {
        const current = stagedDatabaseFile(path);
        if (current.dev !== staged.dev || current.ino !== staged.ino) throw new Error('Staged database changed during open');
        inspectExisting(this.db);
      } else {
        this.db.exec('PRAGMA journal_mode=WAL');
      }
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
      if (!inspectExisting) this.migrate();
    } catch (error) { try { opened?.close(); } catch { /* Preserve the original migration/open failure. */ } this.releaseLock(); throw error; }
  }
  private migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const row = this.db.prepare('SELECT MAX(version) AS version FROM migrations').get();
    if (Number(row?.version ?? 0) < 1) this.tx(() => {
      for (const table of tables) {
        this.db.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY, room_id TEXT REFERENCES rooms(id), thread_id TEXT REFERENCES threads(id), run_id TEXT REFERENCES runs(id), data TEXT NOT NULL CHECK(json_valid(data))); CREATE INDEX ${table}_scope ON ${table}(room_id, thread_id, run_id);`);
      }
      this.db.exec('CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT REFERENCES rooms(id), run_id TEXT REFERENCES runs(id), type TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), created_at TEXT NOT NULL); CREATE INDEX events_room_cursor ON events(room_id,id);');
      this.db.prepare('INSERT INTO migrations VALUES(1,?)').run(new Date().toISOString());
    });
    if (Number(row?.version ?? 0) < 2) this.tx(() => {
      this.db.exec('CREATE TABLE agents(id TEXT PRIMARY KEY, room_id TEXT REFERENCES rooms(id), thread_id TEXT REFERENCES threads(id), run_id TEXT REFERENCES runs(id), data TEXT NOT NULL CHECK(json_valid(data))); CREATE INDEX agents_scope ON agents(room_id,thread_id,run_id);');
      this.db.prepare('INSERT INTO migrations VALUES(2,?)').run(new Date().toISOString());
    });
    if (Number(row?.version ?? 0) < 3) this.tx(() => {
      for (const table of ['communications','deliveries','agent_tasks']) {
        this.db.exec(`CREATE TABLE ${table}(id TEXT PRIMARY KEY, room_id TEXT REFERENCES rooms(id), thread_id TEXT REFERENCES threads(id), run_id TEXT REFERENCES runs(id), data TEXT NOT NULL CHECK(json_valid(data))); CREATE INDEX ${table}_scope ON ${table}(room_id,thread_id,run_id);`);
      }
      this.db.exec("CREATE INDEX deliveries_agent ON deliveries(room_id,json_extract(data,'$.agentId')); CREATE UNIQUE INDEX agent_tasks_delivery ON agent_tasks(json_extract(data,'$.deliveryId')); CREATE UNIQUE INDEX agent_tasks_run ON agent_tasks(run_id); CREATE INDEX communications_root ON communications(room_id,json_extract(data,'$.rootId'));");
      this.db.prepare('INSERT INTO migrations VALUES(3,?)').run(new Date().toISOString());
    });
    if (Number(row?.version ?? 0) < 4) this.tx(() => {
      this.db.exec('CREATE TABLE security_devices(id TEXT PRIMARY KEY,client_id TEXT NOT NULL UNIQUE,data TEXT NOT NULL CHECK(json_valid(data)))');
      this.db.prepare('INSERT INTO migrations VALUES(4,?)').run(new Date().toISOString());
    });
    if (Number(row?.version ?? 0) < 5) this.tx(() => {
      this.db.exec("CREATE TABLE security_cleanup(device_id TEXT PRIMARY KEY REFERENCES security_devices(id),data TEXT NOT NULL CHECK(json_valid(data))); CREATE INDEX security_cleanup_due ON security_cleanup(json_extract(data,'$.state'),json_extract(data,'$.nextAttemptAt')); CREATE UNIQUE INDEX security_devices_idp_binding ON security_devices(json_extract(data,'$.idpClientId')) WHERE json_extract(data,'$.idpClientId') IS NOT NULL;");
      this.db.prepare('INSERT INTO migrations VALUES(5,?)').run(new Date().toISOString());
    });
    if (Number(row?.version ?? 0) < 6) this.tx(() => {
      // No silent adoption of an unversioned prototype or foreign table. A
      // conflict rolls back this migration and requires deliberate operator repair.
      this.db.exec("CREATE TABLE security_enrollments(id TEXT PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,client_id TEXT NOT NULL UNIQUE,data TEXT NOT NULL CHECK(json_valid(data))); CREATE UNIQUE INDEX security_enrollments_device ON security_enrollments(json_extract(data,'$.deviceId')); CREATE UNIQUE INDEX security_enrollments_idp ON security_enrollments(json_extract(data,'$.idpClientId')) WHERE json_extract(data,'$.idpClientId') IS NOT NULL; CREATE INDEX security_enrollments_actor_state ON security_enrollments(json_extract(data,'$.actorDeviceId'),json_extract(data,'$.state')); CREATE INDEX security_enrollments_state ON security_enrollments(json_extract(data,'$.state'));");
      this.db.prepare('INSERT INTO migrations VALUES(6,?)').run(new Date().toISOString());
    });
  }
  tx<T>(fn: () => T): T {
    if (this.transactionDepth) return fn();
    this.db.exec('BEGIN IMMEDIATE'); this.transactionDepth++;
    let result:T;
    try { result = fn(); this.db.exec('COMMIT'); }
    catch (error) { this.db.exec('ROLLBACK'); this.pending = []; throw error; }
    finally { this.transactionDepth--; }
    const committed = this.pending;
    this.pending = [];
    this.publishCommitted(committed);
    return result;
  }
  get<T>(table: Table, id: string): T | undefined {
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);
    return row ? JSON.parse(String(row.data)) as T : undefined;
  }
  require<T>(table: Table, id: string): T {
    const value = this.get<T>(table, id); if (!value) throw new DomainError(404, `${table} entry not found`); return value;
  }
  private readRows<T>(sql: string, ...params: string[]): T[] {
    return this.db.prepare(sql).all(...params).map(row => JSON.parse(String(row.data)) as T);
  }
  list<T>(table: Table, scope: { roomId?: string; threadId?: string; runId?: string } = {}): T[] {
    const clauses: string[] = []; const params: string[] = [];
    for (const [key, column] of [['roomId','room_id'],['threadId','thread_id'],['runId','run_id']] as const) {
      if (scope[key] !== undefined) { clauses.push(`${column}=?`); params.push(scope[key]); }
    }
    return this.readRows<T>(`SELECT data FROM ${table}${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY rowid`, ...params);
  }
  jobsForRoom(roomId: string): Job[] {
    // Job rows inherit their room from the parent run, including older databases.
    return this.readRows<Job>(`SELECT data FROM jobs
      WHERE run_id IN (SELECT id FROM runs WHERE room_id=?) ORDER BY rowid`, roomId);
  }
  nativeActivity(roomId: string, threadId?: string) {
    // Native Activity shows every run in this room. Keep frozen authors and
    // the model identities used by the control gate even for other threads.
    // Walk one row at a time so archived prompts and model settings do not
    // accumulate in memory while building the directory.
    const runs = [];
    const query = this.db.prepare('SELECT data FROM runs WHERE room_id=? ORDER BY rowid');
    for (const row of query.iterate(roomId)) {
      const run = JSON.parse(String(row.data)) as Run;
      if (threadId && run.threadId === threadId) {
        runs.push(run);
        continue;
      }
      runs.push({
        id: run.id, roomId: run.roomId, threadId: run.threadId,
        mode: run.mode, state: run.state, blocker: run.blocker, controlRevision: run.controlRevision,
        invocations: run.invocations, spentUsd: run.spentUsd,
        participants: run.participants.map(({ id, label, modelId, agentId, agentVersion }) =>
          ({ id, label, modelId, agentId, agentVersion })),
        models: run.models.map(({ id, provider }) => ({ id, provider })),
      });
    }
    // Filter before decoding large tool arguments or artifact bodies. Jobs
    // inherit their room through the run, including on older databases.
    const details = <T>(table: 'jobs' | 'usage' | 'approvals' | 'artifacts'): T[] => {
      if (!threadId) return [];
      const parent = 'run_id IN (SELECT id FROM runs WHERE room_id=? AND thread_id=?)';
      const scope = table === 'jobs' ? '' : ' AND room_id=?';
      const pending = table === 'approvals' ? " AND json_extract(data,'$.state')='pending'" : '';
      return this.readRows<T>(`SELECT data FROM ${table} WHERE ${parent}${scope}${pending} ORDER BY rowid`,
        roomId, threadId, ...(scope ? [roomId] : []));
    };
    return {
      runs, jobs: details<Job>('jobs'), usage: details<UsageRecord>('usage'),
      approvals: details<Approval>('approvals'), artifacts: details<Artifact>('artifacts'),
    };
  }
  schedulableRuns(): Run[] {
    return this.readRows<Run>(`SELECT data FROM runs
      WHERE json_extract(data,'$.state') IN ('queued','running','waiting_approval') ORDER BY rowid`);
  }
  private previousControl?: StatementSync;
  putRun(run: Run) {
    this.tx(() => {
      // Match the durable state, not a caller's copy or the wall clock. Usage
      // updates must not invalidate a pause button on a still-running job.
      this.previousControl ??= this.db.prepare(
        "SELECT json_extract(data,'$.state') AS state,json_extract(data,'$.controlRevision') AS revision FROM runs WHERE id=?");
      const prior = this.previousControl.get(run.id);
      run.controlRevision = prior?.state === run.state && typeof prior.revision === 'string'
        ? prior.revision : randomUUID();
      run.updatedAt = new Date().toISOString();
      this.put('runs', run);
      this.event('run.updated', run, {roomId: run.roomId, runId: run.id});
    });
  }
  interruptRestoredRuns() {
    // A backup may precede a later decision, tool effect or billed continuation.
    // Paused runs also accept tool decisions. Keep all jobs and exact actions
    // intact for restart accounting and explicit owner review.
    const runs = this.readRows<Run>(`SELECT data FROM runs
      WHERE json_extract(data,'$.state') IN ('queued','running','waiting_approval','paused') ORDER BY rowid`);
    for (const run of runs) {
      run.state = 'interrupted';
      run.blocker = 'Restored from backup. Check later usage and tool effects before resuming.';
      this.putRun(run);
    }
  }
  approvalsNeedingRecovery(): Approval[] {
    // Older builds could persist part of a tool batch before saving its job.
    // Owner-created requests have no job. A paused or interrupted run can
    // still have a complete, valid waiting job with explicit approval IDs.
    return this.readRows<Approval>(`SELECT a.data FROM approvals a
      WHERE json_extract(a.data,'$.state')='approved' OR (
        json_extract(a.data,'$.state')='pending'
        AND json_extract(a.data,'$.jobId') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM jobs j
          WHERE j.id=json_extract(a.data,'$.jobId') AND j.run_id=a.run_id
          AND json_extract(j.data,'$.state')='waiting_approval'
          AND a.id IN (SELECT value FROM json_each(j.data,'$.pendingApprovalIds'))
        )
      ) ORDER BY a.rowid`);
  }
  jobsNeedingRecovery(): Job[] {
    // Cancellation can commit just before the aborted provider settles. A
    // zero-price invocation still needs a usage record. Older jobs may lack
    // the attempt marker even though their usage rows were already written.
    return this.readRows<Job>(`SELECT data FROM jobs j
      WHERE json_extract(data,'$.state')='running' OR (
        json_extract(data,'$.state')='cancelled'
        AND json_extract(data,'$.attempts') > 0
        AND json_extract(data,'$.accountedAttempt') IS NOT json_extract(data,'$.attempts')
        AND json_extract(data,'$.attempts') > (
          SELECT count(*) FROM usage u
          WHERE u.run_id=j.run_id AND json_extract(u.data,'$.jobId')=j.id
        )
      ) ORDER BY rowid`);
  }
  runsNeedingRecovery(): Run[] {
    // Scan the child tables once, instead of fetching all jobs and approvals
    // for each historical failure. Keep insertion order for replay.
    return this.readRows<Run>(`SELECT data FROM runs
      WHERE json_extract(data,'$.state') IN ('queued','running') OR (
        json_extract(data,'$.state') IN ('blocked','failed','cancelled')
        AND id IN (
          SELECT run_id FROM jobs WHERE json_extract(data,'$.state') IN ('queued','waiting_approval','interrupted')
          UNION ALL
          SELECT run_id FROM approvals WHERE json_extract(data,'$.state')='pending'
        )
      ) ORDER BY rowid`);
  }
  put<T extends Entity>(table: Table, entity: T): T {
    if (table === 'snapshots' && this.get(table, entity.id)) throw new Error('Context snapshots are immutable');
    this.db.prepare(`INSERT INTO ${table}(id,room_id,thread_id,run_id,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, room_id=excluded.room_id, thread_id=excluded.thread_id, run_id=excluded.run_id`).run(entity.id,entity.roomId ?? null,entity.threadId ?? null,entity.runId ?? null,JSON.stringify(entity));
    return entity;
  }
  event(type: string, data: unknown, scope: { roomId?: string; runId?: string } = {}): AuditEvent {
    const createdAt = new Date().toISOString();
    const payload = JSON.stringify(data);
    const result = this.db.prepare('INSERT INTO events(room_id,run_id,type,data,created_at) VALUES(?,?,?,?,?)').run(scope.roomId ?? null,scope.runId ?? null,type,payload,createdAt);
    const event: AuditEvent = { id: Number(result.lastInsertRowid), roomId:scope.roomId, runId:scope.runId, type, data: JSON.parse(payload), createdAt };
    if (this.transactionDepth) this.pending.push(event); else this.publishCommitted([event]);
    return event;
  }
  private publishCommitted(events: AuditEvent[]) {
    if (!events.length) return;
    if (this.delivering) {
      this.delivering.push(events);
      return;
    }
    // A task projection can commit more events while a run update is being
    // delivered. Publish those only after every subscriber saw the older batch.
    this.delivering = [events];
    try {
      for (const batch of this.delivering) {
        for (const event of batch) this.notify(event);
      }
    } finally {
      this.delivering = undefined;
    }
  }
  private notify(event:AuditEvent) {
    // Subscribers cannot roll back committed state or prevent other streams receiving an event.
    for(const subscriber of this.events.listeners('event')){try{(subscriber as (event:AuditEvent)=>void)(event);}catch{/* Broken client reconnects from durable cursor. */}}
  }
  replay(roomId: string, after: number, limit = 500): AuditEvent[] {
    return Array.from(this.replayRows(roomId, after, limit, Number.MAX_SAFE_INTEGER), event => {
      if (!event) throw new Error('Invalid stored event');
      return event;
    });
  }

  // Read one row at a time. A null sentinel identifies a frame too large to
  // admit without materializing its JSON in JS. The caller must not skip it.
  *replayRows(roomId: string, after: number, limit: number, maxBytes: number): Generator<AuditEvent | null> {
    const query = this.db.prepare(`SELECT id, room_id, run_id, type, created_at,
      CASE WHEN octet_length(data) <= ? THEN data END AS data
      FROM events WHERE room_id=? AND id>? ORDER BY id LIMIT ?`);
    for (const row of query.iterate(maxBytes, roomId, after, limit)) {
      if (row.data === null) {
        yield null;
        return;
      }
      yield {
        id: Number(row.id), roomId: String(row.room_id),
        ...(row.run_id ? {runId: String(row.run_id)} : {}),
        type: String(row.type), data: JSON.parse(String(row.data)) as unknown, createdAt: String(row.created_at),
      };
    }
  }
  cursor(): number { return Number(this.db.prepare('SELECT MAX(id) AS id FROM events').get()?.id ?? 0); }
  private releaseLock() { if (this.lockPath) { try { if (readFileSync(this.lockPath,'utf8') === String(process.pid)) unlinkSync(this.lockPath); } catch { /* Preserve foreign or inaccessible lock. */ } } }
  close() { this.events.removeAllListeners(); this.db.close(); this.releaseLock(); }
}
export class DomainError extends Error { constructor(readonly statusCode: number, message: string) { super(message); } }
