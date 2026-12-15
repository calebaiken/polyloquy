import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/storage.js';
import { Registry } from '../server/registry.js';
import { Engine } from '../server/orchestration.js';
import { ToolBroker } from '../server/tools.js';
import { createApp } from '../server/app.js';
import type { Artifact, ContextSnapshot, Job, Message, ProviderAdapter, ProviderRequest, Room, Run, Thread, UsageRecord } from '../shared/types.js';

function temp(){const path=mkdtempSync(join(tmpdir(),'forum-foundation-'));return {path,clean:()=>{assert.ok(resolve(path).startsWith(resolve(tmpdir())+ '\\forum-foundation-')||resolve(path).startsWith(resolve(tmpdir())+'/forum-foundation-'));rmSync(path,{recursive:true,force:true});}};}
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(fn:()=>boolean,timeout=5000){const end=Date.now()+timeout;while(!fn()){if(Date.now()>end)throw new Error('Condition did not complete');await delay(10);}}
function fake(calls:ProviderRequest[],options:{delay?:number;failures?:number;repeat?:boolean}={}):ProviderAdapter {
  let failures=options.failures??0;
  return {id:'mock',async invoke(req){calls.push(req);if(options.delay)await delay(options.delay);if(failures-->0)throw Object.assign(new Error('private upstream details'),{code:'rate_limit',retryable:true});
    const text=req.metadata.phase==='plan'?JSON.stringify({assignments:req.metadata.workerIds.map(participantId=>({participantId,instruction:`Investigate assigned work for ${participantId}`}))}):options.repeat?'No progress. Still waiting.':`${req.metadata.participantId}: ${req.metadata.phase}; ${req.metadata.instruction}\n${req.messages.at(-1)?.content.slice(0,100)}`;
    for(const chunk of text.match(/.{1,20}/gs)??[]){req.onDelta(chunk);await delay(1);}return {text,toolCalls:[],usage:{inputTokens:100,outputTokens:50}};}};
}
function fixture(adapter?:ProviderAdapter,db=':memory:') {
  const scratch=temp();const store=new Store(db);const registry=new Registry(store);const broker=new ToolBroker(store,join(scratch.path,'tools'));const calls:ProviderRequest[]=[];const engine=new Engine(store,registry,broker,()=>adapter??fake(calls));
  const room:Room={id:randomUUID(),name:'Research A',context:'ROOM_A_PRIVATE_CONTEXT',createdAt:new Date().toISOString()};store.put('rooms',room);const thread:Thread={id:randomUUID(),roomId:room.id,title:'Main topic',createdAt:room.createdAt};store.put('threads',thread);
  return {store,registry,broker,engine,calls,room,thread,close:async()=>{await engine.stop();store.close();scratch.clean();}};
}
const participants=[{id:'alpha',modelId:'mock-alpha',label:'Alpha',role:'analyst'},{id:'beta',modelId:'mock-beta',label:'Beta',role:'reviewer'}];
function create(f:ReturnType<typeof fixture>,extra:Record<string,unknown>={}){return f.engine.create(f.thread.id,{prompt:'Evaluate this proposal; @unselected must not run',mode:'panel',participants,requestKey:randomUUID(),...extra});}
async function done(f:ReturnType<typeof fixture>,id:string){await until(()=>['completed','failed','blocked','cancelled','interrupted'].includes(f.store.require<Run>('runs',id).state));return f.store.require<Run>('runs',id);}

test('WAL migration, transaction rollback, immutable snapshots, persistence and one owner',async()=>{
  const scratch=temp();const path=join(scratch.path,'forum.sqlite');const store=new Store(path);
  assert.equal(store.db.prepare('PRAGMA journal_mode').get()?.journal_mode,'wal');assert.equal(store.db.prepare('SELECT version FROM migrations').get()?.version,1);
  assert.throws(()=>new Store(path),/already owned/);
  const room:Room={id:'r',name:'Durable',context:'stored',createdAt:new Date().toISOString()};store.put('rooms',room);
  assert.throws(()=>store.tx(()=>{store.put('rooms',{...room,id:'rollback'});store.event('test',{},{roomId:'r'});throw new Error('rollback');}));assert.equal(store.get('rooms','rollback'),undefined);assert.equal(store.cursor(),0);
  const snap:ContextSnapshot={id:'s',roomId:'r',threadId:'t',messageIds:[],projectContext:'stored',instruction:'work',createdAt:room.createdAt};
  store.put('threads',{id:'t',roomId:'r',title:'t',createdAt:room.createdAt});store.put('snapshots',snap);assert.throws(()=>store.put('snapshots',snap),/immutable/);store.close();
  const reopened=new Store(path);assert.equal(reopened.require<Room>('rooms','r').context,'stored');assert.deepEqual(reopened.require('snapshots','s'),snap);reopened.close();scratch.clean();
});

test('panel invokes only selected instances and server assigns origin, references and artifacts',async()=>{
  const f=fixture();try{f.engine.start();const run=create(f,{participants:[...participants,{id:'alpha-2',modelId:'mock-alpha',label:'Alpha second instance',role:'independent'}]});assert.equal((await done(f,run.id)).state,'completed');
    assert.equal(f.calls.length,3);assert.deepEqual(new Set(f.calls.map(c=>c.metadata.participantId)),new Set(['alpha','beta','alpha-2']));
    const messages=f.store.list<Message>('messages',{runId:run.id});assert.equal(messages.length,3);assert.ok(messages.every(m=>m.origin==='agent'&&m.status==='complete'&&m.replyTo===run.promptMessageId&&m.references.includes(run.promptMessageId)));
    assert.equal(f.store.list<Artifact>('artifacts',{runId:run.id}).length,3);assert.equal(f.store.list<UsageRecord>('usage',{runId:run.id}).length,3);
    assert.ok(f.calls.every(c=>c.messages.some(m=>m.content.includes('ROOM_A_PRIVATE_CONTEXT'))));
  }finally{await f.close();}
});

test('roundtable feeds previous contributions to bounded rounds; debate adds verdict',async()=>{
  const f=fixture();try{f.engine.start();const run=create(f,{mode:'roundtable',limits:{rounds:2}});assert.equal((await done(f,run.id)).state,'completed');assert.equal(f.calls.length,4);
    const secondRound=f.calls.filter(c=>c.metadata.instruction.includes('round 2'));assert.equal(secondRound.length,2);assert.ok(secondRound.every(c=>c.messages.filter(m=>m.role==='assistant').length===2));
    const debate=create(f,{mode:'debate',limits:{rounds:1}});assert.equal((await done(f,debate.id)).state,'completed');assert.equal(f.store.list<Job>('jobs',{runId:debate.id}).filter(j=>j.phase==='verdict').length,1);
  }finally{await f.close();}
});

test('shared roundtable ancestors appear once in chronological order without current-round siblings', async () => {
  const f = fixture();
  try {
    f.engine.start();
    const run = create(f, { mode: 'roundtable', limits: { rounds: 4, maxConcurrent: 1 } });
    assert.equal((await done(f, run.id)).state, 'completed');
    const jobs = f.store.list<Job>('jobs', { runId: run.id });
    const messages = f.store.list<Message>('messages', { runId: run.id });
    assert.equal(f.calls.length, 8);
    assert.equal(messages.length, 8);
    for (const [i, message] of messages.entries()) {
      const prior = messages.slice(0, 2 * Math.floor(i / 2));
      const ids = [run.promptMessageId, ...prior.map(m => m.id)];
      assert.deepEqual(message.references, ids);
      assert.deepEqual(f.store.require<ContextSnapshot>('snapshots', jobs[i]!.snapshotId!).messageIds, ids);
      const inputs = f.calls[i]!.messages.slice(1);
      assert.equal(inputs.length, ids.length);
      ids.forEach((id, j) => assert.ok(inputs[j]!.content.includes('message=' + id + ']')));
    }
  } finally { await f.close(); }
});

test('idle scheduler skips history but detects a deferred write and wakes at the due time without another write', async t => {
  const f = fixture();
  try {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
    const scans = t.mock.method(f.store, 'schedulableRuns');
    f.engine.start();
    t.mock.timers.tick(200);
    assert.equal(scans.mock.callCount(), 1);
    const run = f.engine.create(f.thread.id, {
      prompt: 'Deferred work', mode: 'manual', participants: [participants[0]], requestKey: randomUUID(),
    }, false);
    const job = f.store.list<Job>('jobs', { runId: run.id })[0]!;
    f.store.put('jobs', { ...job, availableAt: Date.now() + 400 });
    t.mock.timers.tick(40);
    assert.equal(scans.mock.callCount(), 2);
    t.mock.timers.tick(320);
    assert.equal(scans.mock.callCount(), 2);
    assert.equal(f.calls.length, 0);
    t.mock.timers.tick(40);
    assert.equal(f.calls.length, 1);
    t.mock.timers.reset();
    assert.equal((await done(f, run.id)).invocations, 1);
  } finally { await f.close(); }
});

test('structured delegation reaches intended selected workers and lead synthesizes results',async()=>{
  const f=fixture();try{f.engine.start();const run=create(f,{mode:'delegation'});assert.equal((await done(f,run.id)).state,'completed');const jobs=f.store.list<Job>('jobs',{runId:run.id});assert.deepEqual(jobs.map(j=>j.phase),['plan','worker','synthesis']);assert.equal(jobs[1]?.participantId,'beta');
    const messages=f.store.list<Message>('messages',{runId:run.id});const plan=messages.find(m=>m.kind==='task_request')!;const worker=messages.find(m=>m.kind==='task_result')!;const synthesis=messages.find(m=>m.kind==='synthesis')!;assert.equal(worker.replyTo,plan.id);assert.ok(synthesis.references.includes(worker.id));assert.equal(synthesis.participantId,'alpha');
    assert.ok(f.calls.at(-1)?.messages.some(m=>m.content.includes('Investigate assigned work for beta')));
  }finally{await f.close();}
});

test('manual selection does not dispatch mentioned participants; contexts stay inside room',async()=>{
  const f=fixture();try{
    const room:Room={id:randomUUID(),name:'Other',context:'ROOM_B_SECRET',createdAt:new Date().toISOString()};f.store.put('rooms',room);const thread:Thread={id:randomUUID(),roomId:room.id,title:'secret',createdAt:room.createdAt};f.store.put('threads',thread);f.store.put<Message>('messages',{id:randomUUID(),roomId:room.id,threadId:thread.id,origin:'user',kind:'message',content:'OTHER_ROOM_MESSAGE_SECRET',references:[],status:'complete',createdAt:room.createdAt});
    f.engine.start();const run=create(f,{mode:'manual',participants:[participants[0]]});assert.equal((await done(f,run.id)).state,'completed');assert.equal(f.calls.length,1);assert.ok(!JSON.stringify(f.calls[0]?.messages).includes('ROOM_B_SECRET'));assert.ok(!JSON.stringify(f.calls[0]?.messages).includes('OTHER_ROOM_MESSAGE_SECRET'));
  }finally{await f.close();}
});

test('pause prevents future work, resume continues; cancellation stops future rounds',async()=>{
  const calls:ProviderRequest[]=[];const f=fixture(fake(calls,{delay:150}));try{f.engine.start();const run=create(f,{mode:'roundtable',limits:{rounds:3,maxConcurrent:1}});f.engine.control(run.id,'pause');await until(()=>f.engine.active.size===0);assert.equal(calls.length,1);assert.equal(f.store.require<Run>('runs',run.id).state,'paused');f.engine.control(run.id,'resume');await until(()=>calls.length===2);f.engine.control(run.id,'cancel');await until(()=>f.engine.active.size===0);assert.equal(f.store.require<Run>('runs',run.id).state,'cancelled');await delay(200);assert.equal(calls.length,2);
  }finally{await f.close();}
});

test('bounded retry, sanitized failure, timeout, and repeated conversation termination',async()=>{
  const calls:ProviderRequest[]=[];const f=fixture(fake(calls,{failures:1}));try{f.engine.start();const run=create(f,{participants:[participants[0]],limits:{maxRetries:1}});assert.equal((await done(f,run.id)).state,'completed');assert.equal(calls.length,2);assert.equal(f.store.list<UsageRecord>('usage',{runId:run.id}).length,2);}finally{await f.close();}
  const hanging:ProviderAdapter={id:'mock',invoke:async()=>new Promise(()=>{})};const timed=fixture(hanging);try{timed.engine.start();const run=create(timed,{participants:[participants[0]],limits:{timeoutMs:100}});assert.equal((await done(timed,run.id)).state,'failed');assert.match(timed.store.list<Job>('jobs',{runId:run.id})[0]!.error!,/timeout/);}finally{await timed.close();}
  const repeated=fixture(fake([],{repeat:true}));try{repeated.engine.start();const run=create(repeated,{mode:'roundtable',participants:[participants[0]],limits:{rounds:5}});assert.equal((await done(repeated,run.id)).state,'blocked');assert.equal(repeated.store.require<Run>('runs',run.id).invocations,2);assert.match(repeated.store.require<Run>('runs',run.id).blocker!,/Repeated/);}finally{await repeated.close();}
});

test('interrupted work survives database restart and explicit resume preserves uncertain usage',async()=>{
  const scratch=temp();const path=join(scratch.path,'recovery.sqlite');const first=fixture(fake([],{delay:300}),path);first.engine.start();const run=create(first,{participants:[participants[0]]});await first.close();
  const second=fixture(undefined,path);try{second.engine.start();assert.equal(second.store.require<Run>('runs',run.id).state,'interrupted');assert.equal(second.store.list<Message>('messages',{threadId:run.threadId}).length,2);second.engine.control(run.id,'resume');assert.equal((await done(second,run.id)).state,'completed');assert.equal(second.store.list<UsageRecord>('usage',{runId:run.id}).length,2);assert.equal(second.store.list<UsageRecord>('usage',{runId:run.id})[0]?.estimated,true);}finally{await second.close();scratch.clean();}
});

test('state derives job scope from the parent run across threads and preserves insertion order', async () => {
  const scratch = temp();
  const { app, engine, store } = await createApp({ dbPath: ':memory:', workspaceRoot: scratch.path, startScheduler: false });
  try {
    const a = randomUUID(), b = randomUUID();
    for (const id of [a, b]) store.put('rooms', { id, name: id, context: '', createdAt: new Date().toISOString() });
    const runs = [a, b, a].map(roomId => {
      const id = randomUUID();
      store.put('threads', { id, roomId, title: id, createdAt: new Date().toISOString() });
      return engine.create(id, { mode: 'panel', prompt: 'Scope', participants, requestKey: randomUUID() }, false);
    });
    const jobs = store.list<Job>('jobs');
    assert.equal(jobs.length, 6);
    const state = async (query: string) => {
      const response = await app.inject('/api/state' + query);
      assert.equal(response.statusCode, 200);
      return response.json<{ jobs: Job[] }>().jobs;
    };
    assert.deepEqual(await state(''), []);
    assert.deepEqual(await state('?roomId=' + a + '&threadId=' + runs[0]!.threadId), [...jobs.slice(0, 2), ...jobs.slice(4)]);
    assert.deepEqual(await state('?roomId=' + b), jobs.slice(2, 4));
    assert.equal(store.list('usage').length, 0);
  } finally { await app.close(); scratch.clean(); }
});

test('actual API validates hierarchy, deduplicates runs, serves scoped snapshots and routing policy',async()=>{
  const scratch=temp();const {app,engine}=await createApp({dbPath:':memory:',workspaceRoot:scratch.path,startScheduler:false});
  try{
    const roomResponse=await app.inject({method:'POST',url:'/api/rooms',payload:{name:'API room',context:'private'}});assert.equal(roomResponse.statusCode,201);const room=roomResponse.json<Room>();
    const threadResponse=await app.inject({method:'POST',url:`/api/rooms/${room.id}/threads`,payload:{title:'Topic'}});assert.equal(threadResponse.statusCode,201);const thread=threadResponse.json<Thread>();
    const payload={prompt:'Hello',mode:'panel',participants,requestKey:randomUUID()};const response=await app.inject({method:'POST',url:`/api/threads/${thread.id}/runs`,payload});assert.equal(response.statusCode,201);const run=response.json<Run>();const duplicate=await app.inject({method:'POST',url:`/api/threads/${thread.id}/runs`,payload});assert.equal(duplicate.json<Run>().id,run.id);
    assert.equal((await app.inject({method:'POST',url:`/api/threads/${thread.id}/runs`,payload:{...payload,prompt:'Different'}})).statusCode,409);
    assert.equal((await app.inject(`/api/state?threadId=${thread.id}`)).statusCode,404);
    const state=(await app.inject(`/api/state?roomId=${room.id}&threadId=${thread.id}`)).json<{messages:Message[];models:unknown[]}>();assert.ok(state.messages.some(m=>m.content==='Hello'));assert.ok(state.models.length>=4);
    const routing=await app.inject({method:'POST',url:'/api/route',payload:{task:'science',risk:'high',verification:true}});assert.equal(routing.statusCode,200);assert.notEqual(routing.json<{modelId:string;reviewerModelId:string}>().modelId,routing.json<{reviewerModelId:string}>().reviewerModelId);
    assert.equal((await app.inject({method:'PUT',url:'/api/routing',payload:{costWeight:2,latencyWeight:1,qualityWeight:3}})).statusCode,200);assert.equal((await app.inject('/api/routing')).json<{costWeight:number}>().costWeight,2);
    await engine.stop();
  }finally{await app.close();scratch.clean();}
});
