// Actual Fastify/SQLite and genuine signed-loopback owner proofs with synthetic
// provisioning/readback. No real Keycloak, native client or public deployment.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {SignJWT,generateKeyPair,exportJWK,type JWTPayload} from 'jose';
import {createApp} from '../server/app.js';
import {Store} from '../server/storage.js';
import {bootstrapOwner,enrollOperatorDevice} from '../server/security.js';
import {parseEnrollmentJson} from '../server/enrollment-http.js';
import {readEnrollment} from '../server/enrollment-state.js';
import {profileReadback} from './enrollment-profile.fixture.js';
import {activationFixture} from './enrollment-activation.fixture.js';
const keys=await generateKeyPair('RS256'),jwk={...await exportJWK(keys.publicKey),kid:'http-reference',alg:'RS256',use:'sig'};
const claimUrl='/api/enrollments/claim';
async function until(predicate:()=>boolean){const end=Date.now()+1500;while(!predicate()){if(Date.now()>end)throw Error('HTTP reference scheduling deadline');await new Promise(r=>setTimeout(r,5));}}
async function fixture(t:TestContext,enabled=true){
 const root=mkdtempSync(join(tmpdir(),'polyloquy-enrollment-http-')),path=join(root,'agency.sqlite');
 let introspections=0,creates=0,reads=0,active=true,hold:Promise<void>|undefined,serialize=()=>{},provisionFailure=false,closeFailureExpected=false;
 const secret='synthetic-http-confidential-reference-32';
 const idp=createServer(async(req,res)=>{try{
  if(req.url==='/realms/http/protocol/openid-connect/certs'){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));return;}
  if(req.url==='/realms/http/protocol/openid-connect/token/introspect'){
   introspections++;assert.equal(req.headers.authorization,`Basic ${Buffer.from(`reference-api:${secret}`).toString('base64')}`);
   let body='';for await(const chunk of req){body+=String(chunk);if(body.length>16384)throw Error('Input bound');}
   const claims=JSON.parse(Buffer.from(new URLSearchParams(body).get('token')!.split('.')[1]!,'base64url').toString()) as JWTPayload;
   if(hold)await hold;res.setHeader('content-type','application/json');res.end(JSON.stringify({active,sub:claims.sub,client_id:claims.azp,exp:claims.exp}));return;
  }
  res.statusCode=404;res.end();
 }catch{res.statusCode=500;res.end();}});
 await new Promise<void>(r=>idp.listen(0,'127.0.0.1',r));const address=idp.address();assert(address&&typeof address==='object');
 const issuer=`http://127.0.0.1:${address.port}/realms/http`,store=new Store(path),identity=bootstrapOwner(store,{issuer,subject:'http-owner'});
 const owner=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Original owner'});store.close();
 const profiles=new Map<string,ReturnType<typeof profileReadback>>();
 const provision={issuer,async create(target:Parameters<typeof profileReadback>[0]){creates++;if(provisionFailure)throw Error('PRIVATE_ADMIN_CANARY');const profile=profileReadback(target,randomUUID());profiles.set(target.clientId,profile);return profile;}};
 const reader={issuer,async read(target:{clientId:string}){reads++;return structuredClone(profiles.get(target.clientId));}};
 const api=await createApp({dbPath:path,workspaceRoot:join(root,'tools'),webRoot:join(root,'no-web'),startScheduler:false,oidc:{issuer,audience:'polyloquy-api',introspectionClientId:'reference-api',introspectionSecret:secret,testLoopback:true},...(enabled?{enrollment:{provision,profiles:reader}}:{})});
 api.app.addHook('preSerialization',(req,reply,payload,done)=>{if(req.routeOptions.url===claimUrl&&reply.statusCode<400)serialize();done(null,payload);});
 const token=async(patch:JWTPayload={})=>{const now=Math.floor(Date.now()/1000);return new SignJWT({iss:issuer,sub:identity.subject,aud:'polyloquy-api',azp:owner.clientId,iat:now,exp:now+300,jti:randomUUID(),sid:'http-session',typ:'Bearer',scope:'openid polyloquy:owner',auth_time:now,acr:'2',...patch}).setProtectedHeader({alg:'RS256',typ:'JWT',kid:'http-reference'}).sign(keys.privateKey);};
 const headers=(token:string)=>({authorization:`Bearer ${token}`,'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId});
 const issue=async()=>{const ownerToken=await token(),response=await api.app.inject({method:'POST',url:'/api/enrollments',headers:headers(ownerToken),payload:{requestKey:randomUUID(),label:'HTTP new device',platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'}});assert.equal(response.statusCode,200,response.body);return {ownerToken,ready:response.json<{id:string;clientId:string;deviceId:string;state:string}>()};};
 const invite=async()=>{const result=await issue(),delivery=await api.app.inject({method:'POST',url:`/api/enrollments/${result.ready.id}/delivery`,headers:headers(result.ownerToken),payload:{}});assert.equal(delivery.statusCode,200,delivery.body);const value=delivery.json<{enrollmentId:string;ticket:string}>();return {...result,claim:{enrollmentId:value.enrollmentId,ticket:value.ticket},newToken:await token({azp:result.ready.clientId})};};
 t.after(async()=>{hold=undefined;let fault:unknown;try{await api.app.close();}catch(error){if(!closeFailureExpected)fault=error;}finally{idp.closeAllConnections();await new Promise<void>(r=>idp.close(()=>r()));rmSync(root,{recursive:true,force:true});}if(fault)throw fault;});
 return {api,identity,owner,headers,token,issue,invite,get creates(){return creates;},get reads(){return reads;},get introspections(){return introspections;},setActive(value:boolean){active=value;},hold(value:Promise<void>|undefined){hold=value;},onSerialize(value:()=>void){serialize=value;},failProvision(){provisionFailure=true;},expectCloseFailure(){closeFailureExpected=true;}};
}
test('flat JSON grammar accepts escaped strings and rejects duplicate decoded keys or overwritten structures',()=>{
 assert.deepEqual({...parseEnrollmentJson(Buffer.from(' {"label":"a\\\"b","requestKey":"c\\nΩ"} '))},{label:'a"b',requestKey:'c\nΩ'});
 for(const raw of ['{"a":"x","a":"y"}','{"a":"x","\\u0061":"y"}','{"a":{"x":"y"},"a":"z"}','{"a":1,"a":"z"}','{"a":"x",}','["a"]','{"a":true}','{"a":null}','{}{}','{"a":"\\x00"}'])assert.throws(()=>parseEnrollmentJson(Buffer.from(raw)),raw);
 assert.throws(()=>parseEnrollmentJson(Buffer.from([0xff])));assert.throws(()=>parseEnrollmentJson(Buffer.alloc(4097,32)));
 assert.deepEqual({...parseEnrollmentJson(Buffer.from('{}'))},{});
});
test('pending token cannot use ordinary APIs or issue invitations, then one exact HTTP claim admits it',async t=>{
 const f=await fixture(t),invite=await f.invite(),headers=f.headers(invite.newToken);assert.equal(invite.ready.state,'ready');
 for(const url of ['/api/state','/api/session'])assert.equal((await f.api.app.inject({url,headers})).statusCode,401);
 assert.equal((await f.api.app.inject({method:'POST',url:'/api/enrollments',headers,payload:{}})).statusCode,401);
 const claimed=await f.api.app.inject({method:'POST',url:claimUrl,headers,payload:invite.claim});assert.equal(claimed.statusCode,200,claimed.body);assert.equal(claimed.json().deviceId,invite.ready.deviceId);
 assert.equal((await f.api.app.inject({url:'/api/state',headers})).statusCode,200);
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers,payload:invite.claim})).statusCode,409);
 assert.equal(f.creates,1);assert.equal(f.reads,1);assert.equal(f.api.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,2);
 const audit=JSON.stringify(f.api.store.db.prepare('SELECT type,data FROM events').all());for(const secret of [invite.claim.ticket,invite.newToken,invite.ownerToken])assert.equal(audit.includes(secret),false);
});
test('Host, Origin and fetch-site checks reject claim before any IdP or provisioning work',async t=>{
 const f=await fixture(t),payload={enrollmentId:randomUUID(),ticket:'x'.repeat(43)};
 for(const headers of [{host:'attacker.invalid'},{host:'127.0.0.1:4317',origin:'https://attacker.invalid'},{host:'127.0.0.1:4317','sec-fetch-site':'cross-site'}])assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers,payload})).statusCode,403);
 assert.equal(f.introspections,0);assert.equal(f.creates,0);assert.equal(f.reads,0);
});
test('encoded aliases, trailing slash, other methods and query URLs cannot use pending exception',async t=>{
 const f=await fixture(t),invite=await f.invite(),headers=f.headers(invite.newToken),before=f.introspections;
 for(const url of ['/%61pi/enrollments/claim','/api/enrollments/%63laim','/api/enrollments/claim/'])assert.equal((await f.api.app.inject({method:'POST',url,headers,payload:invite.claim})).statusCode,401,url);
 for(const method of ['GET','OPTIONS'] as const)assert.equal((await f.api.app.inject({method,url:claimUrl,headers})).statusCode,401,method);
 const query=await f.api.app.inject({method:'POST',url:claimUrl+'?ignored=PRIVATE_URL_CANARY',headers,payload:invite.claim});assert.equal(query.statusCode,400);assert(!query.body.includes('PRIVATE_URL_CANARY'));
 assert.equal(f.introspections,before);assert.equal(f.reads,0);assert.equal(readEnrollment(f.api.store,invite.ready.id).state,'ready');
});
test('HTTP body limits, malformed UTF8, duplicate keys and unknown fields reject without proof I/O or input reflection',async t=>{
 const f=await fixture(t),id=randomUUID(),ticket='x'.repeat(43),headers={'content-type':'application/json'};
 const inputs:Array<{payload:string|Buffer;status:number}>=[
  {payload:`{"enrollmentId":"${id}","ticket":"${ticket}","ticket":"y"}`,status:400},
  {payload:`{"enrollmentId":"${id}","ticket":"${ticket}","\\u0074icket":"y"}`,status:400},
  {payload:`{"enrollmentId":"${id}","ticket":"${ticket}","PRIVATE_NAME_CANARY":"PRIVATE_VALUE_CANARY"}`,status:400},
  {payload:'{"a":{"x":"y"},"a":"z"}',status:400},{payload:'[]',status:400},
  {payload:Buffer.from([0xff]),status:400},{payload:' '.repeat(4097),status:413},
 ];
 for(const input of inputs){const result=await f.api.app.inject({method:'POST',url:claimUrl,headers,payload:input.payload});assert.equal(result.statusCode,input.status,result.body);assert(!/PRIVATE_NAME_CANARY|PRIVATE_VALUE_CANARY/.test(result.body));}
 assert.equal(f.introspections,0);assert.equal(f.reads,0);assert.equal(f.creates,0);
});
test('wrong binding, old-device proof and inactive introspection cannot activate through literal claim',async t=>{
 const f=await fixture(t),invite=await f.invite(),headers=f.headers(invite.newToken);
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers:{...headers,'x-polyloquy-workspace':randomUUID()},payload:invite.claim})).statusCode,409);
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers:f.headers(invite.ownerToken),payload:invite.claim})).statusCode,401);
 f.setActive(false);assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers,payload:invite.claim})).statusCode,401);
 assert.equal(f.reads,0);assert.equal(readEnrollment(f.api.store,invite.ready.id).state,'ready');assert.equal(f.api.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
});
test('revocation just before success serialization suppresses active receipt and leaves consume irreversible',async t=>{
 const f=await fixture(t),invite=await f.invite(),actor=await f.api.security!.authenticate(`Bearer ${invite.ownerToken}`);
 f.onSerialize(()=>f.api.security!.revoke(invite.ready.deviceId,actor));
 const result=await f.api.app.inject({method:'POST',url:claimUrl,headers:f.headers(invite.newToken),payload:invite.claim});assert.equal(result.statusCode,401,result.body);
 assert.equal(readEnrollment(f.api.store,invite.ready.id).state,'consumed');assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(invite.newToken)})).statusCode,401);
});
test('same-epoch authoritative mapping change before send suppresses activation receipt',async t=>{
 const f=await fixture(t),invite=await f.invite();f.onSerialize(()=>f.api.store.put('settings',{id:'agency-security-v1',identity:{...f.identity,workspaceId:randomUUID()}}));
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers:f.headers(invite.newToken),payload:invite.claim})).statusCode,401);
 assert.equal(readEnrollment(f.api.store,invite.ready.id).state,'consumed');
});
test('receipt capability is instance-bound and immutable, never supplied by copied response JSON',async t=>{
 const f=await activationFixture(t),invite=await f.invite();assert.throws(()=>f.claimer.assertReceipt({state:'active'},f.headers));
 const result=await f.claimer.claim(invite.authorization,f.headers,invite.claim);f.claimer.assertReceipt(result,f.headers);assert.equal(Object.isFrozen(result),true);assert.throws(()=>f.claimer.assertReceipt(structuredClone(result),f.headers));
});
test('HTTP request lease cap denies fifth request before an additional introspection',async t=>{
 const f=await fixture(t),token=await f.token(),headers=f.headers(token);let release=()=>{};f.hold(new Promise<void>(r=>{release=r;}));
 const requests=Array.from({length:4},()=>f.api.app.inject({url:`/api/enrollments/${randomUUID()}`,headers}).then(response=>response));
 try{await until(()=>f.introspections===4);const denied=await f.api.app.inject({url:`/api/enrollments/${randomUUID()}`,headers});assert.equal(denied.statusCode,429);assert.equal(denied.headers['retry-after'],'1');assert.equal(f.introspections,4);}
 finally{release();f.hold(undefined);await Promise.all(requests);}
 assert.equal(f.creates,0);assert.equal(f.reads,0);
});
test('complete-request disconnect releases HTTP leases while original introspections stay bounded',async t=>{
 const f=await fixture(t),token=await f.token(),headers=f.headers(token),address=await f.api.app.listen({host:'127.0.0.1',port:0});let release=()=>{};
 f.hold(new Promise<void>(r=>{release=r;}));
 const requests=Array.from({length:4},()=>{const req=httpRequest(address+`/api/enrollments/${randomUUID()}`,{headers},res=>res.resume());req.on('error',()=>{});req.end();return req;});
 try{
  await until(()=>f.introspections===4);for(const req of requests)req.destroy();
  await until(()=>Number(f.api.store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type='security.enrollment_http_result' AND json_extract(data,'$.statusCode')=499").get()?.n)===4);
  f.hold(undefined);const next=await f.api.app.inject({url:`/api/enrollments/${randomUUID()}`,headers});assert.equal(next.statusCode,404,next.body);assert.equal(f.introspections,6);assert.equal(f.creates,0);
 }finally{release();f.hold(undefined);for(const req of requests)req.destroy();}
});
test('HTTP token bucket permits eight malformed admissions and refuses ninth without proof work',async t=>{
 t.mock.method(performance,'now',()=>1000);const f=await fixture(t);
 for(let i=0;i<8;i++)assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,payload:{}})).statusCode,400);
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,payload:{}})).statusCode,429);assert.equal(f.introspections,0);
});
test('owner status/delivery/retirement and redacted failures use normal authentication and recent MFA',async t=>{
 const f=await fixture(t),issued=await f.issue(),url=`/api/enrollments/${issued.ready.id}`;
 assert.equal((await f.api.app.inject({url,headers:f.headers(issued.ownerToken)})).statusCode,200);
 const stale=await f.token({auth_time:Math.floor(Date.now()/1000)-301});assert.equal((await f.api.app.inject({method:'POST',url:url+'/delivery',headers:f.headers(stale),payload:{}})).statusCode,403);
 const retired=await f.api.app.inject({method:'POST',url:url+'/retire',headers:f.headers(issued.ownerToken),payload:{}});assert.equal(retired.statusCode,200);assert.equal(retired.json().state,'retired');assert.equal(readEnrollment(f.api.store,issued.ready.id).secretHash,undefined);
 assert.equal((await f.api.app.inject({method:'POST',url:url+'/delivery',headers:f.headers(issued.ownerToken),payload:{}})).statusCode,409);
});
test('server adapter error and credential URL failures do not disclose input/upstream values',async t=>{
 const f=await fixture(t),token=await f.token(),headers=f.headers(token);f.failProvision();
 const result=await f.api.app.inject({method:'POST',url:'/api/enrollments',headers,payload:{requestKey:randomUUID(),label:'PRIVATE_LABEL_CANARY',platform:'ios',redirectUri:'app.polyloquy:/callback'}});assert.equal(result.statusCode,503);assert(!/PRIVATE_ADMIN_CANARY|PRIVATE_LABEL_CANARY/.test(result.body));
 const url=await f.api.app.inject({url:'/api/state?ticket=PRIVATE_URL_CANARY',headers});assert.equal(url.statusCode,400);assert(!url.body.includes('PRIVATE_URL_CANARY'));
 const audit=JSON.stringify(f.api.store.db.prepare('SELECT data FROM events').all());assert(!/PRIVATE_ADMIN_CANARY|PRIVATE_LABEL_CANARY|PRIVATE_URL_CANARY/.test(audit));
});
test('main/default options create no invitation route or pending-token exception',async t=>{
 const f=await fixture(t,false),owner=await f.token(),pending=await f.token({azp:`polyloquy-device-${randomUUID()}`});
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers:f.headers(pending),payload:{}})).statusCode,401);
 assert.equal((await f.api.app.inject({method:'POST',url:claimUrl,headers:f.headers(owner),payload:{}})).statusCode,404);
 assert.equal(f.api.store.db.prepare('SELECT COUNT(*) AS n FROM security_enrollments').get()?.n,0);assert.equal(f.creates,0);
});
test('partial startup failure releases enrollment ownership and database lock before successful reopen',async t=>{
 const root=mkdtempSync(join(tmpdir(),'polyloquy-http-startup-')),dbPath=join(root,'agency.sqlite'),badRoot=join(root,'file-not-directory');
 t.after(()=>rmSync(root,{recursive:true,force:true}));writeFileSync(badRoot,'Existing ordinary file');
 const store=new Store(dbPath),issuer='https://idp.invalid/realms/startup',identity=bootstrapOwner(store,{issuer,subject:'startup-owner'});store.close();
 let creates=0,reads=0;const options={dbPath,startScheduler:false,oidc:{issuer,audience:'polyloquy-api',introspectionClientId:'reference-api',introspectionSecret:'synthetic-startup-no-real-credential'},enrollment:{provision:{issuer,async create(){creates++;throw Error('Must never dispatch');}},profiles:{issuer,async read(){reads++;throw Error('Must never dispatch');}}}};
 for(let i=0;i<2;i++){
  await assert.rejects(createApp({...options,workspaceRoot:badRoot}),error=>error instanceof Error&&['EEXIST','ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code)));
  assert.equal(existsSync(dbPath+'.lock'),false);const reopened=new Store(dbPath);assert.equal(reopened.get<{identity:{id:string}}>('settings','agency-security-v1')?.identity.id,identity.id);reopened.close();
 }
 const api=await createApp({...options,workspaceRoot:join(root,'valid-tools')});await api.app.close();assert.equal(existsSync(dbPath+'.lock'),false);assert.equal(api.store.events.listenerCount('event'),0);assert.equal(creates,0);assert.equal(reads,0);
});
test('shutdown attempts database and listener cleanup even when engine stop fails',async t=>{
 const f=await fixture(t);f.expectCloseFailure();t.mock.method(f.api.engine,'stop',async()=>{throw Error('Synthetic stop fault');});
 await assert.rejects(f.api.app.close(),/shutdown incomplete: engine/);assert.equal(f.api.store.events.listenerCount('event'),0);
});
