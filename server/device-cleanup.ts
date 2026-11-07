import type { AgencyIdentity, DeviceGrant } from './security.js';
import { DomainError, Store } from './storage.js';
import { z } from 'zod';

export type CleanupPhase = 'verify_binding' | 'disable' | 'retire' | 'verify_absence' | 'complete';
export type CleanupReason = 'binding_required' | 'unverified_absence' | 'target_mismatch' | 'local_binding_changed' | 'permission_denied' | 'upstream_unavailable' | 'timeout' | 'invalid_response' | 'retirement_not_authorized';
export interface DeviceCleanup {
  deviceId: string; agencyId: string; issuer: string; ownerSubject: string; deviceEpoch: string;
  clientId: string; idpClientId?: string; phase: CleanupPhase; state: 'pending' | 'blocked' | 'complete';
  attempts: number; totalAttempts: number; nextAttemptAt: number; createdAt: string; updatedAt: string;
  bindingVerifiedAt?: string; lastError?: CleanupReason; completedAt?: string;
}
export interface RetirementTarget { issuer: string; clientId: string; idpClientId: string }
export interface IdentityClient { id: string; clientId: string; enabled: boolean }
export interface DeviceRetirementAdapter {
  readonly issuer: string;
  read(target: RetirementTarget, signal: AbortSignal): Promise<IdentityClient | undefined>;
  disable(target: RetirementTarget, signal: AbortSignal): Promise<void>;
  retire(target: RetirementTarget, signal: AbortSignal): Promise<void>;
}
export class CleanupFault extends Error {
  constructor(readonly reason: CleanupReason, readonly blocked = false) { super('Installation cleanup is incomplete'); }
}

export function cleanupJob(store: Store, deviceId: string): DeviceCleanup | undefined {
  const row = store.db.prepare('SELECT data FROM security_cleanup WHERE device_id=?').get(deviceId);
  return row ? JSON.parse(String(row.data)) as DeviceCleanup : undefined;
}
function putJob(store: Store, job: DeviceCleanup) {
  store.db.prepare('INSERT INTO security_cleanup(device_id,data) VALUES(?,?) ON CONFLICT(device_id) DO UPDATE SET data=excluded.data').run(job.deviceId, JSON.stringify(job));
}

/** Called inside the same transaction that commits the local grant tombstone. */
export function enqueueDeviceCleanup(store: Store, device: DeviceGrant, identity: AgencyIdentity): DeviceCleanup | undefined {
  if (device.state !== 'revoked') throw new DomainError(409, 'Only a revoked installation can be retired');
  const existing = cleanupJob(store, device.id);
  if (existing) {
    // A trusted operator may supply a previously missing binding. A verified target is immutable.
    if (!existing.idpClientId && device.idpClientId && existing.phase === 'verify_binding' && !existing.bindingVerifiedAt) {
      const next: DeviceCleanup = { ...existing, idpClientId: device.idpClientId, state: 'pending', attempts: 0, nextAttemptAt: Date.now(), updatedAt: new Date().toISOString(), lastError: undefined };
      putJob(store, next); return next;
    }
    return existing;
  }
  if (device.idpCleanup === 'complete') return undefined;
  const now = new Date().toISOString();
  const job: DeviceCleanup = { deviceId: device.id, agencyId: identity.id, issuer: identity.issuer, ownerSubject: identity.subject,
    deviceEpoch: device.epoch, clientId: device.clientId, idpClientId: device.idpClientId, phase: 'verify_binding', state: 'pending',
    attempts: 0, totalAttempts: 0, nextAttemptAt: Date.now(), createdAt: now, updatedAt: now };
  putJob(store, job); store.event('security.idp_cleanup_queued', { deviceId: device.id, clientId: device.clientId });
  return job;
}

/** Upgrade retained pending tombstones in bounded batches without making a network call. */
export function backfillDeviceCleanup(store: Store, identity: AgencyIdentity) {
  const rows = store.db.prepare("SELECT d.data FROM security_devices d LEFT JOIN security_cleanup c ON c.device_id=d.id WHERE c.device_id IS NULL AND json_extract(d.data,'$.state')='revoked' AND json_extract(d.data,'$.idpCleanup')='pending' ORDER BY d.rowid LIMIT 16").all();
  store.tx(() => { for (const row of rows) enqueueDeviceCleanup(store, JSON.parse(String(row.data)) as DeviceGrant, identity); });
}

/** One in-flight phase, durable before the next mutation, no authority restoration. */
export class DeviceCleanupWorker {
  private interval?: ReturnType<typeof setInterval>;
  private processing?: Promise<boolean>;
  private controller?: AbortController;
  private readonly unsettled = new Set<Promise<unknown>>();
  private stopped = false;
  constructor(readonly store: Store, readonly adapter: DeviceRetirementAdapter, private readonly identity: () => AgencyIdentity | undefined,
    private readonly now: () => number = Date.now) {}
  start() {
    if (this.interval || this.stopped) return;
    this.interval = setInterval(() => { void this.runOne().catch(() => {}); }, 1000); this.interval.unref();
    void this.runOne().catch(() => {});
  }
  runOne(): Promise<boolean> {
    if (this.stopped || this.processing || this.unsettled.size) return Promise.resolve(false);
    const work = Promise.resolve().then(() => this.processOne()); this.processing = work;
    void work.then(() => { if (this.processing === work) this.processing = undefined; }, () => { if (this.processing === work) this.processing = undefined; });
    return work;
  }
  async stop() {
    this.stopped = true; if (this.interval) clearInterval(this.interval); this.interval = undefined;
    this.controller?.abort(); await this.processing;
    return { pendingOperations: this.unsettled.size };
  }
  get unsettledOperations() { return this.unsettled.size; }
  private assertCurrent(job: DeviceCleanup) {
    if (this.stopped) throw new CleanupFault('upstream_unavailable');
    const identity = this.identity(), current = cleanupJob(this.store, job.deviceId);
    const row = this.store.db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(job.deviceId);
    const device = row ? JSON.parse(String(row.data)) as DeviceGrant : undefined;
    if (!identity || identity.id !== job.agencyId || identity.issuer !== job.issuer || identity.subject !== job.ownerSubject || this.adapter.issuer !== job.issuer ||
      !current || JSON.stringify(current)!==JSON.stringify(job) || current.state !== 'pending' ||
      !device || device.id !== job.deviceId || device.state !== 'revoked' || device.epoch !== job.deviceEpoch || device.clientId !== job.clientId || row?.client_id !== job.clientId || device.idpClientId !== job.idpClientId)
      throw new CleanupFault('local_binding_changed', true);
    return device;
  }
  private commit(job: DeviceCleanup, patch: Partial<DeviceCleanup>, event: string) {
    this.store.tx(() => {
      const device = this.assertCurrent(job);
      const next = { ...job, ...patch, updatedAt: new Date(this.now()).toISOString() }; putJob(this.store, next);
      if (next.state === 'complete') {
        device.idpCleanup = 'complete'; this.store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify(device), device.id);
      }
      this.store.event(event, { deviceId: job.deviceId, phase: next.phase, state: next.state, attempts: next.totalAttempts, ...(next.lastError ? { reason: next.lastError } : {}) });
    });
  }
  private advance(job: DeviceCleanup, phase: CleanupPhase, extra: Partial<DeviceCleanup> = {}) {
    this.commit(job, { ...extra, phase, attempts: 0, totalAttempts: Math.min(job.totalAttempts + 1, 1000000000), nextAttemptAt: this.now(), lastError: undefined,
      ...(phase === 'complete' ? { state: 'complete', completedAt: new Date(this.now()).toISOString() } : {}) }, phase === 'complete' ? 'security.idp_cleanup_completed' : 'security.idp_cleanup_progress');
  }
  private async bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
    // Retain ownership even if an injected adapter ignores abort. Do not dispatch another phase.
    this.unsettled.add(operation);
    void operation.then(() => this.unsettled.delete(operation), () => this.unsettled.delete(operation));
    let abort: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(new CleanupFault('timeout')); if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    });
    try { return await Promise.race([operation, interrupted]); }
    finally { if (abort) signal.removeEventListener('abort', abort); }
  }
  private async processOne(): Promise<boolean> {
    if (this.stopped) return false;
    const identity = this.identity(); if (!identity) return false; backfillDeviceCleanup(this.store, identity);
    const row = this.store.db.prepare("SELECT data FROM security_cleanup WHERE json_extract(data,'$.state')='pending' AND json_extract(data,'$.nextAttemptAt')<=? ORDER BY json_extract(data,'$.nextAttemptAt'),rowid LIMIT 1").get(this.now());
    if (!row) return false;
    const job = JSON.parse(String(row.data)) as DeviceCleanup;
    const controller = new AbortController(); this.controller = controller;
    const deadline = setTimeout(() => controller.abort(), 3000); deadline.unref();
    try {
      this.assertCurrent(job);
      if (!job.idpClientId) throw new CleanupFault('binding_required', true);
      if (!z.uuid().safeParse(job.deviceId).success || !z.uuid().safeParse(job.idpClientId).success || !/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/.test(job.clientId) ||
        !Number.isSafeInteger(job.attempts) || job.attempts<0 || job.attempts>1000000 || !Number.isSafeInteger(job.totalAttempts) || job.totalAttempts<0 || job.totalAttempts>1000000000)
        throw new CleanupFault('local_binding_changed',true);
      if (job.phase !== 'verify_binding' && !job.bindingVerifiedAt) throw new CleanupFault('local_binding_changed', true);
      const target: RetirementTarget = Object.freeze({ issuer: job.issuer, clientId: job.clientId, idpClientId: job.idpClientId });
      const read = async () => {
        this.assertCurrent(job);
        const value = await this.bounded(this.adapter.read(target, controller.signal), controller.signal); this.assertCurrent(job);
        if(value!==undefined){
          if(typeof value!=='object'||value===null||Array.isArray(value)||typeof value.enabled!=='boolean')throw new CleanupFault('invalid_response');
          if(value.id!==job.idpClientId||value.clientId!==job.clientId)throw new CleanupFault('target_mismatch',true);
        }
        return value;
      };
      const client = await read();
      if (job.phase === 'verify_binding') {
        if (client===undefined) throw new CleanupFault('unverified_absence', true);
        this.advance(job, 'disable', { bindingVerifiedAt: new Date(this.now()).toISOString() });
      } else if (job.phase === 'disable') {
        if (client===undefined) this.advance(job, 'retire');
        else {
          if (client.enabled) { this.assertCurrent(job); await this.bounded(this.adapter.disable(target, controller.signal), controller.signal); this.assertCurrent(job); }
          const after = await read(); if (after?.enabled) throw new CleanupFault('invalid_response');
          this.advance(job, 'retire');
        }
      } else if (job.phase === 'retire') {
        if (client?.enabled) this.advance(job, 'disable');
        else { if (client) { this.assertCurrent(job); await this.bounded(this.adapter.retire(target, controller.signal), controller.signal); this.assertCurrent(job); } this.advance(job, 'verify_absence'); }
      } else if (job.phase === 'verify_absence') {
        if (client) this.advance(job, client.enabled ? 'disable' : 'retire'); else this.advance(job, 'complete');
      } else throw new CleanupFault('local_binding_changed', true);
      return true;
    } catch (error) {
      if (this.stopped) return false;
      const fault = error instanceof CleanupFault ? error : new CleanupFault('upstream_unavailable');
      const attempts = Math.min(job.attempts + 1, 1000000), delay = Math.min(3600000, 5000 * 2 ** Math.min(attempts - 1, 10));
      // A changed authority/target is never overwritten with a stale result.
      try { this.commit(job, { state: fault.blocked ? 'blocked' : 'pending', attempts, totalAttempts: Math.min(job.totalAttempts + 1, 1000000000), nextAttemptAt: this.now() + delay, lastError: fault.reason }, 'security.idp_cleanup_incomplete'); }
      catch (failure) {
        if (!(failure instanceof CleanupFault)) throw failure;
        // Record a blocked attempt only if the queued snapshot itself is still current.
        const current=cleanupJob(this.store,job.deviceId);
        if(current&&JSON.stringify(current)===JSON.stringify(job))this.store.tx(()=>{
          putJob(this.store,{...job,state:'blocked',lastError:'local_binding_changed',updatedAt:new Date(this.now()).toISOString()});
          this.store.event('security.idp_cleanup_incomplete',{deviceId:job.deviceId,phase:job.phase,state:'blocked',reason:'local_binding_changed'});
        });
      }
      return true;
    } finally { clearTimeout(deadline); if (this.controller === controller) this.controller = undefined; }
  }
}
