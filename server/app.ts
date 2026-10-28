import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z, ZodError } from 'zod';
import type { Agent, Approval, Artifact, AuditEvent, Job, Message, ReplayPage, Room, Run, Thread, UsageRecord } from '../shared/types.js';
import { DomainError, Store } from './storage.js';
import { Registry } from './registry.js';
import { Engine } from './orchestration.js';
import { ToolBroker } from './tools.js';
import { getAdapter } from './providers/index.js';
import { Communications } from './communications.js';

export interface AppOptions { dbPath?:string; workspaceRoot?:string; webRoot?:string; startScheduler?:boolean; exclusive?:boolean; port?:number }
const idParams=z.object({id:z.string().min(1).max(100)});
export async function createApp(options:AppOptions={}) {
  const store=new Store(options.dbPath??resolve('data/forum.sqlite'),options.exclusive??true);
  const registry=new Registry(store);const broker=new ToolBroker(store,options.workspaceRoot??resolve('data/workspaces'));
  const engine=new Engine(store,registry,broker);
  const communications=new Communications(store,engine);
  const app=Fastify({logger:false,bodyLimit:2000000,requestTimeout:15000,forceCloseConnections:true});
  const streams=new Set<()=>void>();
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
  });
  app.setErrorHandler((error,_req,reply)=>{
    if(error instanceof ZodError)return reply.code(400).send({error:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; ').slice(0,1500)});
    if(error instanceof DomainError)return reply.code(error.statusCode).send({error:error.message});
    // No upstream body, request headers, environment, stack, or credential-bearing URLs in client errors/logs.
    const status=(error as {statusCode?:number}).statusCode;
    return reply.code(status&&status>=400&&status<500?status:500).send({error:status&&status<500?'Invalid request':'Internal operation failed'});
  });
  const models=()=>registry.models().map(m=>({...m,credentialConfigured:m.provider==='mock'||!!process.env[m.credentialEnv??({openai:'OPENAI_API_KEY',anthropic:'ANTHROPIC_API_KEY',gemini:'GEMINI_API_KEY'}[m.provider]??'')]}));
  app.get('/api/health',async()=>({ok:true,storage:'sqlite-wal',scheduler:options.startScheduler!==false}));
  app.get('/api/state',async req=>{
    const q=z.object({roomId:z.string().optional(),threadId:z.string().optional()}).parse(req.query);
    if(q.roomId)store.require<Room>('rooms',q.roomId);
    if(q.threadId){const thread=store.require<Thread>('threads',q.threadId);if(thread.roomId!==q.roomId)throw new DomainError(404,'Thread not in selected room');}
    const scope=q.roomId?{roomId:q.roomId}:undefined;
    return {rooms:store.list<Room>('rooms'),models:models(),agents:scope?store.list<Agent>('agents',scope):[],threads:scope?store.list<Thread>('threads',scope):[],messages:scope&&q.threadId?store.list<Message>('messages',{...scope,threadId:q.threadId}):[],runs:scope?store.list<Run>('runs',scope):[],jobs:scope?store.list<Job>('jobs').filter(j=>store.require<Run>('runs',j.runId).roomId===q.roomId):[],usage:scope?store.list<UsageRecord>('usage',scope):[],approvals:scope?store.list<Approval>('approvals',scope):[],artifacts:scope?store.list<Artifact>('artifacts',scope):[],eventCursor:store.cursor()};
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
  app.post('/api/approvals/:id',async req=>{const {id}=idParams.parse(req.params);const {decision}=z.object({decision:z.enum(['approve','deny'])}).strict().parse(req.body);const result=broker.decide(id,decision);engine.tick();return result;});
  app.get('/api/events/replay',async req=>{
    const {roomId,after,limit}=z.object({roomId:z.string().min(1).max(100),after:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(500).default(100)}).strict().parse(req.query);
    store.require<Room>('rooms',roomId);
    const headCursor=store.cursor();
    if(after>headCursor)throw new DomainError(409,'Event cursor is ahead of this server. Refresh the authoritative snapshot.');
    const batch=store.replay(roomId,after,limit+1);
    const events=batch.slice(0,limit);
    return {protocolVersion:1,roomId,events,nextCursor:events.at(-1)?.id??after,headCursor,hasMore:batch.length>limit} satisfies ReplayPage;
  });
  app.get('/api/events',async(req,reply)=>{
    const {roomId,after}=z.object({roomId:z.string(),after:z.coerce.number().int().min(0).default(0)}).parse(req.query);store.require<Room>('rooms',roomId);
    const header=z.coerce.number().int().min(0).safeParse(req.headers['last-event-id']??after);if(!header.success)throw new DomainError(400,'Invalid event cursor');
    let cursor=header.data;reply.hijack();
    reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
    let closed=false;
    const send=(event:AuditEvent)=>{if(!closed&&event.roomId===roomId&&event.id>cursor){cursor=event.id;if(reply.raw.writableLength>1024*1024){close();return;}reply.raw.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);}};
    const beat=setInterval(()=>{if(!closed)reply.raw.write(': heartbeat\n\n');},15000);beat.unref();
    const close=()=>{if(closed)return;closed=true;clearInterval(beat);store.events.off('event',send);streams.delete(close);reply.raw.end();};
    streams.add(close);store.events.on('event',send);
    // Synchronous replay cannot race SQLite event insertion from this process.
    for(;;){const batch=store.replay(roomId,cursor);for(const event of batch)send(event);if(batch.length<500||closed)break;}
    reply.raw.write(': connected\n\n');req.raw.on('close',close);
  });
  const webRoot=options.webRoot??resolve('dist/web');
  if(existsSync(resolve(webRoot,'index.html'))) {
    await app.register(fastifyStatic,{root:webRoot});
    app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/')?reply.code(404).send({error:'API route not found'}):reply.sendFile('index.html'));
  }
  app.addHook('onClose',async()=>{for(const close of [...streams])close();await engine.stop();communications.close();store.close();});
  if(options.startScheduler!==false)engine.start();
  return {app,store,registry,engine,broker,agents:engine.agents,communications};
}
