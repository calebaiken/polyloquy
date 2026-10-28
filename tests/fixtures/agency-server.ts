import { createApp } from '../../server/app.js';
import type { AuditEvent, Run } from '../../shared/types.js';

const [dbPath,workspaceRoot]=process.argv.slice(2);
if(!dbPath||!workspaceRoot||!process.send)throw new Error('Owned agency fixture arguments required');
const {app,store,registry}=await createApp({dbPath,workspaceRoot});
const model=registry.get('mock-alpha');registry.save({...model,latencyMs:2000});
const sockets=new Set<import('node:net').Socket>();
app.server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
store.events.on('event',(event:AuditEvent)=>{
  if(event.type!=='run.updated')return;
  const run=event.data as Run;
  if(run.state==='running'||run.state==='completed')process.send?.({kind:'run',state:run.state,runId:run.id,pid:process.pid,connections:sockets.size,invocations:run.invocations});
});
const address=await app.listen({host:'127.0.0.1',port:0});
process.send({kind:'ready',pid:process.pid,address});
let closing=false;
async function close(){if(closing)return;closing=true;await app.close();process.disconnect?.();}
process.on('message',(message:{id:number;op:string})=>{
  if(message.op==='stop'){process.send?.({id:message.id,ok:true,value:true});void close();}
});
process.once('disconnect',()=>{void close();});
