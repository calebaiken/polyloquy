import { randomUUID } from 'node:crypto';
import { Store } from '../../server/storage.js';
import { Registry } from '../../server/registry.js';
import { Engine } from '../../server/orchestration.js';
import { ToolBroker } from '../../server/tools.js';
import type { Room, Thread } from '../../shared/types.js';

const [dbPath,toolRoot]=process.argv.slice(2);if(!dbPath||!toolRoot)throw new Error('Fixture paths required');
const store=new Store(dbPath);const registry=new Registry(store);
const model=registry.get('mock-alpha');model.pricing={inputPerMillion:1,outputPerMillion:1};registry.save(model);
const room:Room={id:randomUUID(),name:'Owned crash fixture',context:'Immutable crash context',createdAt:new Date().toISOString()};store.put('rooms',room);
const thread:Thread={id:randomUUID(),roomId:room.id,title:'Crash recovery',createdAt:room.createdAt};store.put('threads',thread);
const engine=new Engine(store,registry,new ToolBroker(store,toolRoot),()=>({id:'mock',async invoke(request){request.onDelta('Durable partial output before forced fixture exit.');return new Promise(()=>{});}}));
engine.start();
const run=engine.create(thread.id,{prompt:'Exercise real process crash recovery without remote inference.',mode:'manual',participants:[{modelId:model.id,label:'Crash worker',role:'bounded test worker'}],limits:{budgetUsd:10},requestKey:randomUUID()});
process.stdout.write(JSON.stringify({runId:run.id,roomId:room.id,threadId:thread.id})+'\n');
// Only the test parent owns and terminates this fixture. Do not install graceful-stop hooks.
setInterval(()=>{},1000);
