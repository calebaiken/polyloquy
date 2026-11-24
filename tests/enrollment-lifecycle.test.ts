// Local lifecycle/SQLite component. Only the explicitly signed fixture case
// exercises JOSE/introspection; structural internal principals below test domain
// transitions, never public authentication or real provider cleanup/recovery.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../server/storage.js';
import {AgencySecurity,agencyIdentity,bootstrapOwner,enrollOperatorDevice,bindOperatorDeviceClient,resetSecurityEpoch,type DeviceGrant,type Principal} from '../server/security.js';
import {EnrollmentLedger,type EnrollmentRecord} from '../server/enrollment.js';
import {installationSlots,readEnrollment} from '../server/enrollment-state.js';
import {profileReadback} from './enrollment-profile.fixture.js';
import {activationFixture} from './enrollment-activation.fixture.js';

function scratch(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'polyloquy-lifecycle-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));return join(root,'forum.sqlite');
}
function fixture(t:TestContext){
 const store=new Store(':memory:'),identity=bootstrapOwner(store,{issuer:'https://idp.invalid/realms/lifecycle',subject:'lifecycle-owner'});
 const owner=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Owner'});
 const other=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Other owner installation'});
 const security=new AgencySecurity(store,{issuer:identity.issuer,audience:'polyloquy-api',introspectionClientId:'reference-api',introspectionSecret:'synthetic-lifecycle-no-real-credential'});
 const principal=(device:DeviceGrant):Principal=>({identity,deviceId:device.id,claims:{azp:device.clientId,sub:identity.subject,exp:Math.floor(Date.now()/1000)+300,acr:'2',auth_time:Math.floor(Date.now()/1000)},token:'internal-component-not-jwt',freshUntil:0});
 const actor=principal(owner),peer=principal(other),ledger=new EnrollmentLedger(store,security);
 const reserve=(p=actor)=>ledger.reserve(p,{requestKey:randomUUID(),label:'Pending device',platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'}).status;
 const ready=(p=actor)=>{const pending=reserve(p),target=ledger.beginProvision(p,pending.id);ledger.recordReady(p,pending.id,profileReadback(target,randomUUID()));return pending.id;};
 t.after(()=>{ledger.close();store.close();});return {store,identity,owner,other,security,actor,peer,ledger,reserve,ready};
}
test('schema8 is normal startup state and ledger construction performs no DDL',t=>{
 const f=fixture(t);assert.equal(f.store.db.prepare('SELECT MAX(version) AS n FROM migrations').get()?.n,9);
 const before=f.store.db.prepare('PRAGMA schema_version').get()?.schema_version;
 const ledger=new EnrollmentLedger(f.store,f.security);ledger.close();
 assert.equal(f.store.db.prepare('PRAGMA schema_version').get()?.schema_version,before);
 const indexes=f.store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='security_enrollments'").all().map(r=>r.name);
 for(const name of ['security_enrollments_device','security_enrollments_idp','security_enrollments_actor_state','security_enrollments_state'])assert(indexes.includes(name));
});
test('v5 migration preserves exact identity, grant, event and application data across reopen',t=>{
 const path=scratch(t),initial=new Store(path),identity=bootstrapOwner(initial,{issuer:'https://idp.invalid/realms/upgrade',subject:'upgrade-owner'});
 const grant=enrollOperatorDevice(initial,{clientId:`polyloquy-device-${randomUUID()}`,label:'Existing'});
 initial.put('settings',{id:'keep-me',value:{unicode:'persisted Ω',nested:[1,true]}});initial.close();
 const legacy=new DatabaseSync(path);legacy.exec('DROP TABLE monitor_proposals; DROP TABLE project_monitors; DROP TABLE project_evidence; DROP TABLE project_bindings; DROP TABLE objectives; DROP TABLE security_enrollments; DELETE FROM migrations WHERE version>=6;');
 const before=legacy.prepare('SELECT data FROM settings ORDER BY id').all(),devices=legacy.prepare('SELECT * FROM security_devices').all(),events=legacy.prepare('SELECT * FROM events ORDER BY id').all();legacy.close();
 const migrated=new Store(path);try{
  assert.equal(migrated.db.prepare('SELECT MAX(version) AS n FROM migrations').get()?.n,9);
  assert.deepEqual(migrated.db.prepare('SELECT data FROM settings ORDER BY id').all(),before);assert.deepEqual(migrated.db.prepare('SELECT * FROM security_devices').all(),devices);assert.deepEqual(migrated.db.prepare('SELECT * FROM events ORDER BY id').all(),events);
  assert.deepEqual(agencyIdentity(migrated),identity);assert.equal(JSON.parse(String(migrated.db.prepare('SELECT data FROM security_devices WHERE id=?').get(grant.id)?.data)).state,'active');
 }finally{migrated.close();}
 const again=new Store(path);assert.equal(again.db.prepare('SELECT COUNT(*) AS n FROM migrations WHERE version=9').get()?.n,1);again.close();assert.equal(existsSync(path+'.lock'),false);
});
test('migration index fault rolls back table/version and closes the failed connection and lock',t=>{
 const path=scratch(t),first=new Store(path);first.close();
 const raw=new DatabaseSync(path);raw.exec("DROP TABLE monitor_proposals; DROP TABLE project_monitors; DROP TABLE project_evidence; DROP TABLE project_bindings; DROP TABLE objectives; DROP TABLE security_enrollments; DELETE FROM migrations WHERE version>=6; CREATE INDEX security_enrollments_device ON settings(id);");raw.close();
 assert.throws(()=>new Store(path));assert.equal(existsSync(path+'.lock'),false);
 const check=new DatabaseSync(path);try{
  assert.equal(check.prepare('SELECT MAX(version) AS n FROM migrations').get()?.n,5);
  assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='security_enrollments'").get(),undefined);
  check.exec('DROP INDEX security_enrollments_device;');
 }finally{check.close();}
 const repaired=new Store(path);assert.equal(repaired.db.prepare('SELECT MAX(version) AS n FROM migrations').get()?.n,9);repaired.close();
});
test('migration refuses unversioned prototype table without adopting or deleting its data',t=>{
 const path=scratch(t),first=new Store(path);first.close();
 const raw=new DatabaseSync(path);raw.exec("DROP TABLE monitor_proposals; DROP TABLE project_monitors; DROP TABLE project_evidence; DROP TABLE project_bindings; DROP TABLE objectives; DROP TABLE security_enrollments; DELETE FROM migrations WHERE version>=6; CREATE TABLE security_enrollments(id TEXT PRIMARY KEY,data TEXT); INSERT INTO security_enrollments VALUES('prototype','retained');");raw.close();
 assert.throws(()=>new Store(path));assert.equal(existsSync(path+'.lock'),false);
 const check=new DatabaseSync(path);try{assert.equal(check.prepare('SELECT MAX(version) AS n FROM migrations').get()?.n,5);assert.equal(check.prepare('SELECT data FROM security_enrollments').get()?.data,'retained');}finally{check.close();}
});
test('operator enrollment observes pending capacity at16 and does not create a seventeenth',t=>{
 const f=fixture(t);for(let n=0;n<13;n++)f.reserve();assert.deepEqual(installationSlots(f.store),{active:2,pending:13});
 enrollOperatorDevice(f.store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Sixteenth'});
 assert.throws(()=>enrollOperatorDevice(f.store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Over cap'}));assert.throws(()=>f.reserve());assert.deepEqual(installationSlots(f.store),{active:3,pending:13});
});
test('retired pending client and provider UUID cannot be reused through either operator path',t=>{
 const f=fixture(t),id=f.ready(),prior=readEnrollment(f.store,id);f.ledger.retire(f.actor,id);
 assert.throws(()=>enrollOperatorDevice(f.store,{clientId:prior.clientId,label:'Reuse client'}));
 assert.throws(()=>enrollOperatorDevice(f.store,{clientId:`polyloquy-device-${randomUUID()}`,idpClientId:prior.idpClientId,label:'Reuse resource'}));
 assert.throws(()=>bindOperatorDeviceClient(f.store,{deviceId:f.other.id,idpClientId:prior.idpClientId}));assert.equal(installationSlots(f.store).active,2);
});
test('inviter revocation retires only its unconsumed rows, erases verifiers and retains targets/outstanding facts',t=>{
 const f=fixture(t),reserved=f.reserve().id,provisioning=f.reserve().id,uncertain=f.reserve().id,ready=f.ready(),peerReady=f.ready(f.peer);
 f.ledger.beginProvision(f.actor,provisioning);f.ledger.beginProvision(f.actor,uncertain);f.ledger.markUncertain(uncertain);
 const before=new Map([reserved,provisioning,uncertain,ready].map(id=>[id,readEnrollment(f.store,id)]));
 f.security.revoke(f.owner.id,f.peer);
 for(const [id,prior] of before){const record=readEnrollment(f.store,id);assert.equal(record.state,'retired');assert.equal(record.reason,'actor_revoked');assert.equal(record.secretHash,undefined);for(const key of ['clientId','deviceId','idpClientId','profileHash','createOutstanding','expiresAt'] as const)assert.equal(record[key],prior[key]);assert.equal(f.ledger.inspect(f.peer,id).deliveryAvailable,false);}
 assert.equal(readEnrollment(f.store,peerReady).state,'ready');assert.equal(f.ledger.inspect(f.peer,peerReady).deliveryAvailable,true);assert.equal(f.ledger.hasOutstandingCreates(),true);
 f.ledger.noteCreateSettled(provisioning);assert.equal(readEnrollment(f.store,provisioning).state,'retired');assert.equal(readEnrollment(f.store,provisioning).createOutstanding,false);
 assert.throws(()=>f.ledger.recordReady(f.peer,provisioning,profileReadback({clientId:before.get(provisioning)!.clientId,platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'})));
});
test('epoch reset atomically retires every unconsumed invitation and cannot repurpose its history',t=>{
 const f=fixture(t),first=f.ready(),second=f.ready(f.peer),pending=f.reserve(f.peer).id;f.ledger.beginProvision(f.peer,pending);
 const prior=readEnrollment(f.store,first),next=resetSecurityEpoch(f.store);assert.notEqual(next.epoch,f.identity.epoch);
 for(const id of [first,second,pending]){const row=readEnrollment(f.store,id);assert.equal(row.state,'retired');assert.equal(row.reason,'epoch_changed');assert.equal(row.secretHash,undefined);}
 assert.equal(readEnrollment(f.store,pending).createOutstanding,true);assert.equal(f.ledger.hasOutstandingCreates(),true);
 assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM security_devices WHERE json_extract(data,'$.state')='active'").get()?.n,0);
 assert.throws(()=>enrollOperatorDevice(f.store,{clientId:prior.clientId,label:'Old epoch reuse'}));assert.throws(()=>f.ledger.reserve(f.actor,{requestKey:randomUUID(),label:'Old actor',platform:'ios',redirectUri:'app.polyloquy:/callback'}));
});
test('failed revoke and epoch transactions preserve verifiers, active grants and delivery cache',t=>{
 const f=fixture(t),id=f.ready(),before=readEnrollment(f.store,id),original=f.store.event.bind(f.store);
 t.mock.method(f.store,'event',(...args:Parameters<Store['event']>)=>{if(args[0]==='security.enrollment_retired')throw Error('Injected durable audit fault');return original(...args);});
 assert.throws(()=>f.security.revoke(f.owner.id,f.peer),/audit fault/);assert.deepEqual(readEnrollment(f.store,id),before);assert.equal(installationSlots(f.store).active,2);assert.equal(f.ledger.inspect(f.actor,id).deliveryAvailable,true);
 assert.throws(()=>resetSecurityEpoch(f.store),/audit fault/);assert.deepEqual(agencyIdentity(f.store),f.identity);assert.deepEqual(readEnrollment(f.store,id),before);assert.equal(installationSlots(f.store).active,2);
 assert.equal(f.ledger.takeDelivery(f.actor,id).ticket.length,43);
});
test('failed explicit retirement preserves the once-deliverable invitation',t=>{
 const f=fixture(t),id=f.ready(),before=readEnrollment(f.store,id),event=f.store.event.bind(f.store);
 t.mock.method(f.store,'event',(...args:Parameters<Store['event']>)=>{if(args[0]==='security.enrollment_retired')throw Error('Retire audit fault');return event(...args);});
 assert.throws(()=>f.ledger.retire(f.actor,id),/audit fault/);assert.deepEqual(readEnrollment(f.store,id),before);assert.equal(f.ledger.takeDelivery(f.actor,id).ticket.length,43);
});
test('reservation audit reentrancy cannot repopulate delivery material after revoke/reset',t=>{
 for(const action of ['revoke','reset'] as const){
  const f=fixture(t);f.store.events.on('event',event=>{if(event.type==='security.enrollment_reserved'){if(action==='revoke')f.security.revoke(f.owner.id,f.peer);else resetSecurityEpoch(f.store);}});
  assert.throws(()=>f.reserve());const row=f.store.db.prepare('SELECT id FROM security_enrollments').get();assert(row);
  const record=readEnrollment(f.store,String(row.id));assert.equal(record.state,'retired');assert.equal(record.secretHash,undefined);
  if(action==='revoke')assert.equal(f.ledger.inspect(f.peer,record.id).deliveryAvailable,false);
 }
});
test('actual signed consumed grant survives inviter revocation and its exact binding stays idempotent',async t=>{
 const f=await activationFixture(t),invite=await f.invite();await f.claimer.claim(invite.authorization,f.headers,invite.claim);
 const row=readEnrollment(f.store,invite.ready.id);assert.equal(row.state,'consumed');assert(row.idpClientId);
 const principal=await f.security.authenticate(invite.owner);f.security.revoke(f.device.id,principal);
 assert.deepEqual(readEnrollment(f.store,row.id),row);assert.equal((await f.security.authenticate(invite.authorization)).deviceId,row.deviceId);
 assert.equal(bindOperatorDeviceClient(f.store,{deviceId:row.deviceId,idpClientId:row.idpClientId}).idpClientId,row.idpClientId);
 assert.throws(()=>bindOperatorDeviceClient(f.store,{deviceId:row.deviceId,idpClientId:randomUUID()}));
 resetSecurityEpoch(f.store);assert.deepEqual(readEnrollment(f.store,row.id),row);await assert.rejects(f.security.authenticate(invite.authorization));
});
test('schema6 history constraints survive actual SQLite close and reopen',t=>{
 const path=scratch(t),store=new Store(path),identity=bootstrapOwner(store,{issuer:'https://idp.invalid/realms/history',subject:'history-owner'}),owner=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Owner'});
 const security=new AgencySecurity(store,{issuer:identity.issuer,audience:'polyloquy-api',introspectionClientId:'reference-api',introspectionSecret:'synthetic-history-no-real-credential'}),ledger=new EnrollmentLedger(store,security);
 const actor:Principal={identity,deviceId:owner.id,claims:{azp:owner.clientId,sub:identity.subject,exp:Math.floor(Date.now()/1000)+300,auth_time:Math.floor(Date.now()/1000),acr:'2'},token:'internal-not-jwt',freshUntil:0};
 const id=ledger.reserve(actor,{requestKey:randomUUID(),label:'Retired',platform:'ios',redirectUri:'app.polyloquy:/callback'}).status.id,target=ledger.beginProvision(actor,id);ledger.recordReady(actor,id,profileReadback(target));ledger.retire(actor,id);
 const original=readEnrollment(store,id);ledger.close();store.close();const reopened=new Store(path);try{
  assert.deepEqual(readEnrollment(reopened,id),original);assert.throws(()=>enrollOperatorDevice(reopened,{clientId:original.clientId,label:'Historical client'}));assert.throws(()=>enrollOperatorDevice(reopened,{clientId:`polyloquy-device-${randomUUID()}`,idpClientId:original.idpClientId,label:'Historical UUID'}));
  const duplicate:EnrollmentRecord={...original,id:randomUUID(),requestKey:randomUUID(),clientId:`polyloquy-device-${randomUUID()}`};
  assert.throws(()=>reopened.db.prepare('INSERT INTO security_enrollments VALUES(?,?,?,?)').run(duplicate.id,duplicate.requestKey,duplicate.clientId,JSON.stringify(duplicate)));
 }finally{reopened.close();}
});
