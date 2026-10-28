import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';
import type { Approval, AuditEvent, Job, Message, Run, Room, Thread } from '../shared/types.js';

const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(fn:()=>boolean){const end=Date.now()+6000;while(!fn()){if(Date.now()>end)throw new Error('Condition timeout');await delay(10);}}
test('actual HTTP SSE streams live snapshots, reconnects from Last-Event-ID and preserves room/message integrity',async()=>{
  const root=mkdtempSync(join(tmpdir(),'forum-stream-'));const {app,store}=await createApp({dbPath:join(root,'data.sqlite'),workspaceRoot:join(root,'tools')});const address=await app.listen({host:'127.0.0.1',port:0});
  const json=async<T>(path:string,payload:unknown):Promise<T>=>{const r=await fetch(address+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const text=await r.text();assert.ok(r.ok,text);return JSON.parse(text) as T;};
  const ac=new AbortController();let replayAc:AbortController|undefined;
  try{
    const room=await json<Room>('/api/rooms',{name:'Streaming room'});const thread=await json<Thread>(`/api/rooms/${room.id}/threads`,{title:'HTTP stream'});
    const other=await json<Room>('/api/rooms',{name:'Isolated room'});await json<Thread>(`/api/rooms/${other.id}/threads`,{title:'Do not leak'});
    const stream=await fetch(`${address}/api/events?roomId=${room.id}&after=0`,{signal:ac.signal});assert.equal(stream.headers.get('content-type'),'text/event-stream');const reader=stream.body!.getReader();const events:AuditEvent[]=[];let buffer='';const decoder=new TextDecoder();
    const read=async()=>{try{for(;;){const result=await reader.read();if(result.done)break;buffer+=decoder.decode(result.value,{stream:true});let split:number;while((split=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,split);buffer=buffer.slice(split+2);const data=frame.split('\n').find(l=>l.startsWith('data: '));if(data)events.push(JSON.parse(data.slice(6)) as AuditEvent);}}}catch(error){if(!ac.signal.aborted)throw error;}};
    const reading=read();const run=await json<Run>(`/api/threads/${thread.id}/runs`,{prompt:'Explain a bounded streaming test.',mode:'panel',participants:[{modelId:'mock-alpha',label:'Alpha',role:'analyst'},{modelId:'mock-beta',label:'Beta',role:'reviewer'}],requestKey:randomUUID()});
    await until(()=>events.some(e=>e.type==='run.updated'&&(e.data as Run).id===run.id&&(e.data as Run).state==='completed'));
    assert.ok(events.every(e=>e.roomId===room.id&&typeof e.id==='number'));assert.ok(events.every((e,i)=>!i||e.id>events[i-1]!.id));
    const partials=events.filter(e=>e.type==='message.updated'&&(e.data as Message).origin==='agent'&&(e.data as Message).status==='streaming'&&(e.data as Message).content.length>0);assert.ok(partials.length>=2);
    const finalMessages=store.list<Message>('messages',{runId:run.id});assert.equal(finalMessages.length,2);for(const m of finalMessages){const updates=events.filter(e=>e.type==='message.updated'&&(e.data as Message).id===m.id).map(e=>e.data as Message);assert.equal(updates.at(-1)?.content,m.content);assert.equal(updates.at(-1)?.status,'complete');assert.ok(updates.filter(m=>m.status==='streaming').every(p=>m.content.startsWith(p.content)));}
    const cursor=events.find(e=>e.type==='message.updated'&&(e.data as Message).origin==='agent')!.id;ac.abort();await reading;
    replayAc=new AbortController();const replay=await fetch(`${address}/api/events?roomId=${room.id}&after=0`,{headers:{'Last-Event-ID':String(cursor)},signal:replayAc.signal});const replayReader=replay.body!.getReader();let replayText='';const expected=store.replay(room.id,cursor);const end=Date.now()+3000;
    while((replayText.match(/data: /g)??[]).length<expected.length){assert.ok(Date.now()<end);const chunk=await replayReader.read();replayText+=decoder.decode(chunk.value,{stream:true});}
    const replayed=replayText.split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)) as AuditEvent);assert.deepEqual(replayed.map(e=>e.id),expected.map(e=>e.id));assert.ok(replayed.every(e=>e.id>cursor&&e.roomId===room.id));
  }finally{ac.abort();replayAc?.abort();await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));rmSync(root,{recursive:true,force:true});}
});

test('mock tools pause for exact approval, preserve native tool identity and resume without repeated actions',async()=>{
  const root=mkdtempSync(join(tmpdir(),'forum-tool-loop-'));const {app,engine,store,broker}=await createApp({dbPath:':memory:',workspaceRoot:root});try{
    const room:Room={id:randomUUID(),name:'Tools',context:'',createdAt:new Date().toISOString()};store.put('rooms',room);const thread:Thread={id:randomUUID(),roomId:room.id,title:'Tools',createdAt:room.createdAt};store.put('threads',thread);
    const run=engine.create(thread.id,{prompt:'Please save a result [tool:artifact]',mode:'manual',participants:[{modelId:'mock-alpha',label:'Writer',role:'worker'}],requestKey:randomUUID()});await until(()=>store.require<Run>('runs',run.id).state==='waiting_approval');const approval=store.list<Approval>('approvals',{runId:run.id})[0]!;assert.equal(approval.state,'pending');assert.equal(store.list('artifacts',{runId:run.id}).length,0);const job=store.list<Job>('jobs',{runId:run.id})[0]!;assert.equal(job.continuation?.[0]?.toolCalls?.[0]?.id,'mock-tool-1');
    broker.decide(approval.id,'approve');engine.tick();await until(()=>store.require<Run>('runs',run.id).state==='completed');const final=store.list<Job>('jobs',{runId:run.id})[0]!;assert.equal(final.continuation?.find(m=>m.role==='tool')?.toolCallId,'mock-tool-1');assert.equal(store.list<Approval>('approvals',{runId:run.id}).length,1);assert.equal(store.require<Run>('runs',run.id).invocations,2);assert.throws(()=>broker.decide(approval.id,'approve'));
    const routed=engine.create(thread.id,{prompt:'Analyze and independently verify.',mode:'panel',selection:'automatic',routing:{task:'science',risk:'high',verification:true},participants:[],requestKey:randomUUID()});await until(()=>store.require<Run>('runs',routed.id).state==='completed');const routedJobs=store.list<Job>('jobs',{runId:routed.id});assert.equal(routedJobs.length,2);assert.equal(routedJobs[1]?.phase,'verdict');assert.deepEqual(routedJobs[1]?.dependsOn,[routedJobs[0]!.id]);assert.notEqual(routed.participants[0]?.modelId,routed.participants[1]?.modelId);
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())));rmSync(root,{recursive:true,force:true});}
});
