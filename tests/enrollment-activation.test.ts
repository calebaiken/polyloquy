import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {enrollmentTemp} from './enrollment-temp.fixture.js';
import {join,basename} from 'node:path';
import {performance} from 'node:perf_hooks';
import {AgencySecurity,enrollOperatorDevice,resetSecurityEpoch} from '../server/security.js';
import {DomainError,Store} from '../server/storage.js';
import {EnrollmentLedger} from '../server/enrollment.js';
import {EnrollmentClaimCoordinator} from '../server/enrollment-claim.js';
import {activationFixture} from './enrollment-activation.fixture.js';

const status=(code:number)=>(error:unknown)=>error instanceof DomainError&&error.statusCode===code;
const grants=(store:Store)=>Number(store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n);
async function until(check:()=>boolean){const end=performance.now()+1500;while(!check()){if(performance.now()>=end)throw Error('Activation reference precondition unavailable');await new Promise(r=>setTimeout(r,5));}}

test('pending proof is genuine, opaque, instance-bound and confers no ordinary API authority',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.claimContext(invite.claim);
 await assert.rejects(f.security.authenticate(invite.authorization),status(401));
 const proof=await f.security.authenticatePendingOwner(invite.authorization,context.proofTarget);
 assert.equal(Object.isFrozen(proof),true);assert.equal(JSON.stringify(proof).includes(invite.authorization.slice(7)),false);
 f.security.assertPendingOwnerProof(proof,context.proofTarget);
 assert.throws(()=>f.security.assertPendingOwnerProof({purpose:'pending-enrollment'},context.proofTarget),status(401));
 const other=new AgencySecurity(f.store,f.security.options);assert.throws(()=>other.assertPendingOwnerProof(proof,context.proofTarget),status(401));
 assert.throws(()=>f.security.assertPendingOwnerProof(proof,{...context.proofTarget,deviceId:randomUUID()}),status(401));
 assert.equal(grants(f.store),1);
});
test('wrong client/owner/token/signature/MFA and a structurally forged principal cannot become pending proof',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.claimContext(invite.claim);
 const invalid:unknown[]=[{identity:f.identity,deviceId:invite.ready.deviceId,claims:{acr:'2'}},invite.owner,'Bearer '+invite.claim.ticket,invite.authorization.slice(0,-8)+'AAAAAAAA'];
 for(const patch of [{sub:'foreign-owner'},{aud:'foreign-api'},{iss:'https://foreign.invalid/realm'},{typ:'ID'},{acr:'1'},{auth_time:Math.floor(f.clock/1000)-301},{auth_time:Math.floor(f.clock/1000)+1},{auth_time:-1},{auth_time:f.clock/1000-0.5},{act:{sub:'service'}},{jti:undefined}])invalid.push(`Bearer ${await f.token({azp:invite.ready.clientId,...patch})}`);
 for(const authorization of invalid)await assert.rejects(f.security.authenticatePendingOwner(authorization,context.proofTarget),status(401));
 assert.equal(grants(f.store),1);assert.equal(f.record(invite.ready.id).state,'ready');
});
test('MFA300 passes, live inactive introspection denies, and no positive pending-proof result is cached',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.claimContext(invite.claim);
 const authorization=`Bearer ${await f.token({azp:invite.ready.clientId,auth_time:Math.floor(f.clock/1000)-300})}`;
 await f.security.authenticatePendingOwner(authorization,context.proofTarget);const prior=f.introspections;
 f.setActive(false);await assert.rejects(f.security.authenticatePendingOwner(authorization,context.proofTarget),status(401));assert(f.introspections>prior);
 f.setActive(true);await f.security.authenticatePendingOwner(authorization,context.proofTarget);assert.equal(grants(f.store),1);
});
test('opaque pending proof expires after its five-second live-introspection window',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.claimContext(invite.claim);
 const proof=await f.security.authenticatePendingOwner(invite.authorization,context.proofTarget);
 await new Promise(r=>setTimeout(r,5100));assert.throws(()=>f.security.assertPendingOwnerProof(proof,context.proofTarget),status(401));
});
test('one verified claim atomically consumes the ticket and admits the exact new installation',async t=>{
 const f=await activationFixture(t),invite=await f.invite();
 const result=await f.claimer.claim(invite.authorization,f.headers,invite.claim);
 assert.equal(result.deviceId,invite.ready.deviceId);assert.equal(result.clientId,invite.ready.clientId);assert.equal(result.state,'active');assert.equal(grants(f.store),2);
 assert.equal((await f.security.authenticate(invite.authorization)).deviceId,result.deviceId);
 const record=f.record(invite.ready.id);assert.equal(record.state,'consumed');assert.equal(record.secretHash,undefined);
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(409));
 assert.equal(grants(f.store),2);assert.equal(f.creates,1);
 const actor=await f.security.authenticate(invite.owner);assert.throws(()=>f.ledger.retire(actor,invite.ready.id),status(409));
});
test('two independently verified pending proofs have exactly one transaction winner',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.beginClaimAttempt(invite.claim);f.ledger.beginClaimAttempt(invite.claim);
 const readback=await f.reader.read(context.client,new AbortController().signal);
 const proofs=await Promise.all([f.security.authenticatePendingOwner(invite.authorization,context.proofTarget),f.security.authenticatePendingOwner(invite.authorization,context.proofTarget)]);
 const outcomes=await Promise.allSettled(proofs.map(proof=>Promise.resolve().then(()=>f.ledger.consumeClaim(invite.claim,context,readback,proof))));
 assert.equal(outcomes.filter(row=>row.status==='fulfilled').length,1);assert.equal(outcomes.filter(row=>row.status==='rejected').length,1);assert.equal(grants(f.store),2);assert.equal(f.record(invite.ready.id).state,'consumed');
});
test('two concurrent complete claim requests admit one installation and never retry provisioning',async t=>{
 const f=await activationFixture(t),invite=await f.invite();
 const outcomes=await Promise.allSettled([f.claimer.claim(invite.authorization,f.headers,invite.claim),f.claimer.claim(invite.authorization,f.headers,invite.claim)]);
 assert.equal(outcomes.filter(row=>row.status==='fulfilled').length,1);assert.equal(grants(f.store),2);assert.equal(f.creates,1);
});
test('transaction audit failure rolls back both grant and consume; a fresh retry cannot duplicate admission',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),context=f.ledger.beginClaimAttempt(invite.claim),readback=await f.reader.read(context.client,new AbortController().signal);
 const proof=await f.security.authenticatePendingOwner(invite.authorization,context.proofTarget),original=f.store.event;
 const fault=t.mock.method(f.store,'event',(...args:Parameters<Store['event']>)=>{if(args[0]==='security.enrollment_consumed')throw Error('Synthetic transaction audit cut');return original.apply(f.store,args);});
 assert.throws(()=>f.ledger.consumeClaim(invite.claim,context,readback,proof));assert.equal(grants(f.store),1);assert.equal(f.record(invite.ready.id).state,'ready');
 fault.mock.restore();f.ledger.consumeClaim(invite.claim,context,readback,proof);assert.equal(grants(f.store),2);assert.equal(f.record(invite.ready.id).state,'consumed');
});
test('inviter revocation, epoch, mapping or stale MFA during profile I/O prevent atomic admission',async t=>{
 for(const mode of ['revocation','epoch','mapping','mfa'] as const)await t.test(mode,async child=>{
  const f=await activationFixture(child),invite=await f.invite(),actor=await f.security.authenticate(invite.owner);
  const authorization=mode==='mfa'?`Bearer ${await f.token({azp:invite.ready.clientId,auth_time:Math.floor(f.clock/1000)-299})}`:invite.authorization;
  f.readWith(async target=>{
   if(mode==='revocation')f.security.revoke(f.device.id,actor);else if(mode==='epoch')resetSecurityEpoch(f.store);else if(mode==='mapping')f.store.put('settings',{id:'agency-security-v1',identity:{...f.identity,accountId:randomUUID(),workspaceId:randomUUID()}});else f.advance(2000);
   return structuredClone(f.profiles.get(target.clientId));
  });
  await assert.rejects(f.claimer.claim(authorization,f.headers,invite.claim));assert.equal(grants(f.store),1);assert.notEqual(f.record(invite.ready.id).state,'consumed');
 });
});
test('invitation lifetime599999 permits claim, lifetime600000 refuses without a new grant',async t=>{
 for(const age of [599999,600000])await t.test(String(age),async child=>{
  const f=await activationFixture(child),invite=await f.invite();f.advance(age);
  const authorization=`Bearer ${await f.token({azp:invite.ready.clientId})}`;
  if(age===599999){await f.claimer.claim(authorization,f.headers,invite.claim);assert.equal(grants(f.store),2);}else{await assert.rejects(f.claimer.claim(authorization,f.headers,invite.claim),status(409));assert.equal(grants(f.store),1);}
 });
});
test('wrong ticket/header/profile never consumes authority or changes the immutable target',async t=>{
 const f=await activationFixture(t),invite=await f.invite();
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,{...invite.claim,ticket:'A'.repeat(43)}),status(409));
 await assert.rejects(f.claimer.claim(invite.authorization,{...f.headers,'x-polyloquy-epoch':randomUUID()},invite.claim),status(409));
 const profile=f.profiles.get(invite.ready.clientId)!;profile.redirectUris=['http://foreign.invalid/*'];
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(409));assert.equal(grants(f.store),1);assert.equal(f.record(invite.ready.id).state,'ready');
});
test('valid-ticket failed proofs have eight bounded attempts, then refuse before further identity/profile work',async t=>{
 const f=await activationFixture(t),invite=await f.invite();
 for(let i=0;i<8;i++)await assert.rejects(f.claimer.claim('Bearer invalid-proof',f.headers,invite.claim),status(401));
 const prior=f.introspections;await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(429));assert.equal(f.introspections,prior);assert.equal(f.reads,0);assert.equal(grants(f.store),1);
});
test('claim-attempt audit revocation prevents any profile read or new grant',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),actor=await f.security.authenticate(invite.owner);
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_claim_attempt')f.security.revoke(f.device.id,actor);});
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(409));assert.equal(f.reads,0);assert.equal(grants(f.store),1);
});
test('postcommit new-device revocation cannot return an active receipt or reset the consumed invitation',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),actor=await f.security.authenticate(invite.owner);
 f.store.events.on('event',event=>{if(event.type==='security.enrollment_consumed')f.security.revoke(String(event.data.deviceId),actor);});
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(401));assert.equal(f.record(invite.ready.id).state,'consumed');assert.equal(grants(f.store),2);
 await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(409));assert.equal(grants(f.store),2);
});
test('ignored-abort read retains all four slots and coordinator ownership through close',async t=>{
 const f=await activationFixture(t),invite=await f.invite(),releases:Array<()=>void>=[];
 f.readWith(target=>new Promise(resolve=>{releases.push(()=>resolve(structuredClone(f.profiles.get(target.clientId))));}));
 const requests=Array.from({length:4},()=>f.claimer.claim(invite.authorization,f.headers,invite.claim));
 try{
  await until(()=>f.reads===4);await assert.rejects(f.claimer.claim(invite.authorization,f.headers,invite.claim),status(429));
  f.claimer.close();const outcomes=await Promise.allSettled(requests);assert(outcomes.every(row=>row.status==='rejected'));
  assert.throws(()=>new EnrollmentClaimCoordinator(f.ledger,f.reader),status(503));assert.equal(grants(f.store),1);
  for(const release of releases)release();await new Promise<void>(r=>setImmediate(r));
  const replacement=new EnrollmentClaimCoordinator(f.ledger,f.reader);replacement.close();assert.equal(grants(f.store),1);
 }finally{for(const release of releases)release();await Promise.allSettled(requests);}
});
test('capacity reservation transitions into the sixteenth active grant without a seventeenth',async t=>{
 const f=await activationFixture(t),invite=await f.invite();
 for(let i=0;i<14;i++)enrollOperatorDevice(f.store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Capacity reference'});
 await f.claimer.claim(invite.authorization,f.headers,invite.claim);assert.equal(grants(f.store),16);
 await assert.rejects(f.coordinator.issue(invite.owner,f.headers,{requestKey:randomUUID(),label:'Over capacity',platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'}),status(409));assert.equal(f.creates,1);
});
test('actual SQLite reopen preserves one consumed grant and stores neither invitation nor access token',async t=>{
 const folder=enrollmentTemp('activation-reopen-'),dbPath=join(folder,'agency.sqlite'),f=await activationFixture(t,dbPath),invite=await f.invite();
 await f.claimer.claim(invite.authorization,f.headers,invite.claim);f.claimer.close();f.coordinator.close();f.stopStore();
 const reopened=new Store(dbPath),security=new AgencySecurity(reopened,f.security.options),ledger=new EnrollmentLedger(reopened,security);
 try{
  assert.equal(grants(reopened),2);assert.equal((await security.authenticate(invite.authorization)).deviceId,invite.ready.deviceId);
  assert.throws(()=>ledger.claimContext(invite.claim),status(409));
  const persisted=JSON.parse(String(reopened.db.prepare('SELECT data FROM security_enrollments WHERE id=?').get(invite.ready.id)?.data));assert.equal(persisted.state,'consumed');assert.equal(persisted.secretHash,undefined);
 }finally{ledger.close();reopened.close();}
 const bytes=readFileSync(dbPath);assert.equal(bytes.includes(invite.claim.ticket),false);assert.equal(bytes.includes(invite.authorization.slice(7)),false);
 writeFileSync(join(folder,'readback.json'),JSON.stringify({scope:'Actual SQLite close/reopen after reference claim; not process crash/provider/native recovery',result:'PASS',grantRows:2,consumedRows:1,plaintextTicket:false,accessToken:false},null,2)+'\n');t.diagnostic('Activation reopen evidence: '+basename(folder));
});
