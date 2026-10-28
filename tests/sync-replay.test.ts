import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createApp } from '../server/app.js';
import type { ReplayPage, Room } from '../shared/types.js';

test('JSON catch-up paginates more than 500 durable events with scoped, ordered, repeatable cursors',async()=>{
  const root=mkdtempSync(join(tmpdir(),'polyloquy-replay-'));
  const {app,store}=await createApp({dbPath:':memory:',workspaceRoot:root,startScheduler:false});
  try{
    const room:Room={id:randomUUID(),name:'Agency project',context:'',createdAt:new Date().toISOString()};
    const other:Room={...room,id:randomUUID(),name:'Separate project'};
    store.put('rooms',room);store.put('rooms',other);
    const expected:number[]=[];
    store.tx(()=>{for(let n=0;n<501;n++){
      expected.push(store.event('sync.fixture',{sequence:n},{roomId:room.id}).id);
      if(n%71===0)store.event('sync.fixture',{privateOtherRoom:true},{roomId:other.id});
    }});
    const head=store.cursor();let after=0;const received:number[]=[];const sizes:number[]=[];
    for(;;){
      const response=await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}&limit=200`});
      assert.equal(response.statusCode,200);
      const page=response.json<ReplayPage>();
      assert.equal(page.protocolVersion,1);assert.equal(page.roomId,room.id);assert.equal(page.headCursor,head);
      assert.ok(page.events.every(event=>event.roomId===room.id&&event.id>after));
      assert.ok(page.events.every((event,index)=>!index||event.id>page.events[index-1]!.id));
      assert.equal(page.nextCursor,page.events.at(-1)?.id??after);
      const repeated=(await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}&limit=200`})).json<ReplayPage>();
      assert.deepEqual(repeated,page,'A repeated catch-up read cannot consume or mutate delivery state');
      received.push(...page.events.map(event=>event.id));sizes.push(page.events.length);after=page.nextCursor;
      if(!page.hasMore)break;
    }
    assert.deepEqual(sizes,[200,200,101]);assert.deepEqual(received,expected);assert.equal(new Set(received).size,501);
    assert.ok(expected.some((id,index)=>index>0&&id!==expected[index-1]!+1),'Room cursors must allow global ID gaps');
    const empty=(await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}`})).json<ReplayPage>();
    assert.deepEqual(empty.events,[]);assert.equal(empty.nextCursor,after);assert.equal(empty.hasMore,false);assert.equal(store.cursor(),head);
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}
});

test('catch-up rejects invalid or future cursors and retains the local Host/Origin boundary',async()=>{
  const root=mkdtempSync(join(tmpdir(),'polyloquy-replay-'));
  const {app,store}=await createApp({dbPath:':memory:',workspaceRoot:root,startScheduler:false});
  try{
    const room:Room={id:randomUUID(),name:'Scope',context:'',createdAt:new Date().toISOString()};store.put('rooms',room);
    const base=`/api/events/replay?roomId=${room.id}`;
    for(const suffix of ['&after=-1','&after=1.5','&after=NaN','&after=9007199254740992','&limit=0','&limit=501','&limit=1.5','&unexpected=true'])assert.equal((await app.inject({url:base+suffix})).statusCode,400,suffix);
    assert.equal((await app.inject({url:'/api/events/replay'})).statusCode,400);
    assert.equal((await app.inject({url:'/api/events/replay?roomId=unknown'})).statusCode,404);
    assert.equal((await app.inject({url:base+'&after=1'})).statusCode,409);
    assert.equal((await app.inject({url:base,headers:{host:'foreign.example'}})).statusCode,403);
    assert.equal((await app.inject({url:base,headers:{origin:'https://foreign.example'}})).statusCode,403);
    assert.equal((await app.inject({url:base,headers:{'sec-fetch-site':'cross-site'}})).statusCode,403);
    assert.equal(store.cursor(),0,'Rejected and successful reads must not create state');
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}
});
