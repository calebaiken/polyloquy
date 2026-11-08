// Approved E1 issuance domain. HTTP wiring requires trusted injected adapters;
// a real fixed-realm administration adapter is still required.
import {performance} from 'node:perf_hooks';
import {z} from 'zod';
import {EnrollmentLedger,type EnrollmentStatus} from './enrollment.js';
import {type Principal} from './security.js';
import {DomainError,type Store} from './storage.js';

export const enrollmentCreateDeadlineMs=3000;
const maxOwnerActions=4;
export type EnrollmentProvisionTarget=ReturnType<EnrollmentLedger['beginProvision']>;
/** Trusted server-side adapter only, never a JSON/configuration field supplied
 * by a public caller. create must perform one create and exact trusted readback.
 * A rejection/timeout does not prove that the provider created no resource.
 */
export interface EnrollmentProvisionAdapter {
 readonly issuer:string;
 create(target:EnrollmentProvisionTarget,signal:AbortSignal):Promise<unknown>;
}
type Outcome={kind:'reply';readback:unknown}|{kind:'failed'|'deadline'|'closed'|'settlement_unknown'};
interface Operation {
 id:string;controller:AbortController;settled:boolean;requestFinished:boolean;
 persistenceFailed:boolean;cancel:()=>void;
}
// A second coordinator cannot bypass an unsettled first instance on one Store.
// File-backed Stores already require exclusive process ownership. A durable
// outstanding marker additionally blocks dispatch after a process restart.
const coordinators=new WeakMap<Store,EnrollmentCoordinator>();

export class EnrollmentCoordinator {
 private closed=false;
 private ownerActions=0;
 private active?:Operation;
 constructor(readonly ledger:EnrollmentLedger,private readonly adapter:EnrollmentProvisionAdapter){
  if(adapter.issuer!==ledger.security.issuer)throw new DomainError(503,'Enrollment administration binding unavailable');
  if(coordinators.has(ledger.store))throw new DomainError(503,'Enrollment coordinator already owns this store');
  coordinators.set(ledger.store,this);
 }
 private open(){if(this.closed)throw new DomainError(503,'Enrollment component closed');}
 private releaseOwner(){
  if(this.closed&&this.ownerActions===0&&!this.active&&coordinators.get(this.ledger.store)===this)coordinators.delete(this.ledger.store);
 }
 private finishOperation(operation:Operation){
  if(operation.settled&&operation.requestFinished&&!operation.persistenceFailed&&this.active===operation)this.active=undefined;
  this.releaseOwner();
 }
 private async ownerAction<T>(authorization:unknown,headers:Record<string,unknown>,action:(principal:Principal)=>T|Promise<T>):Promise<T>{
  this.open();if(this.ownerActions>=maxOwnerActions)throw new DomainError(429,'Enrollment request limit reached');
  this.ownerActions++;
  try{
   // No structurally asserted Principal, ticket, body claim or cached boolean
   // can replace normal signature/owner/grant/live-introspection validation.
   const principal=await this.ledger.security.authenticate(authorization);
   this.open();this.ledger.security.assertBinding(principal,headers);this.ledger.security.requireRecentMfa(principal);
   return await action(principal);
  }finally{this.ownerActions--;this.releaseOwner();}
 }
 issue(authorization:unknown,headers:Record<string,unknown>,input:unknown):Promise<EnrollmentStatus>{
  return this.ownerAction(authorization,headers,async principal=>{
   if(this.active||this.ledger.hasOutstandingCreates())throw new DomainError(503,'An enrollment create outcome remains unsettled');
   const reservation=this.ledger.reserve(principal,input);
   if(!reservation.created)return reservation.status;
   const target=this.ledger.beginProvision(principal,reservation.status.id);
   const controller=new AbortController();
   let cancel=()=>{};
   const interrupted=new Promise<Outcome>(resolve=>{cancel=()=>resolve({kind:'closed'});});
   const operation:Operation={id:target.enrollmentId,controller,settled:false,requestFinished:false,persistenceFailed:false,cancel};
   this.active=operation;
   const started=performance.now();
   let timer:ReturnType<typeof setTimeout>|undefined;
   const deadline=new Promise<Outcome>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve({kind:'deadline'});},enrollmentCreateDeadlineMs);});
   const work=(async()=>{
    // Store audit subscribers can revoke during the synchronous intent commit.
    // Recheck immediately before dispatch, without an intervening await.
    this.open();this.ledger.security.assertBinding(principal,headers);this.ledger.assertProvisioning(principal,target);
    return this.adapter.create(target,controller.signal);
   })();
   const settle=(outcome:Outcome):Outcome=>{
    operation.settled=true;
    try{this.ledger.noteCreateSettled(operation.id);}catch{operation.persistenceFailed=true;outcome={kind:'settlement_unknown'};}
    this.finishOperation(operation);return outcome;
   };
   // Both branches consume failure; late ignored-abort results are never
   // published, retried or adopted. The outstanding lease survives the timeout.
   const observed=work.then(readback=>settle({kind:'reply',readback}),()=>settle({kind:'failed'}));
   try{
    const outcome=await Promise.race([observed,deadline,interrupted]);
    if(outcome.kind!=='reply'||performance.now()-started>=enrollmentCreateDeadlineMs||this.closed||operation.persistenceFailed)throw new DomainError(503,'Enrollment provisioning outcome unavailable; inspect the existing operation');
    // Re-introspect after remote administration, then recheck current local
    // grant, complete binding, MFA and fixed expiry inside recordReady.
    await this.ledger.security.renew(principal);
    this.open();this.ledger.security.assertBinding(principal,headers);this.ledger.security.requireRecentMfa(principal);
    this.ledger.recordReady(principal,target.enrollmentId,outcome.readback);
    // Post-commit audit delivery is synchronous and may revoke or close us.
    this.open();this.ledger.security.assertBinding(principal,headers);
    return this.ledger.inspect(principal,target.enrollmentId);
   }catch{
    try{this.ledger.markUncertain(target.enrollmentId);}catch{operation.persistenceFailed=true;}
    throw new DomainError(503,'Enrollment provisioning outcome unavailable; inspect the existing operation');
   }finally{
    if(timer!==undefined)clearTimeout(timer);
    controller.abort();operation.requestFinished=true;this.finishOperation(operation);
   }
  });
 }
 status(authorization:unknown,headers:Record<string,unknown>,id:unknown){
  const parsed=z.uuid().parse(id);
  return this.ownerAction(authorization,headers,principal=>this.ledger.inspect(principal,parsed));
 }
 deliver(authorization:unknown,headers:Record<string,unknown>,id:unknown){
  const parsed=z.uuid().parse(id);
  return this.ownerAction(authorization,headers,principal=>this.ledger.takeDelivery(principal,parsed));
 }
 retire(authorization:unknown,headers:Record<string,unknown>,id:unknown){
  const parsed=z.uuid().parse(id);
  return this.ownerAction(authorization,headers,principal=>this.ledger.retire(principal,parsed));
 }
 close(){
  if(this.closed)return;
  this.closed=true;
  const operation=this.active;
  if(operation){operation.cancel();operation.controller.abort();try{this.ledger.markUncertain(operation.id);}catch{operation.persistenceFailed=true;}}
  this.ledger.close();this.releaseOwner();
 }
}
