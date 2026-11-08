// Approved local HTTP integration. Adapters are trusted application objects,
// never environment credentials, public JSON or caller-selected provider URLs.
import {performance} from 'node:perf_hooks';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {AgencySecurity} from './security.js';
import {DomainError} from './storage.js';
import {EnrollmentLedger} from './enrollment.js';
import {EnrollmentCoordinator,type EnrollmentProvisionAdapter} from './enrollment-coordinator.js';
import {EnrollmentClaimCoordinator,type EnrollmentProfileReader} from './enrollment-claim.js';

export interface EnrollmentAdapters {provision:EnrollmentProvisionAdapter;profiles:EnrollmentProfileReader}
const claimPath='/api/enrollments/claim';
const routePatterns=new Set(['/api/enrollments','/api/enrollments/:id','/api/enrollments/:id/delivery','/api/enrollments/:id/retire',claimPath]);
const bodyLimit=4096;
const invalidJson=()=>new DomainError(400,'Invalid enrollment JSON object');

/** This protocol accepts only a flat object of strings (or {}). Native JSON
 * string decoding handles escapes; the bounded grammar rejects duplicate
 * decoded keys, including overwritten/nested earlier values, before Zod. */
export function parseEnrollmentJson(bytes:Buffer):Record<string,string>{
 if(bytes.length>bodyLimit)throw new DomainError(413,'Enrollment body too large');
 let text:string;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw invalidJson();}
 let position=0;
 const whitespace=()=>{while(position<text.length&&/[ \t\r\n]/.test(text[position]!))position++;};
 const string=()=>{
  whitespace();const start=position;if(text[position++]!=='"')throw invalidJson();
  while(position<text.length){
   const value=text[position++];if(value==='\\'){position++;continue;}
   if(value==='"'){try{return JSON.parse(text.slice(start,position)) as string;}catch{throw invalidJson();}}
  }
  throw invalidJson();
 };
 const result:Record<string,string>=Object.create(null) as Record<string,string>,keys=new Set<string>();
 whitespace();if(text[position++]!=='{')throw invalidJson();whitespace();
 if(text[position]!=='}')for(;;){
  const key=string();if(keys.has(key))throw invalidJson();keys.add(key);
  whitespace();if(text[position++]!==':')throw invalidJson();result[key]=string();whitespace();
  if(text[position]===','){position++;continue;}break;
 }
 if(text[position++]!=='}')throw invalidJson();whitespace();if(position!==text.length)throw invalidJson();return result;
}

export class EnrollmentHttp {
 private readonly ledger:EnrollmentLedger;
 private readonly issuer:EnrollmentCoordinator;
 private readonly claimer:EnrollmentClaimCoordinator;
 private readonly leases=new Set<object>();
 private readonly admitted=new WeakSet<object>();
 private readonly claims=new WeakSet<object>();
 private readonly receipts=new WeakMap<object,object>();
 private tokens=8;
 private updated=performance.now();
 private closed=false;
 private auditUnavailable=false;
 constructor(readonly security:AgencySecurity,adapters:EnrollmentAdapters){
  if(adapters.provision?.issuer!==security.issuer||adapters.profiles?.issuer!==security.issuer||typeof adapters.provision.create!=='function'||typeof adapters.profiles.read!=='function')throw new DomainError(503,'Enrollment administration binding unavailable');
  this.ledger=new EnrollmentLedger(security.store,security);
  let issuer:EnrollmentCoordinator|undefined;
  try{this.issuer=issuer=new EnrollmentCoordinator(this.ledger,adapters.provision);this.claimer=new EnrollmentClaimCoordinator(this.ledger,adapters.profiles);}catch(error){issuer?.close();this.ledger.close();throw error;}
 }
 matches(req:FastifyRequest){return routePatterns.has(req.routeOptions.url??'');}
 /** Called after Host/Origin/site/global admission checks and before IdP work. */
 admit(req:FastifyRequest,reply:FastifyReply){
  if(this.closed||this.auditUnavailable)throw new DomainError(503,'Enrollment unavailable');
  if(req.url.includes('?'))throw new DomainError(400,'Enrollment URLs must not contain query parameters');
  if(req.method==='POST'&&!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))throw new DomainError(415,'Enrollment requires application/json');
  const now=performance.now();this.tokens=Math.min(8,this.tokens+(now-this.updated)/1000);this.updated=now;
  if(this.leases.size>=4||this.tokens<1)throw new DomainError(429,'Enrollment HTTP admission limit reached');
  this.tokens--;this.leases.add(req);this.admitted.add(req);
  // A client may disconnect after its complete request has arrived, which is
  // outside Fastify's onRequestAbort body hook. Release that HTTP lease while
  // the domain coordinator retains any original in-flight provider operation.
  reply.raw.once('close',()=>{try{this.finish(req,reply.raw.writableFinished?reply.statusCode:499);}catch{this.auditUnavailable=true;}});
  if(req.method==='POST'&&req.url===claimPath&&req.raw.url===claimPath&&req.routeOptions.url===claimPath)this.claims.add(req);
 }
 isPendingClaim(req:FastifyRequest){return this.claims.has(req);}
 assertResponse(req:FastifyRequest){if(this.claims.has(req))this.claimer.assertReceipt(this.receipts.get(req),req.headers);}
 release(req:FastifyRequest){this.leases.delete(req);}
 finish(req:FastifyRequest,statusCode:number){
  this.release(req);
  if(this.admitted.delete(req)&&!this.closed){try{this.security.store.event('security.enrollment_http_result',{requestId:req.id,method:req.method,route:req.routeOptions.url,statusCode});}catch(error){this.auditUnavailable=true;throw error;}}
 }
 register(app:FastifyInstance){
  app.register(async scope=>{
   scope.removeContentTypeParser('application/json');
   scope.addContentTypeParser<Buffer>('application/json',{parseAs:'buffer',bodyLimit},(_req,body,done)=>{try{done(null,parseEnrollmentJson(body));}catch(error){done(error as Error);}});
   const id=(req:FastifyRequest)=>z.object({id:z.uuid()}).strict().parse(req.params).id;
   const empty=(body:unknown)=>z.object({}).strict().parse(body);
   scope.post('/api/enrollments',{bodyLimit},async req=>this.issuer.issue(req.headers.authorization,req.headers,req.body));
   scope.get('/api/enrollments/:id',async req=>this.issuer.status(req.headers.authorization,req.headers,id(req)));
   scope.post('/api/enrollments/:id/delivery',{bodyLimit},async req=>{empty(req.body);return this.issuer.deliver(req.headers.authorization,req.headers,id(req));});
   scope.post('/api/enrollments/:id/retire',{bodyLimit},async req=>{empty(req.body);return this.issuer.retire(req.headers.authorization,req.headers,id(req));});
   scope.post(claimPath,{bodyLimit},async req=>{const receipt=await this.claimer.claim(req.headers.authorization,req.headers,req.body);this.receipts.set(req,receipt);return receipt;});
  });
 }
 close(){if(this.closed)return;this.closed=true;this.claimer.close();this.issuer.close();this.leases.clear();}
}
