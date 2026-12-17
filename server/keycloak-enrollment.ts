// Opt-in, fixed-realm registration administration. Main never constructs this
// adapter or loads its credentials. Provider permission tests remain mandatory.
import {z} from 'zod';
import type {EnrollmentProvisionAdapter,EnrollmentProvisionTarget} from './enrollment-coordinator.js';
import type {EnrollmentProfileReader} from './enrollment-claim.js';
import type {EnrollmentClaimContext} from './enrollment.js';
import {readEnrollment,type EnrollmentRecord} from './enrollment-state.js';
import {enrollmentClientProfile,validateEnrollmentClientReadback} from './enrollment-profile.js';
import {agencyIdentity,type DeviceGrant} from './security.js';
import {DomainError,type Store} from './storage.js';
import {RegistrationCredentialVault,checkedRegistrationTarget,registrationToken,sameRegistrationTarget,type RegistrationCustody,type RegistrationTarget,type RegistrationCredentialRecord} from './enrollment-vault.js';
import type {AgencySecurity} from './security.js';
import type {OwnedEnrollmentAdapters,EnrollmentFactoryContext} from './app.js';

const unavailable=()=>new DomainError(503,'Enrollment administration unavailable; inspect the existing operation');
type ProfileTarget=EnrollmentClaimContext['client'];
interface Operation {controller:AbortController;signal:AbortSignal;release:()=>void}
export interface KeycloakEnrollmentOptions {
 issuer:string;clientId:string;secret:string;store:Store;custody:RegistrationCustody;
 /** Trusted test fixture injection only; no environment or request-body knob. */
 testLoopback?:boolean;fetch?:typeof fetch;
 /** Direct deletion of known unconsumed orphans is a separate explicit choice. */
 allowPendingRetirement?:boolean;
 /** Keycloak 26.8.2 resets the approved offline revocation flag on native create.
  * Opt in only for that pinned deployment. Never used on existing grants. */
 enforceNativeRevocationOnCreate?:boolean;
}

export class KeycloakEnrollmentAdmin implements EnrollmentProvisionAdapter,EnrollmentProfileReader {
 readonly issuer:string;
 readonly #enforceNativeRevocation:boolean;
 readonly #base:string;readonly #clientId:string;readonly #secret:string;readonly #store:Store;readonly #custody:RegistrationCustody;readonly #fetch:typeof fetch;readonly #retirement:boolean;
 readonly #operations=new Set<Operation>();readonly #idleWaiters=new Set<()=>void>();#closed=false;#creating=false;#reading=0;#retiring=false;
 constructor(options:KeycloakEnrollmentOptions){
  this.#enforceNativeRevocation=options.enforceNativeRevocationOnCreate===true;
  let issuer:URL;try{issuer=new URL(options.issuer);}catch{throw unavailable();}
  const match=issuer.pathname.match(/^((?:\/[A-Za-z0-9_-]+)*)\/realms\/([A-Za-z0-9][A-Za-z0-9_.-]{0,79})$/);
  if(issuer.href!==options.issuer||issuer.username||issuer.password||issuer.search||issuer.hash||!match||match[2]!.toLowerCase()==='master'||(issuer.protocol!=='https:'&&!(options.testLoopback===true&&issuer.protocol==='http:'&&issuer.hostname==='127.0.0.1'&&issuer.port)))throw unavailable();
  if(!/^polyloquy-enrollment-[A-Za-z0-9_-]{16,80}$/.test(options.clientId)||!/^[\x21-\x7e]{24,1024}$/.test(options.secret)||agencyIdentity(options.store)?.issuer!==options.issuer)throw unavailable();
  this.issuer=options.issuer;this.#base=options.issuer+'/clients-registrations/default';this.#clientId=options.clientId;this.#secret=options.secret;this.#store=options.store;this.#custody=options.custody;this.#fetch=options.fetch??fetch;this.#retirement=options.allowPendingRetirement===true;Object.freeze(this);
 }
 #active(signal:AbortSignal){if(this.#closed||signal.aborted)throw unavailable();}
 #enter(external:AbortSignal):Operation {
  this.#active(external);if(this.#operations.size>=6)throw unavailable();
  const controller=new AbortController(),release=this.#custody.acquire();
  const operation={controller,release,signal:AbortSignal.any([external,controller.signal,AbortSignal.timeout(2500)])};this.#operations.add(operation);return operation;
 }
 #leave(operation:Operation){operation.release();this.#operations.delete(operation);if(this.#operations.size===0){for(const resolve of this.#idleWaiters)resolve();this.#idleWaiters.clear();}}
 #record(target:RegistrationTarget,phase:'provisioning'|'ready'|'retired'):EnrollmentRecord {
  const record=readEnrollment(this.#store,target.enrollmentId),identity=agencyIdentity(this.#store);
  if(!identity||identity.protocolVersion!==1||target.issuer!==this.issuer||record.state!==phase||record.agencyId!==identity.id||record.accountId!==identity.accountId||record.workspaceId!==identity.workspaceId||record.ownerSubject!==identity.subject||record.issuer!==identity.issuer||!sameRegistrationTarget(target,{issuer:record.issuer,enrollmentId:record.id,deviceId:record.deviceId,clientId:record.clientId,platform:record.platform,redirectUri:record.redirectUri}))throw unavailable();
  if(phase!=='retired'&&record.epoch!==identity.epoch||phase==='provisioning'&&record.createOutstanding!==true||phase!=='provisioning'&&record.createOutstanding!==false)throw unavailable();
  if(phase==='provisioning'){
   const row=this.#store.db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(record.actorDeviceId),actor=row?JSON.parse(String(row.data)) as DeviceGrant:undefined;
   if(!actor||actor.id!==record.actorDeviceId||actor.clientId!==row?.client_id||actor.state!=='active'||actor.epoch!==identity.epoch)throw unavailable();
  }
  return record;
 }
 #known(entry:RegistrationCredentialRecord,target:RegistrationTarget,id?:string){
  if(!sameRegistrationTarget(entry.target,target)||!entry.registrationToken||entry.observedClientId!==target.clientId||!z.uuid().safeParse(entry.observedId).success||id!==undefined&&entry.observedId!==id)throw unavailable();
  return {id:entry.observedId!,token:entry.registrationToken};
 }
 #publicClientUrl(target:RegistrationTarget){if(target.issuer!==this.issuer)throw unavailable();return this.#base+'/'+encodeURIComponent(target.clientId);}
 async #request(url:string,init:RequestInit,status:number,signal:AbortSignal,retainCreateResponse=false){
  this.#active(signal);
  const response=await this.#fetch(url,{...init,redirect:'error',signal});
  if(response.status!==status){void response.body?.cancel().catch(()=>{});throw unavailable();}
  if(status===204){void response.body?.cancel().catch(()=>{});this.#active(signal);return {value:undefined,location:response.headers.get('location')};}
  const reader=response.body?.getReader();if(!reader)throw unavailable();const parts:Uint8Array[]=[];let bytes=0;
  try{for(;;){if(!retainCreateResponse)this.#active(signal);const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>65536)throw unavailable();parts.push(part.value);}}
  finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
  // An ignored-abort create response is still captured by the caller before it
  // checks authority again. Body data are never included in diagnostic errors.
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
  if(typeof value!=='object'||value===null||Array.isArray(value))throw unavailable();
  return {value:value as Record<string,unknown>,location:response.headers.get('location')};
 }
 async #creatorToken(signal:AbortSignal){
  const response=await this.#request(this.issuer+'/protocol/openid-connect/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',authorization:'Basic '+Buffer.from(encodeURIComponent(this.#clientId)+':'+encodeURIComponent(this.#secret)).toString('base64')},body:new URLSearchParams({grant_type:'client_credentials'})},200,signal),value=response.value;
  if(!value||value.token_type!=='Bearer'||typeof value.expires_in!=='number'||value.expires_in<=0||value.expires_in>300||value.refresh_token!==undefined||value.id_token!==undefined||typeof value.scope!=='string'||!value.scope.split(' ').includes('kc-admin-api')||value.scope.split(' ').some(scope=>['polyloquy:owner','offline_access'].includes(scope)))throw unavailable();
  return registrationToken(value.access_token);
 }
 async #readKnown(target:RegistrationTarget,id:string,signal:AbortSignal,validateProfile:boolean){
  const known=this.#known(this.#custody.read(target.enrollmentId),target,id);
  const response=await this.#request(this.#publicClientUrl(target),{headers:{authorization:'Bearer '+known.token}},200,signal),value=response.value!;
  if(value.id!==id||value.clientId!==target.clientId||typeof value.enabled!=='boolean')throw unavailable();
  // Default-provider GET can refresh the RAT signature after a signing-key
  // change. Persist it before publishing a profile; never expose it to claim.
  this.#custody.replaceSignature(target.enrollmentId,known.token,registrationToken(value.registrationAccessToken));
  const {registrationAccessToken:omitted,...profile}=value;void omitted;
  if(validateProfile)validateEnrollmentClientReadback(target,profile);
  this.#active(signal);return profile;
 }
 // Keycloak's OIDCLoginProtocolFactory.setupClientDefaults sets this flag
 // false when no backchannel URL exists. Native clients have no such endpoint.
 // One bound update may enforce the original profile during creation only.
 async #confirmCreated(target:RegistrationTarget,id:string,signal:AbortSignal){
  const first=await this.#readKnown(target,id,signal,false);
  const attributes=z.record(z.string(),z.unknown()).parse(first.attributes);
  const flag='backchannel.logout.revoke.offline.tokens';
  if(!this.#enforceNativeRevocation||attributes[flag]!=='false'){
   validateEnrollmentClientReadback(target,first);
   return first;
  }
  if(attributes['backchannel.logout.url']!=null||first.adminUrl||first.managementUrl)throw unavailable();
  // This comparison is only a precondition for the PUT. Neither this object
  // nor the PUT response may serve as the verified enrollment profile.
  validateEnrollmentClientReadback(target,{...first,attributes:{...attributes,[flag]:'true'}});
  this.#active(signal);
  this.#record(target,'provisioning');
  const known=this.#known(this.#custody.read(target.enrollmentId),target,id);
  const url=this.#publicClientUrl(target);
  const response=await this.#request(url,{
   method:'PUT',headers:{authorization:'Bearer '+known.token,'content-type':'application/json'},
   body:JSON.stringify(enrollmentClientProfile(target)),
  },200,signal,true);
  const value=response.value!;
  if(value.id!==id||value.clientId!==target.clientId)throw unavailable();
  // Preserve a rotated credential for operator recovery even if the local
  // operation was cancelled before the provider finished the write.
  this.#custody.replaceSignature(target.enrollmentId,known.token,registrationToken(value.registrationAccessToken));
  this.#active(signal);
  this.#record(target,'provisioning');
  return this.#readKnown(target,id,signal,true);
 }
 async create(raw:EnrollmentProvisionTarget,external:AbortSignal):Promise<unknown>{
  const target=checkedRegistrationTarget(raw);if(this.#creating)throw unavailable();const operation=this.#enter(external);this.#creating=true;let begun=false;
  try{
   this.#record(target,'provisioning');this.#custody.begin(target);begun=true;
   const token=await this.#creatorToken(operation.signal);this.#active(operation.signal);this.#record(target,'provisioning');
   const response=await this.#request(this.#base,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(enrollmentClientProfile(target))},201,operation.signal,true);
   this.#custody.capture(target,response.value);
   this.#active(operation.signal);this.#record(target,'provisioning');
   if(response.location!==null&&response.location!==this.#publicClientUrl(target))throw unavailable();
   const known=this.#known(this.#custody.read(target.enrollmentId),target);
   const profile=await this.#confirmCreated(target,known.id,operation.signal);
   this.#record(target,'provisioning');return profile;
  }catch{if(begun){try{this.#custody.uncertain(target);}catch{}}throw unavailable();}
  finally{this.#creating=false;this.#leave(operation);}
 }
 async read(raw:ProfileTarget,external:AbortSignal):Promise<unknown>{
  if(this.#reading>=4)throw unavailable();const operation=this.#enter(external);this.#reading++;
  try{
   const parsed=z.object({issuer:z.string(),enrollmentId:z.uuid(),clientId:z.string(),idpClientId:z.uuid(),platform:z.enum(['windows','ios']),redirectUri:z.string()}).strict().parse(raw);
   const entry=this.#custody.read(parsed.enrollmentId),target=entry.target;
   if((['issuer','enrollmentId','clientId','platform','redirectUri'] as const).some(key=>parsed[key]!==target[key]))throw unavailable();
   const record=this.#record(target,'ready');if(record.idpClientId!==parsed.idpClientId)throw unavailable();
   const profile=await this.#readKnown(target,parsed.idpClientId,operation.signal,true);this.#record(target,'ready');return profile;
  }catch{throw unavailable();}finally{this.#reading--;this.#leave(operation);}
 }
 /** Pending-orphan cleanup only. An acknowledgement is deliberately distinct
  * from independently verified provider/session absence. No HTTP route calls it. */
 async retireUnconsumed(enrollmentId:string,external:AbortSignal){
  if(!this.#retirement||this.#retiring)throw unavailable();const operation=this.#enter(external);this.#retiring=true;
  try{
   z.uuid().parse(enrollmentId);const entry=this.#custody.read(enrollmentId),target=entry.target,known=this.#known(entry,target);
   const check=()=>{
    const record=this.#record(target,'retired');
    if(record.idpClientId!==undefined&&record.idpClientId!==known.id||this.#store.db.prepare("SELECT id FROM security_devices WHERE id=? OR client_id=? OR json_extract(data,'$.idpClientId')=?").get(target.deviceId,target.clientId,known.id))throw unavailable();
   };
   check();const profile=await this.#readKnown(target,known.id,operation.signal,false);check();if(profile.enabled!==true)throw unavailable();
   const token=this.#known(this.#custody.read(enrollmentId),target,known.id).token;
   this.#custody.requestCleanup(enrollmentId,token);this.#active(operation.signal);check();
   await this.#request(this.#publicClientUrl(target),{method:'DELETE',headers:{authorization:'Bearer '+token}},204,operation.signal);
   check();this.#custody.acknowledgeDelete(enrollmentId);
   return Object.freeze({enrollmentId,state:'delete_acknowledged' as const,absenceVerified:false as const});
  }catch{throw unavailable();}finally{this.#retiring=false;this.#leave(operation);}
 }
 close(){this.#closed=true;for(const operation of this.#operations)operation.controller.abort();return {pendingOperations:this.#operations.size};}
 get pendingOperations(){return this.#operations.size;}
 whenIdle(){return this.#operations.size===0?Promise.resolve():new Promise<void>(resolve=>{this.#idleWaiters.add(resolve);});}
}

/** Acquire protected custody before returning application-owned adapters. No
 * environment parsing or credential acquisition is provided by this helper. */
export async function openKeycloakEnrollmentAdapters(security:AgencySecurity,options:Omit<KeycloakEnrollmentOptions,'store'|'custody'>&{credentialDirectory:string},context:EnrollmentFactoryContext):Promise<OwnedEnrollmentAdapters>{
 if(options.issuer!==security.issuer)throw unavailable();
 const directory=context.privateDirectory(options.credentialDirectory);
 const custody=await RegistrationCredentialVault.open({directory,issuer:options.issuer});
 try{
  const admin=new KeycloakEnrollmentAdmin({...options,store:security.store,custody});let deferred=false;
  return {provision:admin,profiles:admin,privateDirectories:[directory],close:()=>{
   const result=admin.close();
   // The shutdown receipt remains unsettled while an ignored-abort operation
   // retains custody. A late result can still be saved before deferred close.
   if(result.pendingOperations===0)custody.close();
   else if(!deferred){deferred=true;void admin.whenIdle().then(()=>custody.close()).catch(()=>{});}
   return result;
  }};
 }catch{custody.close();throw unavailable();}
}
