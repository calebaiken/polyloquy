import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync,realpathSync,lstatSync } from 'node:fs';
import { resolve,dirname,relative,isAbsolute,sep,join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { z, ZodError } from 'zod';
import { SYNC_PROTOCOL_VERSION } from '../shared/types.js';
import type { Agent, Approval, Artifact, AuditEvent, Job, Message, Objective, ReplayPage, Room, Run, Thread, UsageRecord } from '../shared/types.js';
import { DomainError, Store } from './storage.js';
import { Registry } from './registry.js';
import { Engine } from './orchestration.js';
import { ToolBroker } from './tools.js';
import { getAdapter } from './providers/index.js';
import { Communications } from './communications.js';
import { ObjectiveDirectory } from './objectives.js';
import { HistorySearch } from './search.js';
import { ProjectDirectory, type ProjectDirectoryOptions } from './projects.js';
import { MonitorDirectory } from './monitors.js';
import { AgencySecurity, agencyIdentity, type OidcOptions, type Principal } from './security.js';
import { DeviceCleanupWorker, type DeviceRetirementAdapter } from './device-cleanup.js';
import {EnrollmentHttp,type EnrollmentAdapters} from './enrollment-http.js';

export interface AppOptions { dbPath?:string; workspaceRoot?:string; webRoot?:string; startScheduler?:boolean|'after-listen'; exclusive?:boolean; port?:number; oidc?:OidcOptions; idpCleanup?:DeviceRetirementAdapter; projects?:ProjectDirectoryOptions; /** Trusted server adapters only; no main/environment activation. */ enrollment?:EnrollmentAdapters }
export interface OwnedEnrollmentAdapters extends EnrollmentAdapters {privateDirectories:readonly string[];close:()=>{pendingOperations:number}|Promise<{pendingOperations:number}>}
export interface EnrollmentFactoryContext {privateDirectory:(path:string)=>string}
export interface AppOptions {
 /** Trusted server code only. Called after security exists, using this Store.
  * The returned owner closes its credential resources on startup failure too. */
 enrollmentFactory?:(security:AgencySecurity,context:EnrollmentFactoryContext)=>OwnedEnrollmentAdapters|Promise<OwnedEnrollmentAdapters>;
}
const idParams=z.object({id:z.string().min(1).max(100)});
const approvalDecision = z.object({
  decision: z.enum(['approve', 'deny']),
  digest: z.string().length(64).regex(/^[0-9a-f]+$/),
}).strict();
const developmentApprovalDecision = approvalDecision.partial({ digest: true });
const syncProtocolQuery = z.string().regex(/^[1-9][0-9]{0,8}$/).optional();
const syncProtocolVersion = String(SYNC_PROTOCOL_VERSION);

function requireSyncProtocol(requested: string | undefined): void {
  if (requested !== undefined && requested !== syncProtocolVersion) {
    throw new DomainError(406, 'Unsupported synchronization protocol version');
  }
}

export async function createApp(options:AppOptions={}) {
  const store=new Store(options.dbPath??resolve('data/forum.sqlite'),options.exclusive??true);
  const streams=new Set<()=>void>();
  let security:AgencySecurity|undefined;
  let enrollment:EnrollmentHttp|undefined;
  let closeEnrollmentAdapters:OwnedEnrollmentAdapters['close']|undefined;
  let cleanupWorker:DeviceCleanupWorker|undefined;
  let stopEngine:(()=>Promise<void>)|undefined,closeCommunications:(()=>void)|undefined,stopMonitors:(()=>Promise<void>)|undefined,partialApp:ReturnType<typeof Fastify>|undefined;
  let shutdown:Promise<void>|undefined;
  const teardown=()=>shutdown??=Promise.resolve().then(async()=>{
    const failures:string[]=[];
    const attempt=async(phase:string,action:()=>unknown)=>{try{await action();}catch{failures.push(phase);}};
    await attempt('enrollment',()=>enrollment?.close());
    await attempt('enrollment_adapters',async()=>{
      if(!closeEnrollmentAdapters)return;
      const result=await closeEnrollmentAdapters();
      if(!result||!Number.isSafeInteger(result.pendingOperations)||result.pendingOperations!==0){
        store.event('security.enrollment_adapter_shutdown_uncertain',{pendingOperations:result&&Number.isSafeInteger(result.pendingOperations)&&result.pendingOperations>=0?result.pendingOperations:'unknown'});
        throw new Error('Enrollment administration shutdown unsettled');
      }
    });
    for(const close of [...streams])await attempt('stream',close);
    await attempt('identity_cleanup',async()=>{const stopped=await cleanupWorker?.stop();if(stopped?.pendingOperations)store.event('security.idp_cleanup_shutdown_uncertain',{pendingOperations:stopped.pendingOperations});});
    await attempt('monitors',()=>stopMonitors?.());
    await attempt('engine',()=>stopEngine?.());
    await attempt('communications',()=>closeCommunications?.());
    await attempt('store',()=>store.close());
    if(failures.length)throw new Error('Application shutdown incomplete: '+failures.join(','));
  });
  try{
  if(options.enrollment&&options.enrollmentFactory)throw new Error('Select one trusted enrollment adapter source');
  if(options.oidc)security=new AgencySecurity(store,options.oidc);else if(agencyIdentity(store))throw new Error('This agency requires OIDC; local development downgrade is forbidden');
  if(options.idpCleanup&&(!security||options.idpCleanup.issuer!==security.issuer))throw new Error('Installation cleanup must use this authenticated agency issuer');
  if(options.enrollmentFactory){
    if(!security)throw new Error('Enrollment requires authenticated agency security');
    // Keep server administration custody outside model-tool, static-web and
    // ordinary application-data trees, including aliases of existing parents.
    const canonical=(input:string)=>{let parent=resolve(input);const rest:string[]=[];for(;;){try{lstatSync(parent);break;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;const next=dirname(parent);if(next===parent)throw new Error('Enrollment custody path unavailable');rest.unshift(parent.slice(next.length).replace(/^[\\/]+/,''));parent=next;}}return resolve(join(realpathSync(parent),...rest));};
    const within=(root:string,path:string)=>{const part=relative(root,path);return part===''||!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);};
    const roots=()=>[canonical(options.workspaceRoot??resolve('data/workspaces')),canonical(options.webRoot??resolve('dist/web')),...(options.dbPath===':memory:'?[]:[canonical(dirname(options.dbPath??resolve('data/forum.sqlite')))])];
    const lexicalRoots=[resolve(options.workspaceRoot??'data/workspaces'),resolve(options.webRoot??'dist/web'),...(options.dbPath===':memory:'?[]:[resolve(dirname(options.dbPath??'data/forum.sqlite'))])];
    const pathKey=(path:string)=>process.platform==='win32'?path.toLowerCase():path;
    const approved=new Set<string>();
    const privateDirectory=(path:string)=>{if(typeof path!=='string'||!isAbsolute(path))throw new Error('Enrollment custody path unavailable');const lexical=resolve(path),value=canonical(path);if(lexicalRoots.some(root=>within(root,lexical)||within(lexical,root))||roots().some(root=>within(root,value)||within(value,root)))throw new Error('Enrollment custody overlaps an exposed or ordinary data directory');approved.add(pathKey(value));return value;};
    const owned=await options.enrollmentFactory(security,Object.freeze({privateDirectory}));
    if(!owned||typeof owned.close!=='function')throw new Error('Enrollment administration ownership unavailable');
    closeEnrollmentAdapters=()=>owned.close();
    if(!Array.isArray(owned.privateDirectories)||owned.privateDirectories.length>4||owned.privateDirectories.some(path=>typeof path!=='string'||!isAbsolute(path)||!approved.has(pathKey(canonical(path)))||privateDirectory(path)!==canonical(path))||owned.privateDirectories.length!==approved.size)throw new Error('Enrollment custody paths were not admitted before allocation');
    enrollment=new EnrollmentHttp(security,owned);
  }else if(options.enrollment){if(!security)throw new Error('Enrollment requires authenticated agency security');enrollment=new EnrollmentHttp(security,options.enrollment);}
  cleanupWorker=options.idpCleanup?new DeviceCleanupWorker(store,options.idpCleanup,()=>agencyIdentity(store)):undefined;
  const registry=new Registry(store);const broker=new ToolBroker(store,options.workspaceRoot??resolve('data/workspaces'));
  const engine=new Engine(store,registry,broker);
  stopEngine=()=>engine.stop();
  const deferRecovery=options.startScheduler==='after-listen';
  const communications=new Communications(store,engine,{deferRecovery});
  const objectives=new ObjectiveDirectory(store);
  const search=new HistorySearch(store);
  const projects=new ProjectDirectory(store,{approvedRoots:[resolve(options.workspaceRoot??resolve('data/workspaces'),'projects')],...options.projects});
  const monitors=new MonitorDirectory(store,projects,communications);
  stopMonitors=()=>monitors.stop();
  closeCommunications=()=>communications.close();
  let schedulerState: 'idle' | 'starting' | 'running' | 'failed' = 'idle';
  const startRuntime = () => {
    if (shutdown) throw new Error('Agency is shutting down');
    if (schedulerState === 'running') return;
    if (schedulerState !== 'idle') throw new Error('Runtime activation already attempted');
    if (deferRecovery && !app.server.listening) throw new Error('Runtime activation requires the agency listener');
    schedulerState = 'starting';
    try {
      if (deferRecovery) communications.recover();
      engine.start();
      monitors.start();
      cleanupWorker?.start();
      schedulerState = 'running';
    } catch (error) {
      schedulerState = 'failed';
      throw error;
    }
  };
  const app=Fastify({logger:false,bodyLimit:2000000,requestTimeout:15000,forceCloseConnections:true});
  partialApp=app;
  const streamOwners=new Map<()=>void,string>();
  const principals=new WeakMap<object,Principal>();
  let admissionTokens=32;let admissionUpdated=performance.now();let lastThrottleAudit=-Infinity;
  const allowedHosts=new Set(['127.0.0.1','localhost','[::1]']);
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('Cache-Control','no-store');
    reply.header('Content-Security-Policy',"default-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const host=req.headers.host;
    if(!host)return reply.code(403).send({error:'Local Host header required'});
    let hostUrl:URL;try{hostUrl=new URL(`http://${host}`);}catch{return reply.code(403).send({error:'Invalid Host'});}
    if(!allowedHosts.has(hostUrl.hostname))return reply.code(403).send({error:'Foreign Host rejected'});
    const origin=req.headers.origin;
    if(origin){
      let value:URL;try{value=new URL(origin);}catch{return reply.code(403).send({error:'Invalid Origin'});}
      // Vite dev proxy uses backend Host but browser Origin remains port 5173.
      if(!allowedHosts.has(value.hostname)||value.protocol!=='http:'||![hostUrl.port,'5173'].includes(value.port))return reply.code(403).send({error:'Foreign Origin rejected'});
    }
    if(req.headers['sec-fetch-site']==='cross-site')return reply.code(403).send({error:'Cross-site requests rejected'});
    if(security){
      const sampled=performance.now();admissionTokens=Math.min(32,admissionTokens+(sampled-admissionUpdated)*0.008);admissionUpdated=sampled;
      if(admissionTokens<1){if(sampled-lastThrottleAudit>5000){lastThrottleAudit=sampled;store.event('security.auth_throttled',{method:req.method,route:req.routeOptions.url});}reply.header('Retry-After','1');throw new DomainError(429,'Authentication admission limit reached');}admissionTokens--;
      if(['access_token','refresh_token','token','ticket','enrollment_ticket'].some(key=>Object.hasOwn(req.query as object,key)))throw new DomainError(400,'Credentials must not appear in URLs');
      if(enrollment?.matches(req)){try{enrollment.admit(req,reply);}catch(error){if(error instanceof DomainError&&error.statusCode===429)reply.header('Retry-After','1');throw error;}}
      // This one literal route performs genuine pending-owner verification in
      // its handler. It never receives an ordinary active Principal here.
      if(enrollment?.isPendingClaim(req))return;
      let principal:Principal;
      try{principal=await security.authenticate(req.headers.authorization);}catch(error){store.event('security.auth_denied',{requestId:req.id,method:req.method,route:req.routeOptions.url});throw error;}
      if(req.url!=='/api/session')security.assertBinding(principal,req.headers);
      principals.set(req,principal);
    }
  });
  app.addHook('preHandler',(req,_reply,done)=>{
    try{
      const principal=principals.get(req);if(!security||enrollment?.isPendingClaim(req)){done();return;}if(!principal)throw new DomainError(401,'Authenticated principal required');
      security.assertActive(principal);
      if(req.method!=='GET'&&req.method!=='HEAD')store.event('security.command_attempt',{requestId:req.id,accountId:principal.identity.accountId,deviceId:principal.deviceId,method:req.method,route:req.routeOptions.url});
      security.assertActive(principal); // Audit subscribers cannot invalidate the grant between check and handler.
      done(); // Synchronous admission: no promise/microtask gap before the synchronous command handler.
    }catch(error){done(error as Error);}
  });
  app.addHook('onSend',(req,reply,payload,done)=>{
    try{const principal=principals.get(req);
      if(principal&&security&&reply.statusCode<400&&!['/api/session/logout','/api/devices/:id/revoke'].includes(req.routeOptions.url??''))security.assertActive(principal);
      if(reply.statusCode<400)enrollment?.assertResponse(req);
      done(null,payload);
    }catch(error){done(error as Error);}
  });
  app.addHook('onResponse',(req,reply,done)=>{
    enrollment?.finish(req,reply.statusCode);
    const principal=principals.get(req);
    if(principal&&req.method!=='GET'&&req.method!=='HEAD')store.event('security.command_result',{requestId:req.id,accountId:principal.identity.accountId,deviceId:principal.deviceId,method:req.method,route:req.routeOptions.url,statusCode:reply.statusCode});
    done();
  });
  app.addHook('onError',(req,_reply,_error,done)=>{enrollment?.release(req);done();});
  app.addHook('onRequestAbort',(req,done)=>{enrollment?.finish(req,499);done();});
  app.setErrorHandler((error,req,reply)=>{
    if(error instanceof ZodError&&enrollment?.matches(req))return reply.code(400).send({error:'Invalid enrollment request'});
    if(error instanceof ZodError)return reply.code(400).send({error:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; ').slice(0,1500)});
    if(error instanceof DomainError)return reply.code(error.statusCode).send({error:error.message});
    // No upstream body, request headers, environment, stack, or credential-bearing URLs in client errors/logs.
    const status=(error as {statusCode?:number}).statusCode;
    return reply.code(status&&status>=400&&status<500?status:500).send({error:status&&status<500?'Invalid request':'Internal operation failed'});
  });
  enrollment?.register(app);
  const models=()=>registry.models().map(m=>({...m,credentialConfigured:m.provider==='mock'||!!process.env[m.credentialEnv??({openai:'OPENAI_API_KEY',anthropic:'ANTHROPIC_API_KEY',gemini:'GEMINI_API_KEY'}[m.provider]??'')]}));
  app.get('/api/session',async req=>{
    const principal=principals.get(req);if(!security||!principal)throw new DomainError(404,'Authenticated session not configured');
    return {...principal.identity,subject:undefined,issuer:security.issuer,deviceId:principal.deviceId};
  });
  app.get('/api/devices',async()=>{if(!security)throw new DomainError(404,'Device security not configured');return security.devices();});
  app.post('/api/session/logout',async req=>{
    z.object({}).strict().parse(req.body);const principal=principals.get(req);if(!security||!principal)throw new DomainError(404,'Device security not configured');return security.revoke(principal.deviceId,principal);
  });
  app.post('/api/devices/:id/revoke',async req=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params);z.object({}).strict().parse(req.body);
    const principal=principals.get(req);if(!security||!principal)throw new DomainError(404,'Device security not configured');security.requireRecentMfa(principal);return security.revoke(id,principal);
  });
  app.get('/api/health',async()=>({ok:true,storage:'sqlite-wal',scheduler:schedulerState==='running'}));
  app.get('/api/state',async req=>{
    const q=z.object({roomId:z.string().optional(),threadId:z.string().optional(),protocolVersion:syncProtocolQuery}).parse(req.query);
    if(q.roomId)store.require<Room>('rooms',q.roomId);
    if(q.threadId){const thread=store.require<Thread>('threads',q.threadId);if(thread.roomId!==q.roomId)throw new DomainError(404,'Thread not in selected room');}
    requireSyncProtocol(q.protocolVersion);
    const scope=q.roomId?{roomId:q.roomId}:undefined;
    return {protocolVersion:SYNC_PROTOCOL_VERSION,rooms:store.list<Room>('rooms'),models:models(),agents:scope?store.list<Agent>('agents',scope):[],objectives:scope?store.list<Objective>('objectives',scope):[],projectBindings:scope?projects.list(q.roomId!):[],projectEvidence:scope?store.list('project_evidence',scope):[],projectMonitors:scope?monitors.list(q.roomId!):[],monitorProposals:scope?monitors.listProposals(q.roomId!,{limit:50}):[],threads:scope?store.list<Thread>('threads',scope):[],messages:scope&&q.threadId?store.list<Message>('messages',{...scope,threadId:q.threadId}):[],runs:scope?store.list<Run>('runs',scope):[],jobs:scope?store.list<Job>('jobs').filter(j=>store.require<Run>('runs',j.runId).roomId===q.roomId):[],usage:scope?store.list<UsageRecord>('usage',scope):[],approvals:scope?store.list<Approval>('approvals',scope):[],artifacts:scope?store.list<Artifact>('artifacts',scope):[],eventCursor:store.cursor()};
  });
  app.post('/api/rooms',async(req,reply)=>{
    const input=z.object({name:z.string().trim().min(1).max(120),context:z.string().max(20000).default('')}).strict().parse(req.body);
    const room:Room={id:randomUUID(),...input,createdAt:new Date().toISOString()};store.put('rooms',room);store.event('room.created',room,{roomId:room.id});return reply.code(201).send(room);
  });
  app.patch('/api/rooms/:id',async req=>{const {id}=idParams.parse(req.params);const room=store.require<Room>('rooms',id);const {context}=z.object({context:z.string().max(20000)}).strict().parse(req.body);room.context=context;store.put('rooms',room);store.event('room.updated',room,{roomId:room.id});return room;});
  app.post('/api/rooms/:id/threads',async(req,reply)=>{const {id}=idParams.parse(req.params);store.require('rooms',id);const input=z.object({title:z.string().trim().min(1).max(160)}).strict().parse(req.body);const thread:Thread={id:randomUUID(),roomId:id,...input,createdAt:new Date().toISOString()};store.put('threads',thread);store.event('thread.created',thread,{roomId:id});return reply.code(201).send(thread);});
  app.post('/api/threads/:id/runs',async(req,reply)=>{const {id}=idParams.parse(req.params);return reply.code(201).send(engine.create(id,req.body));});
  app.post('/api/rooms/:id/agents',async(req,reply)=>{const {id}=idParams.parse(req.params);return reply.code(201).send(engine.agents.create(id,req.body));});
  app.patch('/api/rooms/:roomId/agents/:agentId',async req=>{const {roomId,agentId}=z.object({roomId:z.string().min(1).max(100),agentId:z.string().uuid()}).parse(req.params);return engine.agents.update(roomId,agentId,req.body);});
  app.get('/api/rooms/:roomId/agents/:agentId/history',async req=>{const {roomId,agentId}=z.object({roomId:z.string().min(1).max(100),agentId:z.string().uuid()}).parse(req.params);return engine.agents.history(roomId,agentId);});
  app.post('/api/runs/:id/control',async req=>{const {id}=idParams.parse(req.params);const {action}=z.object({action:z.enum(['pause','resume','cancel'])}).strict().parse(req.body);return engine.control(id,action);});
  const roomParams=z.object({roomId:z.string().min(1).max(100)});
  const itemParams=roomParams.extend({id:z.string().uuid()});
  app.post('/api/rooms/:roomId/communications',async(req,reply)=>{const {roomId}=roomParams.parse(req.params);return reply.code(201).send(communications.send(roomId,req.body));});
  app.get('/api/rooms/:roomId/communications',async req=>{
    const {roomId}=roomParams.parse(req.params);
    const {agentId,direction,after,limit}=z.object({agentId:z.string().uuid().optional(),direction:z.enum(['inbox','outbox']).default('inbox'),after:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(100).default(25)}).strict().parse(req.query);
    return communications.list(roomId,agentId,direction,after,limit);
  });
  app.post('/api/rooms/:roomId/deliveries/:id/read',async req=>{const {roomId,id}=itemParams.parse(req.params);z.object({}).strict().parse(req.body);return communications.read(roomId,id);});
  app.post('/api/rooms/:roomId/deliveries/:id/activate',async req=>{const {roomId,id}=itemParams.parse(req.params);return communications.activate(roomId,id,req.body);});
  app.get('/api/rooms/:roomId/tasks/:id',async req=>{const {roomId,id}=itemParams.parse(req.params);return communications.task(roomId,id);});
  app.post('/api/rooms/:roomId/tasks/:id/control',async req=>{const {roomId,id}=itemParams.parse(req.params);const {action}=z.object({action:z.enum(['pause','resume','cancel'])}).strict().parse(req.body);return communications.control(roomId,id,action);});
  app.get('/api/rooms/:roomId/search',async req=>{const {roomId}=roomParams.parse(req.params);return search.query(roomId,req.query);});
  app.get('/api/rooms/:roomId/objectives',async req=>{const {roomId}=roomParams.parse(req.params);return objectives.list(roomId,req.query);});
  app.post('/api/rooms/:roomId/objectives',async(req,reply)=>{const {roomId}=roomParams.parse(req.params);return reply.code(201).send(objectives.create(roomId,req.body));});
  app.get('/api/rooms/:roomId/objectives/:id',async req=>{const {roomId,id}=itemParams.parse(req.params);return objectives.detail(roomId,id);});
  app.patch('/api/rooms/:roomId/objectives/:id',async req=>{const {roomId,id}=itemParams.parse(req.params);return objectives.update(roomId,id,req.body);});
  app.get('/api/rooms/:roomId/projects',async req=>{const {roomId}=roomParams.parse(req.params);return projects.list(roomId);});
  app.post('/api/rooms/:roomId/projects',async(req,reply)=>{const {roomId}=roomParams.parse(req.params);return reply.code(201).send(projects.create(roomId,req.body));});
  app.patch('/api/rooms/:roomId/projects/:id',async req=>{const {roomId,id}=itemParams.parse(req.params);return projects.update(roomId,id,req.body);});
  app.get('/api/rooms/:roomId/projects/:id/evidence',async req=>{const {roomId,id}=itemParams.parse(req.params);return projects.listEvidence(roomId,id,req.query);});
  app.post('/api/rooms/:roomId/projects/:id/sync',async req=>{const {roomId,id}=itemParams.parse(req.params);return projects.sync(roomId,id,req.body);});
  app.post('/api/rooms/:roomId/projects/:id/file',async req=>{const {roomId,id}=itemParams.parse(req.params);return projects.readFile(roomId,id,req.body);});
  app.get('/api/rooms/:roomId/monitors',async req=>{const {roomId}=roomParams.parse(req.params);return monitors.list(roomId);});
  app.post('/api/rooms/:roomId/monitors',async(req,reply)=>{const {roomId}=roomParams.parse(req.params);return reply.code(201).send(monitors.create(roomId,req.body));});
  app.patch('/api/rooms/:roomId/monitors/:id',async req=>{const {roomId,id}=itemParams.parse(req.params);return monitors.update(roomId,id,req.body);});
  app.post('/api/rooms/:roomId/monitors/:id/check',async req=>{const {roomId,id}=itemParams.parse(req.params);return monitors.checkNow(roomId,id);});
  app.get('/api/rooms/:roomId/monitor-proposals',async req=>{const {roomId}=roomParams.parse(req.params);return monitors.listProposals(roomId,req.query);});
  app.post('/api/rooms/:roomId/monitor-proposals/:id/decide',async req=>{const {roomId,id}=itemParams.parse(req.params);return monitors.decideProposal(roomId,id,req.body);});
  app.get('/api/models',async()=>models());
  app.put('/api/models/:id',async req=>{const {id}=idParams.parse(req.params);if((req.body as {id?:string})?.id!==id)throw new DomainError(400,'Model id must match path');return registry.save(req.body);});
  app.get('/api/providers/:provider/discover',async req=>{
    const {provider}=z.object({provider:z.enum(['openai','anthropic','gemini'])}).parse(req.params);
    const adapter=getAdapter(provider);if(!adapter.discover)throw new DomainError(400,'Provider does not support discovery');
    try{return await adapter.discover(AbortSignal.timeout(15000));}catch{throw new DomainError(400,'Provider discovery unavailable; configure backend API credentials and check provider access.');}
  });
  app.get('/api/routing',async()=>registry.policy());
  app.put('/api/routing',async req=>registry.setPolicy(req.body));
  app.post('/api/route',async req=>registry.route(req.body));
  app.post('/api/tools/request',async req=>{const {runId,tool,args}=z.object({runId:z.string(),tool:z.string().max(80),args:z.record(z.string(),z.unknown())}).strict().parse(req.body);const run=store.require<Run>('runs',runId);return broker.request(run,tool,args);});
  app.post('/api/approvals/:id', async req => {
    const { id } = idParams.parse(req.params);
    const { decision, digest } = (security ? approvalDecision : developmentApprovalDecision).parse(req.body);
    const principal = principals.get(req);
    if (security && !principal) throw new DomainError(401, 'Authenticated principal required');
    const actor = principal && {
      agencyId: principal.identity.id,
      accountId: principal.identity.accountId,
      workspaceId: principal.identity.workspaceId,
      subject: principal.identity.subject,
      deviceId: principal.deviceId,
    };
    const result = broker.decide(id, decision, digest === undefined ? undefined : { digest, actor });
    engine.tick();
    return result;
  });
  app.get('/api/events/replay',async req=>{
    const {roomId,after,limit,protocolVersion}=z.object({roomId:z.string().min(1).max(100),after:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(500).default(100),protocolVersion:syncProtocolQuery}).strict().parse(req.query);
    store.require<Room>('rooms',roomId);
    requireSyncProtocol(protocolVersion);
    const headCursor=store.cursor();
    if(after>headCursor)throw new DomainError(409,'Event cursor is ahead of this server. Refresh the authoritative snapshot.');
    const batch=store.replay(roomId,after,limit+1);
    const events=batch.slice(0,limit);
    return {protocolVersion:SYNC_PROTOCOL_VERSION,roomId,events,nextCursor:events.at(-1)?.id??after,headCursor,hasMore:batch.length>limit} satisfies ReplayPage;
  });
  app.get('/api/events',async(req,reply)=>{
    const {roomId,after,protocolVersion}=z.object({roomId:z.string(),after:z.coerce.number().int().min(0).default(0),protocolVersion:syncProtocolQuery}).parse(req.query);store.require<Room>('rooms',roomId);
    const header=z.coerce.number().int().min(0).safeParse(req.headers['last-event-id']??after);if(!header.success)throw new DomainError(400,'Invalid event cursor');
    const principal=principals.get(req);
    if(security&&(!principal||!security.canDeliver(principal)))throw new DomainError(401,'Session validation expired; reconnect');
    requireSyncProtocol(protocolVersion);
    // Shipped native clients reserve stream 409 for agency binding changes.
    if(header.data>store.cursor())throw new DomainError(422,'Event cursor is ahead of this server. Refresh the authoritative snapshot.');
    if(security&&streams.size>=32)throw new DomainError(429,'Event stream capacity reached');
    if(security&&principal&&[...streamOwners.values()].filter(id=>id===principal.deviceId).length>=4)throw new DomainError(429,'Installation stream limit reached');
    let cursor=header.data;reply.hijack();
    reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff','X-Polyloquy-Sync-Version':syncProtocolVersion});
    let closed=false;
    const authorized=()=>!security||!!principal&&security.canDeliver(principal);
    const send=(event:AuditEvent)=>{if(!closed&&event.roomId===roomId&&event.id>cursor){if(!authorized()){close(true);return;}const frame=`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;if(reply.raw.writableLength+(security?Buffer.byteLength(frame):0)>1024*1024){close(true);return;}cursor=event.id;reply.raw.write(frame);}};
    const beat=setInterval(()=>{if(!closed){if(!authorized()){close(true);return;}reply.raw.write(': heartbeat\n\n');}},15000);beat.unref();
    let renewing=false;
    const streamSecurity=security;
    const watch=streamSecurity&&principal?setInterval(()=>{
      if(!authorized()){close(true);return;}
      if(renewing)return;renewing=true;void streamSecurity.renew(principal).catch(()=>close(true)).finally(()=>{renewing=false;});
    },1000):undefined;watch?.unref();
    const revoked=(id:string)=>{if(id===principal?.deviceId)close(true);};
    const close=(abort=false)=>{if(closed)return;closed=true;clearInterval(beat);if(watch)clearInterval(watch);security?.events.off('revoked',revoked);store.events.off('event',send);streams.delete(close);streamOwners.delete(close);if(abort)reply.raw.destroy();else reply.raw.end();};
    security?.events.on('revoked',revoked);
    streams.add(close);if(principal)streamOwners.set(close,principal.deviceId);store.events.on('event',send);
    // Synchronous replay cannot race SQLite event insertion from this process.
    for(;;){const batch=store.replay(roomId,cursor);for(const event of batch)send(event);if(batch.length<500||closed)break;}
    if(!closed)reply.raw.write(': connected\n\n');req.raw.on('close',close);
  });
  const webRoot=options.webRoot??resolve('dist/web');
  if(existsSync(resolve(webRoot,'index.html'))) {
    const lexicalRoot=resolve(webRoot),canonicalRoot=realpathSync(webRoot);
    const inside=(root:string,path:string)=>{const part=relative(root,path);return part!==''&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);};
    const safeFile=(path:string)=>{
      try{
        const absolute=resolve(path);if(!inside(lexicalRoot,absolute)||!inside(canonicalRoot,realpathSync(absolute)))return false;
        let current=lexicalRoot;for(const part of relative(lexicalRoot,absolute).split(sep)){current=join(current,part);if(lstatSync(current).isSymbolicLink())return false;}
        const metadata=lstatSync(absolute);return metadata.isFile()&&metadata.nlink===1;
      }catch{return false;}
    };
    if(!safeFile(resolve(webRoot,'index.html')))throw new Error('Static index must be an ordinary file within its configured root');
    await app.register(fastifyStatic,{root:webRoot,onFile:(path:string)=>{if(!safeFile(path))throw new DomainError(404,'Static file unavailable');}});
    app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'API route not found'}):reply.sendFile('index.html'));
  }
  app.addHook('onClose',async()=>teardown());
  if(options.startScheduler!==false&&!deferRecovery)startRuntime();
  return {app,store,registry,engine,broker,agents:engine.agents,communications,objectives,search,projects,monitors,security,cleanupWorker,startRuntime};
  }catch(error){
    // Close any partially registered plugins too. Each teardown phase runs even
    // if another fails, and cleanup cannot replace the original startup error.
    try{await partialApp?.close();}catch{/* Retain primary startup failure. */}
    try{await teardown();}catch{/* All cleanup phases were attempted. */}
    throw error;
  }
}
