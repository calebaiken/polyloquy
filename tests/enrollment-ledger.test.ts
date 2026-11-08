// Ledger component only: trusted internal Principal fixtures, no JWT validation,
// provider client, invitation claim, network, native app or production route.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Store} from '../server/storage.js';
import {AgencySecurity,bootstrapOwner,enrollOperatorDevice,resetSecurityEpoch,type Principal} from '../server/security.js';
import {EnrollmentLedger,enrollmentLifetimeMs,validateEnrollmentRedirect} from '../server/enrollment.js';
import {profileReadback} from './enrollment-profile.fixture.js';

function fixture(t:TestContext){
 const now=1700000000000;let clock=now;t.mock.method(Date,'now',()=>clock);
 const store=new Store(':memory:');
 const identity=bootstrapOwner(store,{issuer:'https://idp.invalid/realms/ledger-unit',subject:'unit-owner'});
 const device=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Unit owner'});
 const security=new AgencySecurity(store,{issuer:identity.issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:'unit-only-no-network-secret-32bytes'});
 const principal:Principal={identity,deviceId:device.id,claims:{azp:device.clientId,sub:identity.subject,exp:clock/1000+300,acr:'2',auth_time:clock/1000},token:'not-a-real-token',freshUntil:0};
 const ledger=new EnrollmentLedger(store,security);
 const input={requestKey:randomUUID(),label:'New device',platform:'windows' as const,redirectUri:'http://127.0.0.1:49199/callback'};
 t.after(()=>{ledger.close();store.close();});
 return {store,identity,device,security,principal,ledger,input,setClock(value:number){clock=value;principal.claims.exp=Math.floor(clock/1000)+300;principal.claims.auth_time=Math.floor(clock/1000);},now};
}
test('reservation is durable, bounded, and creates no active installation',t=>{
 const f=fixture(t);const result=f.ledger.reserve(f.principal,f.input);
 assert.equal(result.created,true);assert.equal(result.status.expiresAt-result.status.createdAt,enrollmentLifetimeMs);
 assert.equal(result.status.state,'reserved');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_enrollments').get()?.n,1);
});
test('ticket is delivered once and only its verifier is persisted',async t=>{
 const f=fixture(t),id=f.ledger.reserve(f.principal,f.input).status.id;
 const target=f.ledger.beginProvision(f.principal,id);f.ledger.recordReady(f.principal,id,profileReadback(target));
 const delivery=f.ledger.takeDelivery(f.principal,id);assert.match(delivery.ticket,/^[A-Za-z0-9_-]{43}$/);
 assert.throws(()=>f.ledger.takeDelivery(f.principal,id));
 const row=String(f.store.db.prepare('SELECT data FROM security_enrollments WHERE id=?').get(id)?.data);
 assert.equal(row.includes(delivery.ticket),false);assert.match(String(JSON.parse(row).secretHash),/^[a-f0-9]{64}$/);
 await assert.rejects(f.security.authenticate(`Bearer ${delivery.ticket}`));
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
});
test('same request key preserves one intent and changed input refuses',t=>{
 const f=fixture(t),first=f.ledger.reserve(f.principal,f.input),again=f.ledger.reserve(f.principal,f.input);
 assert.equal(again.created,false);assert.equal(first.status.id,again.status.id);
 assert.throws(()=>f.ledger.reserve(f.principal,{...f.input,label:'Different intent'}));
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_enrollments').get()?.n,1);
});
test('one external-create intent cannot be started or reset twice',t=>{
 const f=fixture(t),id=f.ledger.reserve(f.principal,f.input).status.id;
 const target=f.ledger.beginProvision(f.principal,id);assert.throws(()=>f.ledger.beginProvision(f.principal,id));
 assert.equal(f.ledger.markUncertain(id).state,'uncertain');assert.throws(()=>f.ledger.recordReady(f.principal,id,profileReadback(target)));
 assert.throws(()=>f.ledger.beginProvision(f.principal,id));
});
test('expiry has an exact ten-minute edge and never moves on retry',t=>{
 const f=fixture(t),first=f.ledger.reserve(f.principal,f.input);const target=f.ledger.beginProvision(f.principal,first.status.id);
 f.ledger.recordReady(f.principal,first.status.id,profileReadback(target));f.setClock(f.now+599999);
 assert.equal(f.ledger.reserve(f.principal,f.input).status.expiresAt,first.status.expiresAt);
 assert.equal(f.ledger.inspect(f.principal,first.status.id).deliveryAvailable,true);
 f.setClock(f.now+600000);assert.equal(f.ledger.inspect(f.principal,first.status.id).deliveryAvailable,false);assert.throws(()=>f.ledger.takeDelivery(f.principal,first.status.id));
});
test('fresh-MFA300 seconds passes;301/future/fractional/missing/wrong assurance refuse',t=>{
 const f=fixture(t);f.principal.claims.auth_time=f.now/1000-300;
 f.ledger.reserve(f.principal,f.input);
 for(const time of [f.now/1000-301,f.now/1000+1,f.now/1000-0.5,undefined]){
  f.principal.claims.auth_time=time;assert.throws(()=>f.ledger.reserve(f.principal,{...f.input,requestKey:randomUUID()}));
 }
 f.principal.claims.auth_time=f.now/1000;f.principal.claims.acr='1';assert.throws(()=>f.ledger.reserve(f.principal,{...f.input,requestKey:randomUUID()}));
});
test('revocation and epoch reset prevent later ready/provision transitions',t=>{
 const f=fixture(t),id=f.ledger.reserve(f.principal,f.input).status.id;
 f.security.revoke(f.device.id,f.principal);assert.throws(()=>f.ledger.beginProvision(f.principal,id));
 resetSecurityEpoch(f.store);assert.throws(()=>f.ledger.reserve(f.principal,{...f.input,requestKey:randomUUID()}));
});
test('active plus reserved installations cannot exceed sixteen',t=>{
 const f=fixture(t);for(let i=0;i<14;i++)enrollOperatorDevice(f.store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Capacity fixture'});
 f.ledger.reserve(f.principal,f.input);assert.throws(()=>f.ledger.reserve(f.principal,{...f.input,requestKey:randomUUID()}));
 assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_enrollments').get()?.n,1);
});
test('restart loses delivery material and cannot replay provisioning',t=>{
 const f=fixture(t),id=f.ledger.reserve(f.principal,f.input).status.id;
 const other=new EnrollmentLedger(f.store,f.security);try{assert.throws(()=>other.beginProvision(f.principal,id));}finally{other.close();}
 const target=f.ledger.beginProvision(f.principal,id);f.ledger.recordReady(f.principal,id,profileReadback(target));
 const restarted=new EnrollmentLedger(f.store,f.security);try{assert.throws(()=>restarted.takeDelivery(f.principal,id));}finally{restarted.close();}
});
test('retirement retains historical client/resource identities',t=>{
 const f=fixture(t),id=f.ledger.reserve(f.principal,f.input).status.id,internal=randomUUID();
 const target=f.ledger.beginProvision(f.principal,id);const ready=f.ledger.recordReady(f.principal,id,profileReadback(target,internal));f.ledger.retire(f.principal,id);
 const next=f.ledger.reserve(f.principal,{...f.input,requestKey:randomUUID()}).status;assert.notEqual(next.clientId,ready.clientId);
 const nextTarget=f.ledger.beginProvision(f.principal,next.id);assert.throws(()=>f.ledger.recordReady(f.principal,next.id,profileReadback(nextTarget,internal)));
});
test('exact callback policy rejects foreign and ambiguous targets',()=>{
 assert.equal(validateEnrollmentRedirect('ios','app.polyloquy:/callback'),'app.polyloquy:/callback');
 for(const target of ['https://foreign.invalid/callback','http://localhost:49199/callback','http://127.0.0.1:80/callback','http://127.0.0.1:49199/callback?','http://127.0.0.1:49199/callback#'])assert.throws(()=>validateEnrollmentRedirect('windows',target));
 assert.throws(()=>validateEnrollmentRedirect('android' as 'windows','http://127.0.0.1:49199/callback'));
});
test('closed component cannot admit new owner operations',t=>{
 const f=fixture(t);f.ledger.close();assert.throws(()=>f.ledger.reserve(f.principal,f.input));
});
