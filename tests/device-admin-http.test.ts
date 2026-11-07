import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/storage.js';
import { agencyIdentity, bootstrapOwner, enrollOperatorDevice, resetSecurityEpoch, retryOperatorDeviceCleanup } from '../server/security.js';
import { CleanupFault, DeviceCleanupWorker, cleanupJob } from '../server/device-cleanup.js';
import { KeycloakDeviceAdmin } from '../server/keycloak-device-admin.js';

type TokenMode='normal'|'redirect'|'oversize'|'malformed'|'owner_scope'|'refresh'|'denied';
type AdminMode='normal'|'denied'|'mismatch'|'oversize'|'slow';
async function fixture() {
  const resource=randomUUID(),clientId=`polyloquy-device-${randomUUID()}`,managementId=`polyloquy-retirement-${randomUUID()}`;
  const secret='synthetic-management-password-fixture-only',token='synthetic.management.token';
  let tokenMode:TokenMode='normal',adminMode:AdminMode='normal',enabled=true,present=true,foreignCalls=0;
  const calls:{method:string;path:string;body:string}[]=[];
  const foreign=createServer((_req,res)=>{foreignCalls++;res.end('Unexpected foreign request');});
  await new Promise<void>(resolve=>foreign.listen(0,'127.0.0.1',resolve));
  const foreignAddress=foreign.address();assert(foreignAddress&&typeof foreignAddress!=='string');
  const server=createServer(async(req,res)=>{
    let body='';for await(const part of req){body+=String(part);if(body.length>4096){res.writeHead(413).end();return;}}
    calls.push({method:req.method??'',path:req.url??'',body});res.setHeader('content-type','application/json');
    if(req.url==='/realms/polyloquy/protocol/openid-connect/token'){
      if(req.method!=='POST'||req.headers.authorization!==`Basic ${Buffer.from(`${encodeURIComponent(managementId)}:${encodeURIComponent(secret)}`).toString('base64')}`){res.writeHead(401).end('{}');return;}
      if(new URLSearchParams(body).get('grant_type')!=='client_credentials'){res.writeHead(400).end('{}');return;}
      if(tokenMode==='redirect'){res.writeHead(302,{location:`http://127.0.0.1:${foreignAddress.port}/leak`}).end();return;}
      if(tokenMode==='denied'){res.writeHead(401).end('{}');return;}
      if(tokenMode==='oversize'){res.end(JSON.stringify({access_token:'x'.repeat(40000)}));return;}
      if(tokenMode==='malformed'){res.end('not-json');return;}
      res.end(JSON.stringify({access_token:token,token_type:'Bearer',expires_in:60,scope:tokenMode==='owner_scope'?'kc-admin-api polyloquy:owner':'kc-admin-api',...(tokenMode==='refresh'?{refresh_token:'forbidden-refresh'}:{})}));return;
    }
    if(req.headers.authorization!==`Bearer ${token}`){res.writeHead(401).end('{}');return;}
    if(req.url!==`/admin/realms/polyloquy/clients/${resource}`||adminMode==='denied'){res.writeHead(403).end('{}');return;}
    if(adminMode==='slow')return;
    if(!present){res.writeHead(404).end('{}');return;}
    if(req.method==='GET'){
      if(adminMode==='oversize'){res.end(JSON.stringify({padding:'x'.repeat(40000)}));return;}
      res.end(JSON.stringify({id:resource,clientId:adminMode==='mismatch'?`polyloquy-device-${randomUUID()}`:clientId,enabled}));return;
    }
    if(req.method==='PUT'){
      const input=JSON.parse(body) as unknown;
      if(JSON.stringify(input)!==JSON.stringify({enabled:false})){res.writeHead(400).end('{}');return;}
      enabled=false;res.writeHead(204).end();return;
    }
    if(req.method==='DELETE'){
      if(enabled){res.writeHead(409).end('{}');return;}present=false;res.writeHead(204).end();return;
    }
    res.writeHead(405).end('{}');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert(address&&typeof address!=='string');
  const issuer=`http://127.0.0.1:${address.port}/realms/polyloquy`,target={issuer,clientId,idpClientId:resource};
  const adapter=(allowPermanentRetirement=false)=>new KeycloakDeviceAdmin({issuer,clientId:managementId,secret,testLoopback:true,allowPermanentRetirement});
  return {issuer,target,calls,adapter,secret,token,
    tokenMode(mode:TokenMode){tokenMode=mode;},adminMode(mode:AdminMode){adminMode=mode;},
    state(){return {enabled,present,foreignCalls};},
    async close(){server.closeAllConnections();foreign.closeAllConnections();await Promise.all([new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())),new Promise<void>((resolve,reject)=>foreign.close(error=>error?reject(error):resolve()))]);},
  };
}
const reason=(expected:string)=>(error:unknown)=>error instanceof CleanupFault&&error.reason===expected;

test('fixed realm adapter uses only exact client GET, disable-only PUT and explicitly enabled retirement DELETE',async()=>{
  const h=await fixture();
  try{
    const adapter=h.adapter(true),signal=new AbortController().signal;
    assert.equal((await adapter.read(h.target,signal))?.enabled,true);
    await assert.rejects(adapter.retire(h.target,signal),reason('target_mismatch'));
    await adapter.disable(h.target,signal);assert.equal(h.state().enabled,false);
    await adapter.retire(h.target,signal);assert.equal(h.state().present,false);assert.equal(await adapter.read(h.target,signal),undefined);
    assert(h.calls.every(call=>call.path===`/admin/realms/polyloquy/clients/${h.target.idpClientId}`||call.path==='/realms/polyloquy/protocol/openid-connect/token'));
    assert.deepEqual(h.calls.filter(call=>call.method==='PUT').map(call=>JSON.parse(call.body)),[{enabled:false}]);
    const serialized=JSON.stringify(adapter);assert(!serialized.includes(h.secret));assert(!serialized.includes(h.token));
  }finally{await h.close();}
});

test('default retirement refusal remains durable until a deliberate trusted fixture opt-in and local retry',async()=>{
  const h=await fixture(),store=new Store(':memory:');let worker:DeviceCleanupWorker|undefined;
  try{
    bootstrapOwner(store,{issuer:h.issuer,subject:'fixture-owner'});
    const grant=enrollOperatorDevice(store,{clientId:h.target.clientId,label:'Fixture',idpClientId:h.target.idpClientId});resetSecurityEpoch(store);
    worker=new DeviceCleanupWorker(store,h.adapter(),()=>agencyIdentity(store),()=>Date.now()+1000);
    for(let n=0;n<3;n++)await worker.runOne();
    assert.equal(cleanupJob(store,grant.id)?.state,'blocked');assert.equal(cleanupJob(store,grant.id)?.lastError,'retirement_not_authorized');
    assert.deepEqual(h.state(),{enabled:false,present:true,foreignCalls:0});assert.equal(h.calls.filter(call=>call.method==='DELETE').length,0);
    await worker.stop();retryOperatorDeviceCleanup(store,{deviceId:grant.id});
    worker=new DeviceCleanupWorker(store,h.adapter(true),()=>agencyIdentity(store),()=>Date.now()+1000);
    for(let n=0;n<3;n++)await worker.runOne();
    assert.equal(cleanupJob(store,grant.id)?.state,'complete');assert.equal(h.state().present,false);
  }finally{await worker?.stop();store.close();await h.close();}
});

test('foreign realm/path/resource and mismatching representations never trigger a client mutation',async()=>{
  const h=await fixture();
  try{
    const adapter=h.adapter(true),signal=new AbortController().signal;
    for(const target of [{...h.target,issuer:'https://foreign.invalid/realms/other'},{...h.target,idpClientId:'../../other'}])await assert.rejects(adapter.disable(target,signal),reason('target_mismatch'));
    assert.equal(h.calls.length,0);
    await assert.rejects(adapter.read({...h.target,idpClientId:randomUUID()},signal),reason('permission_denied'));
    h.adminMode('mismatch');await assert.rejects(adapter.disable(h.target,signal),reason('target_mismatch'));
    h.adminMode('denied');await assert.rejects(adapter.retire(h.target,signal),reason('permission_denied'));
    assert.equal(h.calls.filter(call=>['PUT','DELETE'].includes(call.method)).length,0);
  }finally{await h.close();}
});

test('redirects, oversized/malformed token responses, owner scopes and refresh authority are rejected without leaking credentials',async()=>{
  const h=await fixture();
  try{
    const adapter=h.adapter(true),signal=new AbortController().signal;
    for(const mode of ['redirect','oversize','malformed','owner_scope','refresh','denied'] as const){h.tokenMode(mode);await assert.rejects(adapter.read(h.target,signal),error=>error instanceof CleanupFault&&!String(error).includes(h.secret));}
    assert.equal(h.state().foreignCalls,0);assert.equal(h.calls.filter(call=>call.path.startsWith('/admin/')).length,0);
    h.tokenMode('normal');h.adminMode('oversize');await assert.rejects(adapter.read(h.target,signal),reason('invalid_response'));
  }finally{await h.close();}
});

test('aborting an actual HTTP response settles the adapter call and cannot cause a mutation',async()=>{
  const h=await fixture();
  try{
    h.adminMode('slow');const started=performance.now();
    await assert.rejects(h.adapter(true).read(h.target,AbortSignal.timeout(100)),reason('timeout'));
    assert(performance.now()-started<1000);assert.equal(h.calls.filter(call=>['PUT','DELETE'].includes(call.method)).length,0);
  }finally{await h.close();}
});
