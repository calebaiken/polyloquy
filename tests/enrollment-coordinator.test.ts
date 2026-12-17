// Production JOSE/AgencySecurity against a signed local reference IdP; synthetic
// provisioning adapter only. No actual Keycloak/administrator/native acceptance.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
import {enrollmentTemp} from './enrollment-temp.fixture.js';
import {join,basename} from 'node:path';
import {performance} from 'node:perf_hooks';
import {SignJWT,exportJWK,generateKeyPair,type JWTPayload} from 'jose';
import {AgencySecurity,bootstrapOwner,enrollOperatorDevice,resetSecurityEpoch} from '../server/security.js';
import {DomainError,Store} from '../server/storage.js';
import {EnrollmentLedger} from '../server/enrollment.js';
import {EnrollmentCoordinator,type EnrollmentProvisionTarget} from '../server/enrollment-coordinator.js';
import {profileReadback} from './enrollment-profile.fixture.js';

const keys=await generateKeyPair('RS256');
const jwk={...await exportJWK(keys.publicKey),kid:'coordinator-reference-key',alg:'RS256',use:'sig'};
const status=(code:number)=>(error:unknown)=>error instanceof DomainError&&error.statusCode===code;
async function until(check:()=>boolean){const end=performance.now()+1500;while(!check()){if(performance.now()>=end)throw Error('Reference precondition unavailable');await new Promise(r=>setTimeout(r,5));}}
async function fixture(t:TestContext,dbPath=':memory:'){
 let clock=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>clock);
 let active=true,calls=0,creates=0,gate:Promise<void>|undefined;
 const secret='coordinator-reference-secret-only-32';
 const idp=createServer(async(req,res)=>{
  try{
   if(req.url==='/realms/reference/protocol/openid-connect/certs'){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));return;}
   if(req.url==='/realms/reference/protocol/openid-connect/token/introspect'){
    calls++;assert.equal(req.headers.authorization,`Basic ${Buffer.from(`polyloquy-api:${secret}`).toString('base64')}`);
    let body='';for await(const part of req){body+=String(part);if(body.length>16384)throw Error('Reference input too large');}
    const token=new URLSearchParams(body).get('token')!;
    const claims=JSON.parse(Buffer.from(token.split('.')[1]!,'base64url').toString()) as JWTPayload;
    if(gate)await gate;
    res.setHeader('content-type','application/json');res.end(JSON.stringify({active,sub:claims.sub,client_id:claims.azp,exp:claims.exp}));return;
   }
   res.statusCode=404;res.end();
  }catch{res.statusCode=500;res.end();}
 });
 await new Promise<void>(r=>idp.listen(0,'127.0.0.1',r));const address=idp.address();assert(address&&typeof address==='object');
 const issuer=`http://127.0.0.1:${address.port}/realms/reference`;
 const store=new Store(dbPath);let storeClosed=false;const stopStore=()=>{if(!storeClosed){store.close();storeClosed=true;}};
 const identity=bootstrapOwner(store,{issuer,subject:'reference-owner'});
 const device=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Reference existing owner'});
 const security=new AgencySecurity(store,{issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:secret,testLoopback:true});
 const ledger=new EnrollmentLedger(store,security);
 let create:(target:EnrollmentProvisionTarget,signal:AbortSignal)=>Promise<unknown>=async target=>profileReadback(target,randomUUID());
 const adapter={issuer,async create(target:EnrollmentProvisionTarget,signal:AbortSignal){creates++;return create(target,signal);}};
 const coordinator=new EnrollmentCoordinator(ledger,adapter);
 const headers={'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId};
 const input=()=>({requestKey:randomUUID(),label:'New installation',platform:'windows' as const,redirectUri:'http://127.0.0.1:49199/callback'});
 const token=async(patch:JWTPayload={})=>{const now=Math.floor(clock/1000);return new SignJWT({iss:issuer,sub:identity.subject,aud:'polyloquy-api',iat:now,exp:now+300,jti:randomUUID(),sid:'reference-session',typ:'Bearer',azp:device.clientId,scope:'openid polyloquy:owner',acr:'2',auth_time:now,...patch}).setProtectedHeader({alg:'RS256',kid:'coordinator-reference-key',typ:'JWT'}).sign(keys.privateKey);};
 t.after(async()=>{coordinator.close();idp.closeAllConnections();await new Promise<void>(r=>idp.close(()=>r()));await new Promise<void>(r=>setImmediate(r));stopStore();});
 return {store,stopStore,identity,device,security,ledger,coordinator,adapter,headers,input,token,get creates(){return creates;},get calls(){return calls;},get clock(){return clock;},advance(ms:number){clock+=ms;},setActive(value:boolean){active=value;},hold(value:Promise<void>|undefined){gate=value;},createWith(value:typeof create){create=value;},record(){const row=store.db.prepare('SELECT data FROM security_enrollments ORDER BY rowid DESC LIMIT 1').get();return row?JSON.parse(String(row.data)) as Record<string,unknown>:undefined;}};
}

test('signed existing owner gets one nonauthorizing ready operation and one private delivery',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,input=f.input();
 const ready=await f.coordinator.issue(authorization,f.headers,input);assert.equal(ready.state,'ready');assert.equal(ready.deliveryAvailable,true);
 assert.equal(f.creates,1);assert.equal(f.calls,2);assert.equal(f.ledger.hasOutstandingCreates(),false);
 assert.equal((await f.coordinator.issue(authorization,f.headers,input)).id,ready.id);assert.equal(f.creates,1);
 const delivery=await f.coordinator.deliver(authorization,f.headers,ready.id);assert.match(delivery.ticket,/^[A-Za-z0-9_-]{43}$/);
 await assert.rejects(f.coordinator.deliver(authorization,f.headers,ready.id),status(409));
 await assert.rejects(f.security.authenticate(`Bearer ${delivery.ticket}`),status(401));
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
 const saved=JSON.stringify(f.store.db.prepare('SELECT data FROM security_enrollments').all());assert.equal(saved.includes(delivery.ticket),false);
});
test('forged principals, invalid owner proofs, old MFA and altered binding never reserve or create',async t=>{
 const f=await fixture(t),valid=await f.token();
 for(const authorization of [{identity:f.identity,deviceId:f.device.id,claims:{acr:'2'}},'Bearer raw-invitation-only',`Bearer ${valid.slice(0,-8)}AAAAAAAA`,`Bearer ${await f.token({sub:'another-owner'})}`,`Bearer ${await f.token({acr:'1'})}`,`Bearer ${await f.token({auth_time:Math.floor(f.clock/1000)-301})}`])await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()));
 await assert.rejects(f.coordinator.issue(`Bearer ${valid}`,{...f.headers,'x-polyloquy-workspace':randomUUID()},f.input()),status(409));
 assert.equal(f.creates,0);assert.equal(f.record(),undefined);
});
test('renewed IdP denial after provisioning cannot publish an invitation',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`;let release=()=>{};
 f.createWith(async target=>{f.hold(new Promise<void>(r=>{release=r;}));return profileReadback(target,randomUUID());});
 const request=f.coordinator.issue(authorization,f.headers,f.input());
 try{await until(()=>f.calls===2);f.setActive(false);release();await assert.rejects(request,status(503));}
 finally{release();f.hold(undefined);}
 assert.equal(f.record()?.state,'uncertain');assert.equal(f.record()?.createOutstanding,false);assert.equal(f.creates,1);
});
test('revocation, epoch change and stale human MFA during create all prevent readiness',async t=>{
 for(const mode of ['revocation','epoch','mfa'] as const)await t.test(mode,async child=>{
  const f=await fixture(child),authorization=`Bearer ${await f.token(mode==='mfa'?{auth_time:Math.floor(f.clock/1000)-299}:{})}`;
  const principal=await f.security.authenticate(authorization);let release=()=>{};
  f.createWith(target=>new Promise(resolve=>{release=()=>resolve(profileReadback(target,randomUUID()));}));
  const request=f.coordinator.issue(authorization,f.headers,f.input());
  try{await until(()=>f.creates===1);if(mode==='revocation')f.security.revoke(f.device.id,principal);else if(mode==='epoch')resetSecurityEpoch(f.store);else f.advance(2000);release();await assert.rejects(request,status(503));}
  finally{release();}
  assert.equal(f.record()?.state,mode==='mfa'?'uncertain':'retired');assert.equal(f.record()?.createOutstanding,false);
 });
});
test('deadline retains ignored-abort call ownership through close and refuses a second coordinator',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,input=f.input();let release=()=>{};
 f.createWith(target=>new Promise(resolve=>{release=()=>resolve(profileReadback(target,randomUUID()));}));
 try{
  await assert.rejects(f.coordinator.issue(authorization,f.headers,input),status(503));
  assert.equal(f.record()?.state,'uncertain');assert.equal(f.ledger.hasOutstandingCreates(),true);
  await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));assert.equal(f.creates,1);
  f.coordinator.close();const restartedLedger=new EnrollmentLedger(f.store,f.security);
  assert.throws(()=>new EnrollmentCoordinator(restartedLedger,f.adapter),status(503));
  release();await until(()=>!restartedLedger.hasOutstandingCreates());
  const restarted=new EnrollmentCoordinator(restartedLedger,f.adapter);
  try{assert.equal((await restarted.issue(authorization,f.headers,input)).state,'uncertain');assert.equal(f.creates,1);}finally{restarted.close();}
 }finally{release();}
});
test('audit-time revocation after durable intent prevents the first provider dispatch',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,principal=await f.security.authenticate(authorization);
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_provisioning')f.security.revoke(f.device.id,principal);});
 await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));assert.equal(f.creates,0);assert.equal(f.record()?.state,'retired');assert.equal(f.record()?.createOutstanding,false);
});
test('post-intent agency mapping change prevents any provider dispatch',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`;
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_provisioning')f.store.put('settings',{id:'agency-security-v1',identity:{...f.identity,accountId:randomUUID(),workspaceId:randomUUID()}});});
 await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));
 assert.equal(f.creates,0);assert.equal(f.record()?.state,'uncertain');
});
test('post-intent local retirement prevents any provider dispatch',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,principal=await f.security.authenticate(authorization);
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_provisioning')f.ledger.retire(principal,String(event.data.enrollmentId));});
 await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));
 assert.equal(f.creates,0);assert.equal(f.record()?.state,'retired');
});
test('audit-time revocation after readiness commit invalidates readiness before return',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,principal=await f.security.authenticate(authorization);
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_ready')f.security.revoke(f.device.id,principal);});
 await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));
 assert.equal(f.creates,1);assert.equal(f.record()?.state,'retired');assert.equal(f.record()?.createOutstanding,false);
});
test('postcommit agency mapping change invalidates readiness before return',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`;
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_ready')f.store.put('settings',{id:'agency-security-v1',identity:{...f.identity,workspaceId:randomUUID()}});});
 await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(503));
 assert.equal(f.creates,1);assert.equal(f.record()?.state,'uncertain');
});
test('unresolved persisted create marker blocks a new ledger/coordinator without another dispatch',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`,principal=await f.security.authenticate(authorization);
 const id=f.ledger.reserve(principal,f.input()).status.id;f.ledger.beginProvision(principal,id);
 f.coordinator.close();const ledger=new EnrollmentLedger(f.store,f.security),coordinator=new EnrollmentCoordinator(ledger,f.adapter);
 try{await assert.rejects(coordinator.issue(authorization,f.headers,f.input()),status(503));assert.equal(f.creates,0);assert.equal(ledger.hasOutstandingCreates(),true);}finally{coordinator.close();}
});
test('actual SQLite reopen keeps uncertain outstanding call blocked after late old-store settlement fails',async t=>{
 const folder=enrollmentTemp('enrollment-reopen-'),dbPath=join(folder,'agency.sqlite');
 const f=await fixture(t,dbPath),authorization=`Bearer ${await f.token()}`;let release=()=>{};
 f.createWith(target=>new Promise(resolve=>{release=()=>resolve(profileReadback(target,randomUUID()));}));
 const request=f.coordinator.issue(authorization,f.headers,f.input());
 await until(()=>f.creates===1);f.coordinator.close();await assert.rejects(request,status(503));
 assert.equal(f.record()?.createOutstanding,true);f.stopStore();
 const reopened=new Store(dbPath),security=new AgencySecurity(reopened,f.security.options),ledger=new EnrollmentLedger(reopened,security),coordinator=new EnrollmentCoordinator(ledger,f.adapter);
 try{
  await assert.rejects(coordinator.issue(authorization,f.headers,f.input()),status(503));assert.equal(f.creates,1);
  release();await new Promise<void>(r=>setImmediate(r));
  assert.equal(ledger.hasOutstandingCreates(),true);
  await assert.rejects(coordinator.issue(authorization,f.headers,f.input()),status(503));assert.equal(f.creates,1);
  writeFileSync(join(folder,'reopen-readback.json'),JSON.stringify({scope:'Actual SQLite close/reopen during synthetic unsettled adapter; no process crash or real provider',result:'PASS',providerCreateCalls:f.creates,outstandingMarker:ledger.hasOutstandingCreates(),enrollmentRows:reopened.db.prepare('SELECT COUNT(*) AS n FROM security_enrollments').get()?.n,activeGrants:reopened.db.prepare("SELECT COUNT(*) AS n FROM security_devices WHERE json_extract(data,'$.state')='active'").get()?.n},null,2)+'\n');
  t.diagnostic('SQLite reopen evidence: '+basename(folder));
 }finally{release();coordinator.close();reopened.close();}
});
test('owner authentication concurrency is bounded before an extra IdP request',async t=>{
 const f=await fixture(t),authorization=`Bearer ${await f.token()}`;let release=()=>{};
 f.hold(new Promise<void>(r=>{release=r;}));
 const requests=Array.from({length:4},()=>f.coordinator.issue(authorization,f.headers,f.input()));
 try{await until(()=>f.calls===4);await assert.rejects(f.coordinator.issue(authorization,f.headers,f.input()),status(429));assert.equal(f.calls,4);release();f.hold(undefined);await Promise.allSettled(requests);assert.equal(f.creates,1);}
 finally{release();f.hold(undefined);await Promise.allSettled(requests);}
});
