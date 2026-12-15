import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from 'jose';
import { z } from 'zod';
import { DomainError, Store } from './storage.js';
import { cleanupJob, enqueueDeviceCleanup } from './device-cleanup.js';
import {assertEnrollmentIdentityUnused,installationSlots,retireUnconsumedEnrollments} from './enrollment-state.js';

export interface AgencyIdentity { id: string; protocolVersion: 1; epoch: string; accountId: string; workspaceId: string; issuer: string; subject: string }
export interface DeviceGrant { id: string; clientId: string; epoch: string; state: 'active'|'revoked'; label: string; createdAt: string; revokedAt?: string; idpClientId?: string; idpCleanup?: 'pending'|'complete' }
export interface OidcOptions { issuer: string; audience: string; introspectionClientId: string; introspectionSecret: string; mfaAcr?: string; /** Only injected by isolated tests; never read from environment. */ testLoopback?: boolean }
export interface Principal { identity: AgencyIdentity; deviceId: string; claims: JWTPayload; token: string; freshUntil: number }
/** Internal ledger-derived target; never construct it from public setup/body
 * assertions. This proof path confers no ordinary API/device authority. */
export interface PendingOwnerTarget {identity:AgencyIdentity;enrollmentId:string;deviceId:string;clientId:string;idpClientId:string;profileHash:string}
export interface PendingOwnerProof {readonly purpose:'pending-enrollment'}
const identityKey='agency-security-v1';
const clientPattern=/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/;
const denied=()=>new DomainError(401,'Authentication required or session unavailable');
export const agencyIdentitySchema=z.object({id:z.uuid(),protocolVersion:z.literal(1),epoch:z.uuid(),accountId:z.uuid(),workspaceId:z.uuid(),issuer:z.url(),subject:z.string().min(1).max(256)}).strict();
const pendingTargetSchema=z.object({identity:agencyIdentitySchema,enrollmentId:z.uuid(),deviceId:z.uuid(),clientId:z.string().regex(clientPattern),idpClientId:z.uuid(),profileHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();

/** Local operator bootstrap is never an unauthenticated HTTP capability. */
export function bootstrapOwner(store:Store,raw:unknown):AgencyIdentity {
  const input=z.object({issuer:z.url(),subject:z.string().min(1).max(256)}).strict().parse(raw);
  if(store.get('settings',identityKey))throw new DomainError(409,'Owner is already bound; use the explicit recovery procedure');
  const identity:AgencyIdentity={id:randomUUID(),protocolVersion:1,epoch:randomUUID(),accountId:randomUUID(),workspaceId:randomUUID(),...input};
  return store.tx(()=>{store.put('settings',{id:identityKey,identity});store.event('security.owner_bootstrapped',{agencyId:identity.id,accountId:identity.accountId});return identity;});
}
export function agencyIdentity(store:Store):AgencyIdentity|undefined{return store.get<{identity:AgencyIdentity}>('settings',identityKey)?.identity;}
export function enrollOperatorDevice(store:Store,raw:unknown):DeviceGrant {
  const input=z.object({clientId:z.string().regex(clientPattern),label:z.string().trim().min(1).max(80),idpClientId:z.uuid().optional()}).strict().parse(raw);
  return store.tx(()=>{
  const identity=agencyIdentity(store);if(!identity)throw new DomainError(409,'Bootstrap the owner first');
  const slots=installationSlots(store);if(slots.active+slots.pending>=16)throw new DomainError(409,'Installation limit reached; retire an unused enrollment or installation');
  assertEnrollmentIdentityUnused(store,input.clientId,input.idpClientId);
  if(store.db.prepare('SELECT id FROM security_devices WHERE client_id=?').get(input.clientId))throw new DomainError(409,'Installation client ID has already been used');
  if(input.idpClientId&&store.db.prepare("SELECT id FROM security_devices WHERE json_extract(data,'$.idpClientId')=?").get(input.idpClientId))throw new DomainError(409,'Installation identity resource is already bound');
  const grant:DeviceGrant={id:randomUUID(),...input,epoch:identity.epoch,state:'active',createdAt:new Date().toISOString()};
  store.db.prepare('INSERT INTO security_devices(id,client_id,data) VALUES(?,?,?)').run(grant.id,grant.clientId,JSON.stringify(grant));store.event('security.device_enrolled',{deviceId:grant.id,clientId:grant.clientId});return grant;
  });
}
/** Trusted stopped-server operator only; a previously supplied provider UUID cannot be changed. */
export function bindOperatorDeviceClient(store:Store,raw:unknown):DeviceGrant {
  const input=z.object({deviceId:z.uuid(),idpClientId:z.uuid()}).strict().parse(raw);
  const identity=agencyIdentity(store);if(!identity)throw new DomainError(409,'Owner is not bound');
  return store.tx(()=>{
    const row=store.db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(input.deviceId);
    if(!row)throw new DomainError(404,'Device not found');const device=JSON.parse(String(row.data)) as DeviceGrant;
    if(device.id!==input.deviceId||row.client_id!==device.clientId)throw new DomainError(409,'Installation identity record is inconsistent');
    if(device.idpClientId&&device.idpClientId!==input.idpClientId)throw new DomainError(409,'Installation identity binding is immutable');
    assertEnrollmentIdentityUnused(store,device.clientId,input.idpClientId,device);
    if(store.db.prepare("SELECT id FROM security_devices WHERE json_extract(data,'$.idpClientId')=? AND id<>?").get(input.idpClientId,device.id))throw new DomainError(409,'Installation identity resource is already bound');
    device.idpClientId=input.idpClientId;store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify(device),device.id);
    if(device.state==='revoked')enqueueDeviceCleanup(store,device,identity);
    store.event('security.device_identity_bound',{deviceId:device.id});return device;
  });
}
/** Deliberate stopped-server retry; neither target binding nor phase is changed. */
export function retryOperatorDeviceCleanup(store:Store,raw:unknown) {
  const input=z.object({deviceId:z.uuid()}).strict().parse(raw),identity=agencyIdentity(store);
  if(!identity)throw new DomainError(409,'Owner is not bound');
  return store.tx(()=>{
    const job=cleanupJob(store,input.deviceId),row=store.db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(input.deviceId);
    const device=row?JSON.parse(String(row.data)) as DeviceGrant:undefined;
    if(!job||!device)throw new DomainError(404,'Installation cleanup not found');
    if(job.state==='complete')return {deviceId:device.id,state:job.state,phase:job.phase};
    if(device.id!==input.deviceId||device.state!=='revoked'||!device.idpClientId||device.idpClientId!==job.idpClientId||device.clientId!==job.clientId||row?.client_id!==job.clientId||device.epoch!==job.deviceEpoch||identity.id!==job.agencyId||identity.issuer!==job.issuer||identity.subject!==job.ownerSubject)
      throw new DomainError(409,'Resolve the immutable installation binding before retry');
    const next={...job,state:'pending' as const,attempts:0,nextAttemptAt:Date.now(),lastError:undefined,updatedAt:new Date().toISOString()};
    store.db.prepare('UPDATE security_cleanup SET data=? WHERE device_id=?').run(JSON.stringify(next),device.id);
    store.event('security.idp_cleanup_retry_requested',{deviceId:device.id,phase:job.phase,actor:'local_operator'});
    return {deviceId:device.id,state:next.state,phase:next.phase};
  });
}
export const epochResetGuardSchema = z.strictObject({
  expectedAgencyId: z.uuid(),
  expectedEpoch: z.uuid(),
  confirmRevokeAll: z.literal(true),
});
type EpochResetGuard = z.infer<typeof epochResetGuardSchema>;

// The guarded operator works only on a current, already-bound staged database.
export function inspectBoundSnapshot(db: DatabaseSync): AgencyIdentity {
  const migrations = db.prepare('SELECT version FROM migrations ORDER BY version LIMIT 7').all();
  if (migrations.length !== 6 || !migrations.every((row, index) => row.version === index + 1)) {
    throw new DomainError(409, 'Recovery requires the current database schema');
  }
  const row = db.prepare('SELECT data FROM settings WHERE id=?').get(identityKey);
  if (typeof row?.data !== 'string') throw new DomainError(409, 'Owner is not bound');
  const record = JSON.parse(row.data);
  const identity = agencyIdentitySchema.parse(record.identity);
  if (record.id !== identityKey) throw new DomainError(409, 'Invalid agency binding');
  return identity;
}

export function inspectEpochResetTarget(db: DatabaseSync, guard: EpochResetGuard): AgencyIdentity {
  const expected = epochResetGuardSchema.parse(guard);
  const identity = inspectBoundSnapshot(db);
  if (identity.id !== expected.expectedAgencyId || identity.epoch !== expected.expectedEpoch) {
    throw new DomainError(409, 'Staged agency or epoch differs from the recovery intent');
  }
  return identity;
}

export function resetSecurityEpoch(store:Store, guard?: EpochResetGuard):AgencyIdentity {
  return store.tx(()=>{
    const identity = guard === undefined ? agencyIdentity(store) : inspectEpochResetTarget(store.db, guard);
    if (!identity) throw new DomainError(409, 'Owner is not bound');
    const next={...identity,epoch:randomUUID()};store.put('settings',{id:identityKey,identity:next});
    retireUnconsumedEnrollments(store,'epoch_changed');
    for(const row of store.db.prepare('SELECT data FROM security_devices').all()){
      const device=JSON.parse(String(row.data)) as DeviceGrant;
      if(device.state==='active'){device.state='revoked';device.revokedAt=new Date().toISOString();device.idpCleanup='pending';}
      store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify(device),device.id);
      enqueueDeviceCleanup(store,device,identity);
    }
    // Only a guarded restore rewinds the agency. Ordinary grant rotation and
    // owner MFA recovery operate on the current state.
    if (guard !== undefined) store.interruptRestoredRuns();
    store.event('security.epoch_reset',{agencyId:identity.id,epoch:next.epoch});return next;
  });
}

/** The backend delegates cryptography/identity to JOSE + the configured Keycloak realm. */
export class AgencySecurity {
  readonly events=new EventEmitter();
  readonly issuer:string;
  private readonly keys:ReturnType<typeof createRemoteJWKSet>;
  readonly #pendingProofs=new WeakMap<object,{key:string;claims:JWTPayload;freshUntil:number}>();
  constructor(readonly store:Store,readonly options:OidcOptions){
    let origin:URL;try{origin=new URL(options.issuer);}catch{throw new Error('OIDC issuer must be a canonical trusted HTTPS realm URL');}
    if(origin.username||origin.password||origin.search||origin.hash||options.issuer.endsWith('/'))throw new Error('OIDC issuer must be a fixed canonical realm URL');
    if(origin.protocol!=='https:'&&!(options.testLoopback&&origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname)))throw new Error('OIDC issuer requires trusted HTTPS');
    if(!options.audience||!options.introspectionClientId||options.introspectionSecret.length<24)throw new Error('OIDC configuration is incomplete');
    this.issuer=origin.href;
    const identity=agencyIdentity(store);
    if(!identity||identity.issuer!==this.issuer)throw new Error('Bind the owner to this issuer with the stopped-server operator command first');
    this.keys=createRemoteJWKSet(new URL(`${this.issuer}/protocol/openid-connect/certs`),{timeoutDuration:3000,cacheMaxAge:600000,[customFetch]:(url,init)=>fetch(url,{...init,redirect:'error'})});
  }
  private grantByClient(clientId:string):DeviceGrant|undefined {
    const row=this.store.db.prepare('SELECT data FROM security_devices WHERE client_id=?').get(clientId);return row?JSON.parse(String(row.data)) as DeviceGrant:undefined;
  }
  private currentIdentity(snapshot:AgencyIdentity){
    const identity=agencyIdentity(this.store);
    if(!identity||identity.protocolVersion!==1||snapshot.protocolVersion!==1||identity.issuer!==this.issuer||(['id','epoch','accountId','workspaceId','issuer','subject'] as const).some(key=>identity[key]!==snapshot[key]))throw denied();
    return identity;
  }
  assertActive(principal:Principal){
    const identity=this.currentIdentity(principal.identity);const device=this.grantByClient(String(principal.claims.azp));
    if(identity.subject!==principal.claims.sub||!device||device.id!==principal.deviceId||device.state!=='active'||device.epoch!==identity.epoch||Number(principal.claims.exp)*1000<=Date.now())throw denied();
  }
  assertBinding(principal:Principal,headers:Record<string,unknown>){
    if(headers['x-polyloquy-agency']!==principal.identity.id||headers['x-polyloquy-epoch']!==principal.identity.epoch||headers['x-polyloquy-workspace']!==principal.identity.workspaceId)throw new DomainError(409,'Agency, restore epoch or workspace binding changed; pair and refresh authoritative state');
  }
  private async introspect(token:string,claims:JWTPayload):Promise<number>{
    const started=performance.now();
    try {
      const response=await fetch(`${this.issuer}/protocol/openid-connect/token/introspect`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),headers:{'content-type':'application/x-www-form-urlencoded','authorization':`Basic ${Buffer.from(`${encodeURIComponent(this.options.introspectionClientId)}:${encodeURIComponent(this.options.introspectionSecret)}`).toString('base64')}`},body:new URLSearchParams({token,token_type_hint:'access_token'})});
      if(!response.ok)throw denied();
      const reader=response.body?.getReader();if(!reader)throw denied();
      const chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>32768){await reader.cancel();throw denied();}chunks.push(part.value);}}finally{reader.releaseLock();}
      const value=JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string,unknown>;
      if(value.active!==true||value.sub!==claims.sub||value.client_id!==claims.azp||value.exp!==claims.exp)throw denied();
      if(performance.now()-started>=3000)throw denied();return started+5000;
    }catch{throw denied();}
  }
  private async verifyOwnerToken(authorization:unknown){
    if(typeof authorization!=='string'||authorization.length>16384||!/^Bearer [A-Za-z0-9_.-]+$/.test(authorization))throw denied();
    const token=authorization.slice(7);
    try {
      const {payload:claims,protectedHeader}=await jwtVerify(token,this.keys,{issuer:this.issuer,audience:this.options.audience,algorithms:['RS256'],requiredClaims:['iss','sub','aud','azp','iat','exp','jti','sid','typ','scope','acr','auth_time'],clockTolerance:0});
      const identity=agencyIdentity(this.store);const now=Math.floor(Date.now()/1000);
      if(claims.acr!==(this.options.mfaAcr??'2')||typeof claims.auth_time!=='number'||!Number.isInteger(claims.auth_time)||claims.auth_time<0||claims.auth_time>now)throw denied();
      if(protectedHeader.typ!=='JWT'||claims.typ!=='Bearer'||claims.sub!==identity?.subject||typeof claims.azp!=='string'||!clientPattern.test(claims.azp)||typeof claims.scope!=='string'||!claims.scope.split(' ').includes('polyloquy:owner')||typeof claims.iat!=='number'||typeof claims.exp!=='number'||!Number.isInteger(claims.iat)||!Number.isInteger(claims.exp)||claims.iat>now+5||claims.exp-claims.iat>300||claims.exp<=claims.iat||typeof claims.jti!=='string'||!claims.jti||typeof claims.sid!=='string'||!claims.sid||claims.act!==undefined||claims.may_act!==undefined)throw denied();
      if(!identity||identity.protocolVersion!==1||identity.issuer!==this.issuer)throw denied();
      return {identity,claims,token};
    }catch{throw denied();}
  }
  async authenticate(authorization:unknown):Promise<Principal>{
    try{
      const {identity,claims,token}=await this.verifyOwnerToken(authorization);
      const device=this.grantByClient(String(claims.azp));if(!device)throw denied();
      const principal:Principal={identity,deviceId:device.id,claims,token,freshUntil:0};this.assertActive(principal);
      principal.freshUntil=await this.introspect(token,claims);
      this.assertActive(principal); // Revocation/restore can happen while introspection is in flight.
      return principal;
    }catch{throw denied();}
  }
  async renew(principal:Principal){this.assertActive(principal);const freshUntil=await this.introspect(principal.token,principal.claims);this.assertActive(principal);principal.freshUntil=freshUntil;}
  canDeliver(principal:Principal){try{this.assertActive(principal);return performance.now()<principal.freshUntil;}catch{return false;}}
  private recentMfa(claims:JWTPayload){
    const time=claims.auth_time;const now=Math.floor(Date.now()/1000);
    if(claims.acr!==(this.options.mfaAcr??'2')||typeof time!=='number'||!Number.isInteger(time)||time<0||time>now||now-time>300)throw new DomainError(403,'Recent MFA reauthentication is required');
  }
  requireRecentMfa(principal:Principal){this.recentMfa(principal.claims);}
  private pendingKey(raw:PendingOwnerTarget){
    const target=pendingTargetSchema.parse(raw);this.currentIdentity(target.identity);
    return JSON.stringify([target.identity.protocolVersion,target.identity.id,target.identity.epoch,target.identity.accountId,target.identity.workspaceId,target.identity.issuer,target.identity.subject,target.enrollmentId,target.deviceId,target.clientId,target.idpClientId,target.profileHash]);
  }
  /** Genuine signed new-client proof plus live introspection, without creating
   * or temporarily admitting an active grant. The returned object is an opaque
   * process capability; no token or claims are exposed or persisted in it. */
  async authenticatePendingOwner(authorization:unknown,target:PendingOwnerTarget):Promise<PendingOwnerProof>{
    try{
      const key=this.pendingKey(target);
      if(this.grantByClient(target.clientId))throw denied();
      const {claims,token}=await this.verifyOwnerToken(authorization);
      if(claims.azp!==target.clientId||this.pendingKey(target)!==key)throw denied();
      this.recentMfa(claims);
      const freshUntil=await this.introspect(token,claims);
      if(this.pendingKey(target)!==key||this.grantByClient(target.clientId))throw denied();
      this.recentMfa(claims);
      const proof=Object.freeze({purpose:'pending-enrollment' as const});
      this.#pendingProofs.set(proof,{key,claims,freshUntil});
      this.assertPendingOwnerProof(proof,target);return proof;
    }catch{throw denied();}
  }
  assertPendingOwnerProof(proof:unknown,target:PendingOwnerTarget){
    try{
      const value=typeof proof==='object'&&proof!==null?this.#pendingProofs.get(proof):undefined;
      if(!value||value.key!==this.pendingKey(target)||this.grantByClient(target.clientId)||Number(value.claims.exp)*1000<=Date.now()||performance.now()>=value.freshUntil)throw denied();
      this.recentMfa(value.claims);
    }catch{throw denied();}
  }
  devices(){return {items:this.store.db.prepare("SELECT data FROM security_devices ORDER BY (json_extract(data,'$.state')='active') DESC,rowid DESC LIMIT 100").all().map(row=>{
    const {idpClientId:internalBinding,...device}=JSON.parse(String(row.data)) as DeviceGrant;void internalBinding;
    const cleanup=cleanupJob(this.store,device.id);
    return {...device,...(cleanup?{cleanupStatus:{state:cleanup.state,phase:cleanup.phase,attempts:cleanup.totalAttempts,nextAttemptAt:cleanup.nextAttemptAt,reason:cleanup.lastError}}:{})};
  }),limit:100,historyTruncated:Number(this.store.db.prepare('SELECT COUNT(*) AS count FROM security_devices').get()?.count)>100};}
  revoke(id:string,principal:Principal){
    this.assertActive(principal);const row=this.store.db.prepare('SELECT data FROM security_devices WHERE id=?').get(id);if(!row)throw new DomainError(404,'Device not found');const device=JSON.parse(String(row.data)) as DeviceGrant;
    if(device.state==='active'){
      this.store.tx(()=>{device.state='revoked';device.revokedAt=new Date().toISOString();device.idpCleanup='pending';this.store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify(device),id);enqueueDeviceCleanup(this.store,device,principal.identity);retireUnconsumedEnrollments(this.store,'actor_revoked',id);this.store.event('security.device_revoked',{deviceId:id,accountId:principal.identity.accountId,actorDeviceId:principal.deviceId,idpCleanup:'pending'});});
      this.events.emit('revoked',id);
    }else if(device.idpCleanup!=='complete')this.store.tx(()=>enqueueDeviceCleanup(this.store,device,principal.identity));
    return {revoked:true,idpCleanup:device.idpCleanup??'pending'};
  }
}
