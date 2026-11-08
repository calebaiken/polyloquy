// Approved E1 enrollment work in progress. This module is not imported by
// production startup. It creates no IdP resource; claim admission requires an
// opaque verified pending-owner proof and one atomic consume/grant transaction.
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {AgencySecurity,agencyIdentity,type Principal,type PendingOwnerTarget,type DeviceGrant} from './security.js';
import {DomainError,Store} from './storage.js';
import {validateEnrollmentClientReadback} from './enrollment-profile.js';
import {enrollmentLifetimeMs,enrollmentRecordSchema,installationSlots,readEnrollment,validateEnrollmentRedirect,type EnrollmentRecord} from './enrollment-state.js';
import type {AuditEvent} from '../shared/types.js';
export {enrollmentLifetimeMs,validateEnrollmentRedirect,type EnrollmentRecord} from './enrollment-state.js';

const inputSchema=z.object({requestKey:z.string().min(8).max(100),label:z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),platform:z.enum(['windows','ios']),redirectUri:z.string().min(1).max(512)}).strict();
export type EnrollmentInput=z.infer<typeof inputSchema>;
const claimSchema=z.object({enrollmentId:z.uuid(),ticket:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict();
export type EnrollmentClaimInput=z.infer<typeof claimSchema>;
export function parseEnrollmentClaim(raw:unknown):EnrollmentClaimInput{return claimSchema.parse(raw);}
export interface EnrollmentClaimContext {proofTarget:PendingOwnerTarget;client:Readonly<{issuer:string;enrollmentId:string;clientId:string;idpClientId:string;platform:'windows'|'ios';redirectUri:string}>}
export interface EnrollmentStatus {
 id:string;clientId:string;deviceId:string;label:string;platform:'windows'|'ios';
 state:EnrollmentRecord['state'];createdAt:number;expiresAt:number;deliveryAvailable:boolean;
}
const hash=(text:string)=>createHash('sha256').update(text,'utf8').digest('hex');
function exactHash(a:string,b:string){return a.length===64&&b.length===64&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));}

/** Durable reservation ledger, before the IdP coordinator and claim verifier.
 * All callers are internal trusted server code. Public request data never
 * becomes a Principal. Claim admission requires a genuine opaque owner proof
 * minted by AgencySecurity, never a structural Principal or asserted identity.
 */
export class EnrollmentLedger {
 private readonly deliverySecrets=new Map<string,string>();
 private closed=false;
 private readonly onEvent=(event:AuditEvent)=>{
  if(event.type!=='security.enrollment_retired'&&event.type!=='security.enrollment_consumed')return;
  const data=event.data;
  if(typeof data==='object'&&data!==null&&'enrollmentId' in data&&typeof data.enrollmentId==='string')this.deliverySecrets.delete(data.enrollmentId);
 };
 constructor(readonly store:Store,readonly security:AgencySecurity,private readonly clock=()=>Date.now()){
  if(security.store!==store)throw new Error('Enrollment authority and store must match');
  store.events.on('event',this.onEvent);
 }
 private now(){const value=this.clock();if(!Number.isSafeInteger(value)||value<0||value>Number.MAX_SAFE_INTEGER-enrollmentLifetimeMs)throw new DomainError(503,'Enrollment clock unavailable');return value;}
 private actor(principal:Principal){
  if(this.closed)throw new DomainError(503,'Enrollment component closed');
  this.security.assertActive(principal);this.security.requireRecentMfa(principal);
  const identity=agencyIdentity(this.store);
  if(!identity||identity.protocolVersion!==1||principal.identity.protocolVersion!==1||['id','epoch','accountId','workspaceId','issuer','subject'].some(key=>identity[key as keyof typeof identity]!==principal.identity[key as keyof typeof identity]))throw new DomainError(409,'Agency binding changed');
  return identity;
 }
 private read(id:string):EnrollmentRecord{
  return readEnrollment(this.store,id);
 }
 private write(record:EnrollmentRecord){enrollmentRecordSchema.parse(record);this.store.db.prepare('UPDATE security_enrollments SET data=? WHERE id=?').run(JSON.stringify(record),record.id);}
 private bound(principal:Principal,record:EnrollmentRecord){
  const identity=this.actor(principal);
  if(record.agencyId!==identity.id||record.epoch!==identity.epoch||record.accountId!==identity.accountId||record.workspaceId!==identity.workspaceId||record.issuer!==identity.issuer||record.ownerSubject!==identity.subject)throw new DomainError(409,'Enrollment belongs to an old agency binding');
  const now=this.now();if(now<record.createdAt||now>=record.expiresAt)throw new DomainError(409,'Enrollment expired or clock changed');
  return now;
 }
 private status(record:EnrollmentRecord):EnrollmentStatus{const now=this.now();return {id:record.id,clientId:record.clientId,deviceId:record.deviceId,label:record.label,platform:record.platform,state:record.state,createdAt:record.createdAt,expiresAt:record.expiresAt,deliveryAvailable:!this.closed&&now>=record.createdAt&&now<record.expiresAt&&this.deliverySecrets.has(record.id)&&record.state==='ready'};}
 reserve(principal:Principal,raw:unknown):{status:EnrollmentStatus;created:boolean}{
  const input=inputSchema.parse(raw);validateEnrollmentRedirect(input.platform,input.redirectUri);
  const delivery:{value?:{id:string;secret:string}}={};
  const result=this.store.tx(()=>{
   const identity=this.actor(principal),now=this.now();
   const fingerprint=hash(JSON.stringify({agencyId:identity.id,epoch:identity.epoch,accountId:identity.accountId,workspaceId:identity.workspaceId,actorDeviceId:principal.deviceId,label:input.label,platform:input.platform,redirectUri:input.redirectUri}));
   const prior=this.store.db.prepare('SELECT id FROM security_enrollments WHERE request_key=?').get(input.requestKey);
   if(prior){const record=this.read(String(prior.id));if(!exactHash(record.fingerprint,fingerprint))throw new DomainError(409,'Enrollment request key already has another intent');return {status:this.status(record),created:false};}
   const {active,pending}=installationSlots(this.store);
   if(active+pending>=16)throw new DomainError(409,'Installation limit reached; retire an unused enrollment or installation');
   const id=randomUUID(),clientId=`polyloquy-device-${randomUUID()}`,secret=randomBytes(32).toString('base64url');
   const record:EnrollmentRecord={id,requestKey:input.requestKey,fingerprint,clientId,deviceId:randomUUID(),actorDeviceId:principal.deviceId,label:input.label,platform:input.platform,redirectUri:input.redirectUri,agencyId:identity.id,epoch:identity.epoch,accountId:identity.accountId,workspaceId:identity.workspaceId,issuer:identity.issuer,ownerSubject:identity.subject,state:'reserved',createdAt:now,expiresAt:now+enrollmentLifetimeMs,secretHash:hash(secret)};
   this.store.db.prepare('INSERT INTO security_enrollments(id,request_key,client_id,data) VALUES(?,?,?,?)').run(id,input.requestKey,clientId,JSON.stringify(record));
   delivery.value={id,secret};
   this.store.event('security.enrollment_reserved',{enrollmentId:id,actorDeviceId:principal.deviceId});
   return {status:this.status(record),created:true};
  });
  // Commit observers can revoke the actor/reset the epoch before tx returns.
  // Never repopulate erased delivery material after that durable invalidation.
  if(delivery.value&&!this.closed){
   const record=this.read(delivery.value.id);this.bound(principal,record);
   if(record.state!=='reserved'||record.secretHash!==hash(delivery.value.secret))throw new DomainError(409,'Enrollment reservation invalidated');
   this.deliverySecrets.set(delivery.value.id,delivery.value.secret);
  }
  return result;
 }
 /** Persist intent before exactly one external create attempt. */
 beginProvision(principal:Principal,id:string){
  return this.store.tx(()=>{
   const record=this.read(id);this.bound(principal,record);
   if(record.actorDeviceId!==principal.deviceId||record.state!=='reserved')throw new DomainError(409,'Enrollment provisioning already attempted or owned by another operation');
   if(!this.deliverySecrets.has(id))throw new DomainError(409,'Invitation secret was lost; retire this enrollment and create a new one');
   record.state='provisioning';record.createOutstanding=true;this.write(record);this.store.event('security.enrollment_provisioning',{enrollmentId:id});
   return Object.freeze({enrollmentId:id,clientId:record.clientId,deviceId:record.deviceId,platform:record.platform,redirectUri:record.redirectUri,issuer:record.issuer});
  });
 }
 /** Fresh check after synchronous post-commit audit delivery, immediately
  * before the coordinator dispatches the original immutable create target.
  */
 assertProvisioning(principal:Principal,target:ReturnType<EnrollmentLedger['beginProvision']>){
  const record=this.read(target.enrollmentId);this.bound(principal,record);
  if(record.state!=='provisioning'||record.createOutstanding!==true||!this.deliverySecrets.has(record.id)||(['clientId','deviceId','platform','redirectUri','issuer'] as const).some(key=>record[key]!==target[key]))throw new DomainError(409,'Enrollment provisioning binding or state changed');
 }
 /** A settled adapter call is distinct from a confirmed provider outcome.
  * Terminal bookkeeping only: it cannot publish a ticket or admit a grant.
  * The coordinator invokes this only when its original call actually settles.
  */
 noteCreateSettled(id:string){
  this.store.tx(()=>{const record=this.read(id);if(record.createOutstanding!==false&&record.state!=='reserved'){record.createOutstanding=false;this.write(record);this.store.event('security.enrollment_create_settled',{enrollmentId:id});}});
 }
 hasOutstandingCreates(){
  return Number(this.store.db.prepare("SELECT COUNT(*) AS n FROM security_enrollments WHERE json_extract(data,'$.createOutstanding')=1 OR (json_type(data,'$.createOutstanding') IS NULL AND json_extract(data,'$.state') IN ('provisioning','uncertain'))").get()?.n)>0;
 }
 markUncertain(id:string){
  return this.store.tx(()=>{const record=this.read(id);if(record.state==='provisioning'||record.state==='ready'){record.state='uncertain';record.reason='provision_outcome_uncertain';this.write(record);this.deliverySecrets.delete(id);this.store.event('security.enrollment_uncertain',{enrollmentId:id});}return this.status(record);});
 }
 /** Internal coordinator only, after exact provider-profile readback. */
 recordReady(principal:Principal,id:string,readback:unknown){
  return this.store.tx(()=>{
   const record=this.read(id);this.bound(principal,record);
   if(record.actorDeviceId!==principal.deviceId||record.state!=='provisioning'||!this.deliverySecrets.has(id))throw new DomainError(409,'Enrollment cannot become ready');
   const verified=validateEnrollmentClientReadback(record,readback),idpClientId=verified.id;
   if(this.store.db.prepare("SELECT id FROM security_enrollments WHERE json_extract(data,'$.idpClientId')=? AND id<>?").get(idpClientId,id)||this.store.db.prepare("SELECT id FROM security_devices WHERE json_extract(data,'$.idpClientId')=? OR client_id=?").get(idpClientId,record.clientId))throw new DomainError(409,'Installation resource has already been used');
   record.idpClientId=idpClientId;record.profileHash=verified.fingerprint;record.state='ready';record.createOutstanding=false;this.write(record);this.store.event('security.enrollment_ready',{enrollmentId:id});return this.status(record);
  });
 }
 /** At-most-once owner delivery; restart/lost response requires a new invite. */
 takeDelivery(principal:Principal,id:string){
  const record=this.read(id);this.bound(principal,record);
  if(record.actorDeviceId!==principal.deviceId||record.state!=='ready')throw new DomainError(409,'Enrollment is not ready');
  const secret=this.deliverySecrets.get(id);if(!secret)throw new DomainError(409,'Invitation code cannot be recovered; retire it and create a new enrollment');
  this.deliverySecrets.delete(id);return {enrollmentId:id,ticket:secret,expiresAt:record.expiresAt};
 }
 private pendingClaim(raw:unknown){
  if(this.closed)throw new DomainError(503,'Enrollment component closed');
  const input=claimSchema.parse(raw),record=this.read(input.enrollmentId),identity=agencyIdentity(this.store),now=this.now();
  if(!identity||identity.protocolVersion!==1||record.state!=='ready'||record.createOutstanding!==false||!record.secretHash||!exactHash(record.secretHash,hash(input.ticket))||!record.idpClientId||!record.profileHash||now<record.createdAt||now>=record.expiresAt||record.agencyId!==identity.id||record.epoch!==identity.epoch||record.accountId!==identity.accountId||record.workspaceId!==identity.workspaceId||record.issuer!==identity.issuer||record.ownerSubject!==identity.subject)throw new DomainError(409,'Enrollment invitation unavailable');
  const actorRow=this.store.db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(record.actorDeviceId);
  const actor=actorRow?JSON.parse(String(actorRow.data)) as DeviceGrant:undefined;
  if(!actor||actor.id!==record.actorDeviceId||actor.clientId!==actorRow?.client_id||actor.state!=='active'||actor.epoch!==identity.epoch)throw new DomainError(409,'Enrollment invitation unavailable');
  const proofTarget:PendingOwnerTarget=Object.freeze({identity:Object.freeze({...identity}),enrollmentId:record.id,deviceId:record.deviceId,clientId:record.clientId,idpClientId:record.idpClientId,profileHash:record.profileHash});
  const context:EnrollmentClaimContext=Object.freeze({proofTarget,client:Object.freeze({issuer:record.issuer,enrollmentId:record.id,clientId:record.clientId,idpClientId:record.idpClientId,platform:record.platform,redirectUri:record.redirectUri})});
  return {record,context,now};
 }
 claimContext(raw:unknown):EnrollmentClaimContext{return this.pendingClaim(raw).context;}
 beginClaimAttempt(raw:unknown):EnrollmentClaimContext{
  return this.store.tx(()=>{const {record,context}=this.pendingClaim(raw);if((record.claimAttempts??0)>=8)throw new DomainError(429,'Enrollment proof attempt limit reached');record.claimAttempts=(record.claimAttempts??0)+1;this.write(record);this.store.event('security.enrollment_claim_attempt',{enrollmentId:record.id});return context;});
 }
 private sameClaimContext(a:EnrollmentClaimContext,b:EnrollmentClaimContext){
  const aa=a.proofTarget,bb=b.proofTarget;
  return (['enrollmentId','deviceId','clientId','idpClientId','profileHash'] as const).every(key=>aa[key]===bb[key])&&(['id','protocolVersion','epoch','accountId','workspaceId','issuer','subject'] as const).every(key=>aa.identity[key]===bb.identity[key])&&(['issuer','enrollmentId','clientId','idpClientId','platform','redirectUri'] as const).every(key=>a.client[key]===b.client[key]);
 }
 assertClaimContext(raw:unknown,expected:EnrollmentClaimContext):EnrollmentClaimContext{
  const {context}=this.pendingClaim(raw);if(!this.sameClaimContext(context,expected))throw new DomainError(409,'Enrollment installation binding changed');return context;
 }
 validateClaimProfile(raw:unknown,expected:EnrollmentClaimContext,readback:unknown):EnrollmentClaimContext{
  const context=this.assertClaimContext(raw,expected);
  const verified=validateEnrollmentClientReadback(context.client,readback);
  if(!this.sameClaimContext(context,expected)||verified.id!==context.proofTarget.idpClientId||verified.fingerprint!==context.proofTarget.profileHash)throw new DomainError(409,'Enrollment installation binding changed');
  return context;
 }
 consumeClaim(raw:unknown,expected:EnrollmentClaimContext,readback:unknown,proof:unknown){
  const input=claimSchema.parse(raw);
  try{return this.store.tx(()=>{
   const {record}=this.pendingClaim(input),context=this.validateClaimProfile(input,expected,readback);
   if((record.claimAttempts??0)<1)throw new DomainError(409,'Enrollment proof attempt unavailable');
   const {active,pending}=installationSlots(this.store);
   if(active>=16||active+pending>16)throw new DomainError(409,'Installation limit reached');
   if(this.store.db.prepare("SELECT id FROM security_devices WHERE id=? OR client_id=? OR json_extract(data,'$.idpClientId')=?").get(record.deviceId,record.clientId,record.idpClientId!))throw new DomainError(409,'Installation identity has already been used');
   const now=this.now();if(now<record.createdAt||now>=record.expiresAt)throw new DomainError(409,'Enrollment invitation unavailable');
   this.security.assertPendingOwnerProof(proof,context.proofTarget);
   const grant:DeviceGrant={id:record.deviceId,clientId:record.clientId,idpClientId:record.idpClientId!,epoch:record.epoch,state:'active',label:record.label,createdAt:new Date(now).toISOString()};
   this.store.db.prepare('INSERT INTO security_devices(id,client_id,data) VALUES(?,?,?)').run(grant.id,grant.clientId,JSON.stringify(grant));
   record.state='consumed';record.consumedAt=now;delete record.secretHash;this.write(record);
   this.store.event('security.enrollment_consumed',{enrollmentId:record.id,deviceId:grant.id,actorDeviceId:record.actorDeviceId});
   return {enrollmentId:record.id,deviceId:grant.id,clientId:grant.clientId,state:'active' as const};
  });}finally{this.deliverySecrets.delete(input.enrollmentId);}
 }
 retire(principal:Principal,id:string){
  return this.store.tx(()=>{const record=this.read(id);const identity=this.actor(principal);if(record.agencyId!==identity.id||record.accountId!==identity.accountId||record.workspaceId!==identity.workspaceId||record.issuer!==identity.issuer||record.ownerSubject!==identity.subject)throw new DomainError(409,'Enrollment belongs to another agency');if(record.state==='consumed')throw new DomainError(409,'Enrollment already activated; revoke the installation instead');if(record.state!=='retired'){record.state='retired';record.reason='operator_retired';delete record.secretHash;this.write(record);this.store.event('security.enrollment_retired',{enrollmentId:id,actorDeviceId:principal.deviceId});}return this.status(record);});
 }
 inspect(principal:Principal,id:string){this.actor(principal);return this.status(this.read(id));}
 close(){this.closed=true;this.store.events.off('event',this.onEvent);this.deliverySecrets.clear();}
}
