import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ForumState } from '../../web/api.js';

// Test-only transport consumer. This is not production native cache/credential code.
const [server,cachePath]=process.argv.slice(2);
if(!server||!cachePath||!process.send||new URL(server).hostname!=='127.0.0.1')throw new Error('Owned local client fixture arguments required');
interface Cache { server:string; roomId:string; threadId:string; draft:string; snapshot?:ForumState; intent?:{path:string;body:unknown} }
let cache:Cache={server,roomId:'',threadId:'',draft:''};
if(existsSync(cachePath)){const saved=JSON.parse(readFileSync(cachePath,'utf8')) as Cache;if(saved.server===server)cache=saved;}
const persist=()=>writeFileSync(cachePath,JSON.stringify(cache));
interface Command { id:number; op:string; path?:string; method?:string; body?:unknown; roomId?:string; threadId?:string; draft?:string; discardResponse?:boolean }
async function request(path:string,method='GET',body?:unknown){
  if(!path.startsWith('/api/'))throw new Error('Fixture accepts local API paths only');
  const response=await fetch(server+path,{method,headers:{connection:'close',...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
  const value:unknown=await response.json();if(!response.ok)throw new Error(`HTTP ${response.status}`);return value;
}
process.on('message',(message:Command)=>{void (async()=>{
  try{
    let value:unknown;
    if(message.op==='select'){
      if(!message.roomId||!message.threadId)throw new Error('Scope required');
      if(cache.roomId!==message.roomId||cache.threadId!==message.threadId)cache={server,roomId:message.roomId,threadId:message.threadId,draft:''};
      persist();value=true;
    }else if(message.op==='draft'){cache.draft=message.draft??'';persist();value=cache.draft;
    }else if(message.op==='snapshot'){
      try{cache.snapshot=await request(`/api/state?roomId=${encodeURIComponent(cache.roomId)}&threadId=${encodeURIComponent(cache.threadId)}`) as ForumState;persist();value={online:true,stale:false,state:cache.snapshot,draft:cache.draft};}
      catch{value={online:false,stale:true,state:cache.snapshot,draft:cache.draft};}
    }else if(message.op==='request'){
      if(!message.path)throw new Error('Path required');
      if(message.method==='POST'&&message.path.endsWith('/runs')){cache.intent={path:message.path,body:message.body};persist();}
      value=await request(message.path,message.method,message.body);
      if(message.discardResponse)value={uncertain:true};
    }else if(message.op==='retry'){
      if(!cache.intent)throw new Error('No persisted intent');value=await request(cache.intent.path,'POST',cache.intent.body);
    }else if(message.op==='stop'){
      persist();process.send?.({id:message.id,ok:true,value:true});setImmediate(()=>process.disconnect?.());return;
    }else throw new Error('Unknown fixture operation');
    process.send?.({id:message.id,ok:true,value});
  }catch{process.send?.({id:message.id,ok:false,error:'Client fixture operation failed'});}
})();});
process.send({kind:'ready',pid:process.pid});
