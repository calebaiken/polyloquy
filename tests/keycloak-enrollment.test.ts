// Registration transport components with synthetic HTTP responses and actual
// separate private SQLite custody. Internal ledger fixtures are not signed IdP
// proofs; genuine owner admission is covered by the separate coordinator suite.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rmSync} from 'node:fs';
import {enrollmentTemp} from './enrollment-temp.fixture.js';
import {resolve,join,dirname,basename} from 'node:path';
import {Store} from '../server/storage.js';
import {AgencySecurity,bootstrapOwner,enrollOperatorDevice,type Principal} from '../server/security.js';
import {EnrollmentLedger} from '../server/enrollment.js';
import {enrollmentClientProfile} from '../server/enrollment-profile.js';
import {RegistrationCredentialVault} from '../server/enrollment-vault.js';
import {KeycloakEnrollmentAdmin} from '../server/keycloak-enrollment.js';
const issuer='https://idp.invalid/realms/registration-component';
const creatorToken='synthetic-creator-token-'+randomUUID(),rat='synthetic-registration-token-'+randomUUID(),resigned='synthetic-resigned-token-'+randomUUID();
const json=(value:unknown,status=200,headers:Record<string,string>={})=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}});
async function fixture(t:TestContext,allowPendingRetirement=false){
 const parent=enrollmentTemp('keycloak-enrollment-fixture-'),vault=await RegistrationCredentialVault.open({directory:join(parent,'private'),issuer});
 const store=new Store(':memory:'),identity=bootstrapOwner(store,{issuer,subject:'synthetic-owner'}),device=enrollOperatorDevice(store,{clientId:'polyloquy-device-'+randomUUID(),label:'Fixture owner'});
 const security=new AgencySecurity(store,{issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:'synthetic-no-network-introspection-secret'});
 const principal:Principal={identity,deviceId:device.id,claims:{azp:device.clientId,sub:identity.subject,exp:Math.floor(Date.now()/1000)+300,acr:'2',auth_time:Math.floor(Date.now()/1000)},token:'not-a-signed-token',freshUntil:0},ledger=new EnrollmentLedger(store,security);
 const requests:{url:string;method:string;authorization:string|null;redirect:RequestRedirect|undefined}[]=[];
 const reserved=ledger.reserve(principal,{requestKey:randomUUID(),label:'New fixture installation',platform:'windows',redirectUri:'http://127.0.0.1:49305/callback'}),target=ledger.beginProvision(principal,reserved.status.id),id=randomUUID();
 let tokenValue:Record<string,unknown>={token_type:'Bearer',access_token:creatorToken,expires_in:60,scope:'basic roles kc-admin-api'};
 let postStatus=201,getStatus=200,deleteStatus=204,postBody:unknown,getBody:unknown,afterGet:undefined|(()=>void),holdPost:Promise<void>|undefined,releasePost:undefined|(()=>void);
 const profile=()=>({id,...enrollmentClientProfile(target)});
 const transport:typeof fetch=async(input,init)=>{
  const url=String(input),method=init?.method??'GET';requests.push({url,method,authorization:new Headers(init?.headers).get('authorization'),redirect:init?.redirect});
  if(url===issuer+'/protocol/openid-connect/token')return json(tokenValue);
  if(url===issuer+'/clients-registrations/default'&&method==='POST'){
   assert.deepEqual(JSON.parse(String(init?.body)),enrollmentClientProfile(target));if(holdPost)await holdPost;
   return json(postBody??{...profile(),registrationAccessToken:rat},postStatus,{location:issuer+'/clients-registrations/default/'+target.clientId});
  }
  if(url===issuer+'/clients-registrations/default/'+target.clientId&&method==='GET'){afterGet?.();return json(getBody??{...profile(),registrationAccessToken:resigned},getStatus);}
  if(url===issuer+'/clients-registrations/default/'+target.clientId&&method==='DELETE')return deleteStatus===204?new Response(null,{status:204}):json({error:'synthetic refusal'},deleteStatus);
  throw Error('Unexpected fixture endpoint');
 };
 const options={issuer,clientId:'polyloquy-enrollment-'+randomUUID(),secret:'synthetic-server-only-client-secret-32',store,custody:vault,fetch:transport,allowPendingRetirement};
 const admin=new KeycloakEnrollmentAdmin(options);
 t.after(async()=>{releasePost?.();admin.close();const end=Date.now()+1000;while(admin.pendingOperations&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(admin.pendingOperations,0);vault.close();ledger.close();store.close();assert.equal(dirname(parent),resolve('docs/local'));assert(basename(parent).startsWith('keycloak-enrollment-fixture-'));rmSync(parent,{recursive:true,force:true});});
 return {admin,options,vault,store,ledger,principal,target,id,requests,profile,
  token(value:Record<string,unknown>){tokenValue=value;},post(value:unknown,status=201){postBody=value;postStatus=status;},get(value:unknown,status=200){getBody=value;getStatus=status;},deleteStatus(value:number){deleteStatus=value;},afterGet(action:()=>void){afterGet=action;},
  hold(){holdPost=new Promise<void>(resolve=>{releasePost=resolve;});},release(){releasePost?.();},
  async create(signal=new AbortController().signal){return admin.create(target,signal);},
  ready(raw:unknown){ledger.noteCreateSettled(target.enrollmentId);ledger.recordReady(principal,target.enrollmentId,raw);},
  retire(){ledger.noteCreateSettled(target.enrollmentId);ledger.retire(principal,target.enrollmentId);},
  profileTarget(){return {issuer,enrollmentId:target.enrollmentId,clientId:target.clientId,idpClientId:id,platform:target.platform,redirectUri:target.redirectUri};},
 };
}
test('one exact create plus fresh RAT readback returns no administrative credential or active grant',async t=>{
 const f=await fixture(t),raw=await f.create();assert.deepEqual(raw,f.profile());assert.equal(f.requests.length,3);assert.deepEqual(f.requests.map(r=>r.method),['POST','POST','GET']);assert(f.requests.every(r=>r.redirect==='error'));assert.equal(f.requests[2]?.authorization,'Bearer '+rat);
 assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,resigned);assert.equal(JSON.stringify(raw).includes(rat),false);assert.equal(JSON.stringify(f.admin).includes(f.options.secret),false);
 const saved=JSON.stringify(f.store.db.prepare('SELECT data FROM security_enrollments').all());assert.equal(saved.includes(rat),false);assert.equal(saved.includes(resigned),false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
 f.ready(raw);assert.deepEqual(await f.admin.read(f.profileTarget(),new AbortController().signal),f.profile());await assert.rejects(f.create());assert.equal(f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/default')).length,1);
});
const revokeFlag='backchannel.logout.revoke.offline.tokens';
for(const scenario of ['corrected','already-correct','disabled','wrong-profile','callback','cancelled','foreign-reply','stale-read','retired','lost-update'] as const){
 test('native logout policy on newly created client: '+scenario,async t=>{
  const f=await fixture(t);
  const rotated='synthetic-rotated-'+randomUUID();
  const path=issuer+'/clients-registrations/default/'+f.target.clientId;
  const seen:string[]=[];
  const initial=f.profile();
  const drift={...initial,attributes:{...initial.attributes,[revokeFlag]:'false'}};
  const controller=new AbortController();
  const admin=new KeycloakEnrollmentAdmin({...f.options,
   enforceNativeRevocationOnCreate:scenario!=='disabled',
   fetch:async(input,init)=>{
    if(String(input)!==path)return f.options.fetch(input,init);
    const method=init?.method??'GET';
    const auth=new Headers(init?.headers).get('authorization');
    seen.push(method);
    assert.equal(init?.redirect,'error');
    if(method==='PUT'){
     assert.equal(auth,'Bearer '+resigned);
     assert.deepEqual(JSON.parse(String(init?.body)),enrollmentClientProfile(f.target));
     if(scenario==='lost-update')throw Error('synthetic lost update');
     if(scenario==='retired')f.retire();
     return json({...initial,id:scenario==='foreign-reply'?randomUUID():initial.id,registrationAccessToken:rotated});
    }
    if(seen.length===1){
     assert.equal(auth,'Bearer '+rat);
     if(scenario==='cancelled')controller.abort();
     if(scenario==='wrong-profile')drift.directAccessGrantsEnabled=true;
     if(scenario==='callback')Object.assign(drift.attributes,{'backchannel.logout.url':'https://other.invalid/logout'});
     return json({...scenario==='already-correct'?initial:drift,registrationAccessToken:resigned});
    }
    assert.equal(auth,'Bearer '+rotated);
    return json({...scenario==='stale-read'||seen.length>3?drift:initial,registrationAccessToken:rotated});
   }});
  t.after(()=>{admin.close();});
  const attempt=admin.create(f.target,controller.signal);
  if(scenario==='corrected'||scenario==='already-correct'){
   const result=await attempt;
   assert.deepEqual(result,initial);
   assert.deepEqual(seen,scenario==='corrected'?['GET','PUT','GET']:['GET']);
   if(scenario==='corrected'){
    assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,rotated);
    f.ready(result);
    await assert.rejects(admin.read(f.profileTarget(),controller.signal));
    assert.deepEqual(seen,['GET','PUT','GET','GET']);
   }
  }else{
   await assert.rejects(attempt);
   const entry=f.vault.read(f.target.enrollmentId);
   assert.equal(entry.phase,'uncertain');
   assert.deepEqual(seen,['foreign-reply','retired','lost-update'].includes(scenario)?['GET','PUT']:
      scenario==='stale-read'?['GET','PUT','GET']:['GET']);
   if(scenario==='retired')assert.equal(entry.registrationToken,rotated);
   if(scenario==='foreign-reply')assert.equal(entry.registrationToken,resigned);
  }
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
 });
}

test('canonical dedicated HTTPS and separate server principal are mandatory',async t=>{
 const f=await fixture(t);for(const patch of [{issuer:'https://idp.invalid/realms/master'},{issuer:issuer+'/'},{issuer:issuer+'?other=true'},{issuer:'http://idp.invalid/realms/registration-component'},{clientId:'polyloquy-api'},{secret:'short'}])assert.throws(()=>new KeycloakEnrollmentAdmin({...f.options,...patch}));assert.equal(Reflect.set(f.admin,'issuer','https://foreign.invalid/realms/other'),false);
});
test('wrong issuer or altered stored target cannot send any request',async t=>{
 const f=await fixture(t);await assert.rejects(f.admin.create({...f.target,issuer:'https://foreign.invalid/realms/other'},new AbortController().signal));await assert.rejects(f.admin.create({...f.target,deviceId:randomUUID()},new AbortController().signal));assert.equal(f.requests.length,0);
});
test('already cancelled create performs no network call or durable create reservation',async t=>{
 const f=await fixture(t),controller=new AbortController();controller.abort();await assert.rejects(f.create(controller.signal));assert.equal(f.requests.length,0);assert.throws(()=>f.vault.read(f.target.enrollmentId));
});
test('creator token with human scope or renewable session is refused before resource creation',async t=>{
 const f=await fixture(t);f.token({token_type:'Bearer',access_token:creatorToken,expires_in:60,scope:'kc-admin-api polyloquy:owner',refresh_token:'synthetic-refresh'});await assert.rejects(f.create());assert.equal(f.requests.length,1);assert.equal(f.vault.read(f.target.enrollmentId).phase,'uncertain');assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,undefined);
});
test('POST conflict is not retried, adopted, or treated as provider absence',async t=>{
 const f=await fixture(t);f.post({error:'synthetic conflict'},409);await assert.rejects(f.create());await assert.rejects(f.create());assert.equal(f.requests.filter(r=>r.url.endsWith('/default')).length,1);assert.equal(f.vault.read(f.target.enrollmentId).phase,'uncertain');
});
test('provider RAT is retained before an unsafe profile causes an opaque failure',async t=>{
 const f=await fixture(t);f.get({...f.profile(),publicClient:false,registrationAccessToken:resigned});const error=await f.create().catch((error:unknown)=>error);assert(error instanceof Error);assert.equal(error.message.includes(rat),false);const record=f.vault.read(f.target.enrollmentId);assert.equal(record.registrationToken,resigned);assert.equal(record.phase,'uncertain');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
});
test('mismatched creation identifiers are quarantined and never used for a GET',async t=>{
 const f=await fixture(t);f.post({...f.profile(),clientId:'polyloquy-device-'+randomUUID(),registrationAccessToken:rat});await assert.rejects(f.create());assert.equal(f.requests.length,2);assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,rat);assert.equal(f.vault.read(f.target.enrollmentId).phase,'uncertain');
});
test('late ignored-abort create response is captured without publishing readiness',async t=>{
 const f=await fixture(t),controller=new AbortController();f.hold();const outcome=f.create(controller.signal);const end=Date.now()+1000;while(!f.requests.some(r=>r.url.endsWith('/default'))&&Date.now()<end)await new Promise(r=>setTimeout(r,5));controller.abort();f.release();await assert.rejects(outcome);assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,rat);assert.equal(f.vault.read(f.target.enrollmentId).phase,'uncertain');assert.equal(f.requests.length,2);
});
test('closing adapter preserves custody lease until a late create settles',async t=>{
 const f=await fixture(t);f.hold();const outcome=f.create();const end=Date.now()+1000;while(!f.requests.some(r=>r.url.endsWith('/default'))&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(f.admin.close().pendingOperations,1);assert.throws(()=>f.vault.close());f.release();await assert.rejects(outcome);assert.equal(f.admin.pendingOperations,0);assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,rat);
});
test('readback requires exact local ready record and provider UUID',async t=>{
 const f=await fixture(t),raw=await f.create();f.ready(raw);const before=f.requests.length;await assert.rejects(f.admin.read({...f.profileTarget(),idpClientId:randomUUID()},new AbortController().signal));assert.equal(f.requests.length,before);f.get({...f.profile(),id:randomUUID(),registrationAccessToken:resigned});await assert.rejects(f.admin.read(f.profileTarget(),new AbortController().signal));
});
test('direct orphan deletion requires opt-in and durable retired unconsumed target',async t=>{
 const f=await fixture(t);await f.create();f.retire();const before=f.requests.length;await assert.rejects(f.admin.retireUnconsumed(f.target.enrollmentId,new AbortController().signal));assert.equal(f.requests.length,before);
});
test('known enabled retired orphan can get DELETE acknowledgement, never absence or secret deletion',async t=>{
 const f=await fixture(t,true);await f.create();f.retire();const result=await f.admin.retireUnconsumed(f.target.enrollmentId,new AbortController().signal);assert.deepEqual(result,{enrollmentId:f.target.enrollmentId,state:'delete_acknowledged',absenceVerified:false});assert.equal(f.vault.read(f.target.enrollmentId).phase,'delete_acknowledged');assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,resigned);assert.equal(f.requests.filter(r=>r.method==='PUT').length,0);assert.equal(f.requests.filter(r=>r.method==='DELETE').length,1);
});
test('RAT denial on missing/disabled client never becomes successful absence',async t=>{
 const f=await fixture(t,true);await f.create();f.retire();f.get({error:'synthetic missing or disabled'},401);await assert.rejects(f.admin.retireUnconsumed(f.target.enrollmentId,new AbortController().signal));assert.equal(f.requests.filter(r=>r.method==='DELETE').length,0);assert.notEqual(f.vault.read(f.target.enrollmentId).phase,'delete_acknowledged');
});
test('new grant discovered after fresh GET blocks orphan DELETE',async t=>{
 const f=await fixture(t,true);await f.create();f.retire();f.afterGet(()=>{f.store.db.prepare('INSERT INTO security_devices(id,client_id,data) VALUES(?,?,?)').run(f.target.deviceId,f.target.clientId,JSON.stringify({id:f.target.deviceId,clientId:f.target.clientId,idpClientId:f.id,epoch:f.principal.identity.epoch,state:'active',label:'Synthetic race',createdAt:new Date().toISOString()}));});await assert.rejects(f.admin.retireUnconsumed(f.target.enrollmentId,new AbortController().signal));assert.equal(f.requests.filter(r=>r.method==='DELETE').length,0);
});
test('uncertain DELETE retains credential and durable intent instead of claiming completion',async t=>{
 const f=await fixture(t,true);await f.create();f.retire();f.deleteStatus(503);await assert.rejects(f.admin.retireUnconsumed(f.target.enrollmentId,new AbortController().signal));assert.equal(f.vault.read(f.target.enrollmentId).phase,'cleanup_requested');assert.equal(f.vault.read(f.target.enrollmentId).registrationToken,resigned);
});
