// Approved E1 claim domain. HTTP wiring requires trusted fixed-issuer adapters;
// actual administration/native onboarding remain separate integration gates.
import {performance} from 'node:perf_hooks';
import {EnrollmentLedger,parseEnrollmentClaim,type EnrollmentClaimContext,type EnrollmentClaimInput} from './enrollment.js';
import {DomainError,type Store} from './storage.js';
import type {Principal} from './security.js';
export interface EnrollmentProfileReader {
 readonly issuer:string;
 /** Trusted fixed-realm exact UUID readback; no caller-provided URL/profile. */
 read(target:EnrollmentClaimContext['client'],signal:AbortSignal):Promise<unknown>;
}
interface ClaimOperation {controller:AbortController;readSettled:boolean;finished:boolean;cancel:()=>void}
const owners=new WeakMap<Store,EnrollmentClaimCoordinator>();
const readDeadlineMs=3000,maxClaims=4;
export class EnrollmentClaimCoordinator {
 private closed=false;
 private readonly active=new Set<ClaimOperation>();
 readonly #receipts=new WeakMap<object,Principal>();
 constructor(readonly ledger:EnrollmentLedger,private readonly reader:EnrollmentProfileReader){
  if(reader.issuer!==ledger.security.issuer)throw new DomainError(503,'Enrollment profile binding unavailable');
  if(owners.has(ledger.store))throw new DomainError(503,'Enrollment claim coordinator already owns this store');
  owners.set(ledger.store,this);
 }
 private open(){if(this.closed)throw new DomainError(503,'Enrollment claim component closed');}
 private release(operation:ClaimOperation){
  if(operation.finished&&operation.readSettled)this.active.delete(operation);
  if(this.closed&&this.active.size===0&&owners.get(this.ledger.store)===this)owners.delete(this.ledger.store);
 }
 private binding(context:EnrollmentClaimContext,headers:Record<string,unknown>){
  const identity=context.proofTarget.identity;
  if(headers['x-polyloquy-agency']!==identity.id||headers['x-polyloquy-epoch']!==identity.epoch||headers['x-polyloquy-workspace']!==identity.workspaceId)throw new DomainError(409,'Enrollment agency binding changed');
 }
 private current(input:EnrollmentClaimInput,expected:EnrollmentClaimContext,headers:Record<string,unknown>){
  this.open();const context=this.ledger.assertClaimContext(input,expected);this.binding(context,headers);return context;
 }
 async claim(authorization:unknown,headers:Record<string,unknown>,raw:unknown){
  this.open();if(this.active.size>=maxClaims)throw new DomainError(429,'Enrollment claim limit reached');
  const controller=new AbortController();let cancel=()=>{};
  const interrupted=new Promise<never>((_,reject)=>{cancel=()=>reject(new DomainError(503,'Enrollment claim component closed'));});
  // Attach a rejection consumer before any path that might close synchronously.
  void interrupted.catch(()=>{});
  const operation:ClaimOperation={controller,readSettled:true,finished:false,cancel};this.active.add(operation);
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const input=parseEnrollmentClaim(raw),initial=this.ledger.claimContext(input);this.binding(initial,headers);
   this.ledger.beginClaimAttempt(input);
   let context=this.current(input,initial,headers);
   // Reject wrong owner/client/type/scope/signature/MFA before admin readback.
   // This confers no active grant and cannot pass ordinary API authentication.
   await this.ledger.security.authenticatePendingOwner(authorization,context.proofTarget);
   context=this.current(input,initial,headers);
   operation.readSettled=false;
   const started=performance.now();
   const work=(async()=>{this.current(input,initial,headers);return this.reader.read(context.client,controller.signal);})();
   const observed=work.then(value=>{operation.readSettled=true;this.release(operation);return value;},()=>{operation.readSettled=true;this.release(operation);throw new DomainError(503,'Enrollment profile readback unavailable');});
   const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new DomainError(503,'Enrollment profile readback unavailable'));},readDeadlineMs);});
   const readback=await Promise.race([observed,deadline,interrupted]);
   if(timer!==undefined){clearTimeout(timer);timer=undefined;}
   if(performance.now()-started>=readDeadlineMs)throw new DomainError(503,'Enrollment profile readback unavailable');
   context=this.ledger.validateClaimProfile(input,this.current(input,initial,headers),readback);
   // A second verification/introspection keeps human MFA and IdP state fresh
   // after profile I/O. Only the internal opaque proof reaches the transaction.
   const proof=await this.ledger.security.authenticatePendingOwner(authorization,context.proofTarget);
   context=this.current(input,initial,headers);
   const result=this.ledger.consumeClaim(input,context,readback,proof);
   // A consumed invitation never returns to ready after an uncertain response.
   // Postcommit revocation/mapping changes must not produce an active receipt.
   const principal=await this.ledger.security.authenticate(authorization);
   this.open();this.ledger.security.assertActive(principal);this.ledger.security.assertBinding(principal,headers);
   const expected=context.proofTarget.identity;
   if(principal.deviceId!==result.deviceId||(['id','protocolVersion','epoch','accountId','workspaceId','issuer','subject'] as const).some(key=>principal.identity[key]!==expected[key]))throw new DomainError(409,'Enrollment activation outcome changed; authenticate and inspect current state');
   Object.freeze(result);this.#receipts.set(result,principal);return result;
  }finally{
   if(timer!==undefined)clearTimeout(timer);
   controller.abort();operation.finished=true;this.release(operation);
  }
 }
 /** Only a receipt returned by this instance after durable admission qualifies.
  * HTTP checks it synchronously again immediately before sending success. */
 assertReceipt(receipt:unknown,headers:Record<string,unknown>){
  this.open();const principal=typeof receipt==='object'&&receipt!==null?this.#receipts.get(receipt):undefined;
  if(!principal||!this.ledger.security.canDeliver(principal))throw new DomainError(401,'Enrollment activation outcome unavailable; authenticate and inspect current state');
  this.ledger.security.assertActive(principal);this.ledger.security.assertBinding(principal,headers);
 }
 close(){if(this.closed)return;this.closed=true;for(const operation of this.active){operation.cancel();operation.controller.abort();}if(this.active.size===0&&owners.get(this.ledger.store)===this)owners.delete(this.ledger.store);}
}
