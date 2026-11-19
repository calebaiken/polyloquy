import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {Store} from '../server/storage.js';
import {AgencySecurity,bootstrapOwner,enrollOperatorDevice,type Principal} from '../server/security.js';
import {EnrollmentLedger,type EnrollmentRecord} from '../server/enrollment.js';
import {profileReadback} from './enrollment-profile.fixture.js';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'polyloquy-setup-')),dbPath=join(root,'forum.sqlite'),store=new Store(dbPath);
 const identity=bootstrapOwner(store,{issuer:'https://identity.example/realms/private',subject:'owner-fixture'}),grant=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Windows fixture'});
 const input={origin:'https://agency.example',deviceId:grant.id,platform:'windows',redirectUri:'http://127.0.0.1:18282/callback'};
 const run=(raw:unknown=input)=>{writeFileSync(join(root,'input.json'),JSON.stringify(raw));return spawnSync(process.execPath,['--max-old-space-size=64',resolve('scripts/export-native-setup.mjs'),join(root,'input.json')],{encoding:'utf8',timeout:15000,windowsHide:true,env:{...process.env,FORUM_DATA_DIR:root}});};
 const digest=()=>createHash('sha256').update(readFileSync(dbPath)).digest('hex');
 return {root,dbPath,store,identity,grant,input,run,digest};
}
test('trusted setup CLI exports the exact existing active identity in a read-only snapshot',()=>{
 const f=fixture();f.store.close();const before=f.digest(),result=f.run();assert.equal(result.status,0,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),{version:1,origin:f.input.origin,issuer:f.identity.issuer,redirectUri:f.input.redirectUri,clientId:f.grant.clientId,ownerSubject:f.identity.subject,agencyId:f.identity.id,epoch:f.identity.epoch,accountId:f.identity.accountId,workspaceId:f.identity.workspaceId,platform:'windows'});
 assert.equal(f.digest(),before);assert(!/access_token|refresh_token|client_secret/.test(result.stdout));
});
test('setup CLI refuses revoked stale missing and inconsistent grants without changing the database',()=>{
 for(const state of ['revoked','stale','missing','inconsistent']){
  const f=fixture();
  if(state==='missing')f.store.db.prepare('DELETE FROM security_devices WHERE id=?').run(f.grant.id);
  else f.store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify({...f.grant,...(state==='revoked'?{state:'revoked'}:state==='stale'?{epoch:randomUUID()}:{clientId:`polyloquy-device-${randomUUID()}`})}),f.grant.id);
  f.store.close();const before=f.digest(),result=f.run();assert.equal(result.status,1,state);assert.equal(result.stdout,'');assert.match(result.stderr,/Setup export failed/);assert.equal(f.digest(),before);
 }
});
test('setup CLI refuses malformed origins callbacks unknown fields and older schemas without migration or input leaks',()=>{
 const f=fixture();f.store.close();const before=f.digest();
 for(const patch of [{origin:'http://agency.example'},{origin:'https://user:canary@agency.example'},{redirectUri:'http://127.0.0.1:18282/callback?'},{redirectUri:'http://localhost:18282/callback'},{clientSecret:'PRIVATE_INPUT_CANARY'}]){
  const result=f.run({...f.input,...patch});assert.equal(result.status,1);assert.equal(result.stdout,'');assert(!result.stderr.includes('PRIVATE_INPUT_CANARY'));assert(!result.stderr.includes('canary'));assert.equal(f.digest(),before);
 }
 const legacy=new Store(f.dbPath);legacy.db.prepare('DELETE FROM migrations WHERE version=6').run();legacy.close();const legacyBefore=f.digest(),result=f.run();assert.equal(result.status,1);assert.equal(f.digest(),legacyBefore);
});

function readyFixture(platform:'windows'|'ios'='windows'){
 const f=fixture();
 const security=new AgencySecurity(f.store,{issuer:f.identity.issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:'local-test-only-not-used-for-requests'});
 const ledger=new EnrollmentLedger(f.store,security);
 const now=Math.floor(Date.now()/1000);
 const principal:Principal={identity:f.identity,deviceId:f.grant.id,claims:{azp:f.grant.clientId,sub:f.identity.subject,exp:now+300,acr:'2',auth_time:now},token:'synthetic',freshUntil:0};
 const redirectUri=platform==='windows'?'http://127.0.0.1:49199/callback':'app.polyloquy:/callback';
 const id=ledger.reserve(principal,{requestKey:randomUUID(),label:'New installation',platform,redirectUri}).status.id;
 const target=ledger.beginProvision(principal,id);
 ledger.recordReady(principal,id,profileReadback(target));
 const input={origin:f.input.origin,enrollmentId:id};
 const stored=f.store.db.prepare('SELECT data FROM security_enrollments WHERE id=?').get(id);
 const record=JSON.parse(String(stored?.data)) as EnrollmentRecord;
 return {...f,ledger,principal,target,input,record};
}

test('ready reservation exports only trusted native setup and leaves the ticket and device grant untouched',()=>{
 for(const platform of ['windows','ios'] as const){
  const f=readyFixture(platform);
  try{
   const result=f.run(f.input);
   assert.equal(result.status,0,result.stderr);
   assert.deepEqual(JSON.parse(result.stdout),{version:1,origin:f.input.origin,issuer:f.identity.issuer,redirectUri:f.target.redirectUri,clientId:f.target.clientId,ownerSubject:f.identity.subject,agencyId:f.identity.id,epoch:f.identity.epoch,accountId:f.identity.accountId,workspaceId:f.identity.workspaceId,platform});
   const delivered=f.ledger.takeDelivery(f.principal,f.record.id);
   assert(!result.stdout.includes(delivered.ticket));
   assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,1);
   assert.deepEqual(JSON.parse(String(f.store.db.prepare('SELECT data FROM security_enrollments WHERE id=?').get(f.record.id)?.data)),f.record);
   assert.equal(f.run(f.input).stdout,result.stdout,'public setup remains readable after separate one-use ticket delivery');
  }finally{f.ledger.close();f.store.close();}
 }
});

test('pending setup rejects changed, expired or unclaimable bindings and competing input modes',async()=>{
 const {exportNativeSetup}=await import(pathToFileURL(resolve('scripts/export-native-setup.mjs')).href);
 const f=readyFixture();
 try{
  const read=(input:unknown=f.input)=>exportNativeSetup(f.dbPath,input);
  for(const extra of [{deviceId:f.grant.id},{clientId:f.target.clientId},{redirectUri:f.target.redirectUri},{platform:'windows'},{ticket:'PRIVATE-TICKET-CANARY'}]){
   assert.throws(()=>read({...f.input,...extra}));
  }
  assert.throws(()=>read({...f.input,enrollmentId:randomUUID()}));
  const writeRecord=(patch:Record<string,unknown>)=>f.store.db.prepare('UPDATE security_enrollments SET data=? WHERE id=?').run(JSON.stringify({...f.record,...patch}),f.record.id);
  const now=Date.now();
  for(const patch of [
   ...['reserved','provisioning','uncertain','retired','consumed'].map(state=>({state})),
   {id:randomUUID()},{requestKey:randomUUID()},{clientId:f.grant.clientId},{agencyId:randomUUID()},{epoch:randomUUID()},
   {accountId:randomUUID()},{workspaceId:randomUUID()},{issuer:'https://identity.example/realms/changed'},{ownerSubject:'different-owner'},
   {createdAt:now-600000,expiresAt:now},{createdAt:now+60000,expiresAt:now+660000},{expiresAt:f.record.expiresAt+1},
   {claimAttempts:8},{profileHash:undefined},{idpClientId:undefined},{secretHash:undefined},{createOutstanding:true},
   {redirectUri:'http://127.0.0.1:49200/callback'},{platform:'ios'},{deviceId:f.grant.id},{actorDeviceId:randomUUID()},
  ]){
   writeRecord(patch);assert.throws(()=>read(),Object.keys(patch).join(','));
  }
  writeRecord({});
  f.store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify({...f.grant,state:'revoked'}),f.grant.id);
  assert.throws(()=>read());
  const denied=f.run({...f.input,ticket:'PRIVATE-TICKET-CANARY'});
  assert.equal(denied.status,1);assert.equal(denied.stdout,'');assert(!denied.stderr.includes('PRIVATE-TICKET-CANARY'));
 }finally{f.ledger.close();f.store.close();}
});
