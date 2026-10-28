import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { Agent, Message, ReplayPage, Room, Run, Thread } from '../shared/types.js';
import type { ForumState } from '../web/api.js';

interface Wire {id?:number;ok?:boolean;value?:unknown;error?:string;kind?:string;pid?:number;address?:string;state?:string;runId?:string;connections?:number;invocations?:number}
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
class Peer {
  readonly child:ChildProcess;readonly events:Wire[]=[];readonly exited:Promise<void>;
  private sequence=0;private stderr='';private failure='';
  private pending=new Map<number,{accept:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  constructor(file:string,args:string[],heap:number){
    const env:NodeJS.ProcessEnv={NODE_OPTIONS:''};
    for(const key of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','ComSpec'])if(process.env[key])env[key]=process.env[key];
    this.child=spawn(process.execPath,[`--max-old-space-size=${heap}`,'--import','tsx',fileURLToPath(new URL(file,import.meta.url)),...args],{env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
    this.child.stderr!.on('data',chunk=>{this.stderr=(this.stderr+String(chunk)).slice(-1200);});
    this.child.on('error',error=>{this.failure=error.message;});
    this.child.on('message',(message:Wire)=>{
      if(message.id!==undefined){const pending=this.pending.get(message.id);if(pending){clearTimeout(pending.timer);this.pending.delete(message.id);if(message.ok)pending.accept(message.value);else pending.reject(new Error(message.error??'Fixture RPC failed'));}}
      else this.events.push(message);
    });
    this.exited=new Promise(resolveExit=>this.child.once('exit',()=>{for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(new Error('Owned fixture exited'));}this.pending.clear();resolveExit();}));
  }
  async wait(predicate:(event:Wire)=>boolean):Promise<Wire>{
    const end=Date.now()+15000;
    for(;;){const event=this.events.find(predicate);if(event)return event;if(this.failure||this.child.exitCode!==null||this.child.signalCode!==null)throw new Error(`Owned fixture stopped: ${this.failure} ${this.stderr}`);assert.ok(Date.now()<end,`Owned fixture timeout: ${this.stderr}`);await delay(10);}
  }
  rpc<T>(op:string,data:Record<string,unknown>={}):Promise<T>{
    const id=++this.sequence;
    return new Promise((accept,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Owned fixture RPC timeout'));},10000);
      this.pending.set(id,{accept:value=>accept(value as T),reject,timer});
      this.child.send({id,op,...data},error=>{if(error){clearTimeout(timer);this.pending.delete(id);reject(error);}});
    });
  }
  async stop(){
    if(this.child.exitCode!==null||this.child.signalCode!==null)return;
    if(this.child.connected)await this.rpc('stop').catch(()=>{});
    const finished=await Promise.race([this.exited.then(()=>true),delay(3000).then(()=>false)]);
    if(!finished){this.child.kill('SIGKILL');await this.exited;}
  }
}
interface Projection {online:boolean;stale:boolean;state:ForumState;draft:string}

test('separate agency runtime completes with both clients exited, then shared state/replay/idempotency and offline drafts converge',async t=>{
  const root=mkdtempSync(join(tmpdir(),'polyloquy-agency-'));const peers:Peer[]=[];
  const server=new Peer('./fixtures/agency-server.ts',[join(root,'agency.sqlite'),join(root,'tools')],96);peers.push(server);
  try{
    const runtime=await server.wait(event=>event.kind==='ready');assert.ok(runtime.address);assert.ok(runtime.pid);
    const client=async(name:string)=>{const peer=new Peer('./fixtures/agency-client.ts',[runtime.address!,join(root,name+'.json')],64);peers.push(peer);const ready=await peer.wait(event=>event.kind==='ready');assert.notEqual(ready.pid,runtime.pid);return peer;};
    const desktop=await client('desktop');const mobile=await client('mobile');assert.notEqual(desktop.child.pid,mobile.child.pid);
    const room=await desktop.rpc<Room>('request',{path:'/api/rooms',method:'POST',body:{name:'Shared agency proof'}});
    const thread=await desktop.rpc<Thread>('request',{path:`/api/rooms/${room.id}/threads`,method:'POST',body:{title:'One authoritative discussion'}});
    const agent=await desktop.rpc<Agent>('request',{path:`/api/rooms/${room.id}/agents`,method:'POST',body:{modelId:'mock-alpha',label:'Agency researcher',role:'Analyst',context:'Shared context stays on the server.'}});
    for(const peer of [desktop,mobile])await peer.rpc('select',{roomId:room.id,threadId:thread.id});
    await desktop.rpc('draft',{draft:'Desktop draft remains local until sent.'});await mobile.rpc('draft',{draft:'Mobile draft remains local until sent.'});
    const beforeDesktop=await desktop.rpc<Projection>('snapshot');const beforeMobile=await mobile.rpc<Projection>('snapshot');
    assert.deepEqual(beforeDesktop.state,beforeMobile.state);assert.equal(beforeDesktop.state.agents[0]?.id,agent.id);
    const payload={prompt:'Produce one bounded shared-agency result.',mode:'panel',participants:[{agentId:agent.id}],requestKey:randomUUID()};
    const uncertain=await desktop.rpc<{uncertain:boolean}>('request',{path:`/api/threads/${thread.id}/runs`,method:'POST',body:payload,discardResponse:true});assert.equal(uncertain.uncertain,true);
    const active=await mobile.rpc<Projection>('snapshot');const run=active.state.runs[0]!;assert.ok(run);assert.ok(['queued','running'].includes(run.state));
    await server.wait(event=>event.kind==='run'&&event.runId===run.id&&event.state==='running');
    await Promise.all([desktop.stop(),mobile.stop()]);
    assert.notEqual(desktop.child.exitCode,null);assert.notEqual(mobile.child.exitCode,null);
    // No network consumer is connected here. IPC observes the independent server's own completion event.
    const completed=await server.wait(event=>event.kind==='run'&&event.runId===run.id&&event.state==='completed');
    assert.equal(completed.connections,0);assert.equal(completed.invocations,1);
    const desktopAgain=await client('desktop');const mobileAgain=await client('mobile');
    const recoveredDesktop=await desktopAgain.rpc<Projection>('snapshot');const recoveredMobile=await mobileAgain.rpc<Projection>('snapshot');
    assert.equal(recoveredDesktop.online,true);assert.deepEqual(recoveredDesktop.state,recoveredMobile.state);
    assert.equal(recoveredDesktop.state.runs[0]?.id,run.id);assert.equal(recoveredDesktop.state.runs[0]?.state,'completed');
    const messages=recoveredDesktop.state.messages as Message[];
    assert.equal(messages.filter(message=>message.origin==='user').length,1);assert.equal(messages.filter(message=>message.agentId===agent.id&&message.status==='complete').length,1);
    assert.equal(recoveredDesktop.draft,'Desktop draft remains local until sent.');assert.equal(recoveredMobile.draft,'Mobile draft remains local until sent.');
    let cursor=beforeDesktop.state.eventCursor;const replayed:number[]=[];let pages=0;let sawCompleted=false;
    for(;;){const page=await desktopAgain.rpc<ReplayPage>('request',{path:`/api/events/replay?roomId=${room.id}&after=${cursor}&limit=3`});assert.ok(page.events.every(event=>event.roomId===room.id&&event.id>cursor));replayed.push(...page.events.map(event=>event.id));sawCompleted ||= page.events.some(event=>event.type==='run.updated'&&(event.data as Run).id===run.id&&(event.data as Run).state==='completed');cursor=page.nextCursor;pages++;if(!page.hasMore)break;assert.ok(pages<100);}
    assert.ok(pages>1);assert.ok(sawCompleted);assert.equal(new Set(replayed).size,replayed.length);assert.ok(replayed.every((id,index)=>!index||id>replayed[index-1]!));
    const retried=await desktopAgain.rpc<Run>('retry');assert.equal(retried.id,run.id);assert.equal(retried.invocations,1);
    const afterRetry=await mobileAgain.rpc<Projection>('snapshot');assert.equal(afterRetry.state.runs.length,1);assert.equal(afterRetry.state.messages.length,messages.length);assert.equal(afterRetry.state.usage.length,1);
    await server.stop();
    const offline=await mobileAgain.rpc<Projection>('snapshot');assert.equal(offline.online,false);assert.equal(offline.stale,true);assert.equal(offline.state.runs[0]?.state,'completed');assert.equal(offline.draft,'Mobile draft remains local until sent.');
    t.diagnostic(JSON.stringify({proof:'process-level-transport-only',runtimePid:runtime.pid,initialClientPids:[desktop.child.pid,mobile.child.pid],reconnectedClientPids:[desktopAgain.child.pid,mobileAgain.child.pid],clientsExitedBeforeCompletion:true,connectionsAtCompletion:completed.connections,invocations:completed.invocations,replayPages:pages,replayedEvents:replayed.length,identicalSharedState:true,offlineCachedRead:true,persistedDrafts:true,nativeDeviceAcceptance:false,remoteSecurityAcceptance:false}));
  }finally{for(const peer of peers.toReversed())await peer.stop();assert.match(basename(root),/^polyloquy-agency-/);assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}
});
