import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeStartupBudget,nativeStartupLimits,waitForNativeStartupPermit} from '../scripts/native-keycloak-startup.mjs';
const runId='93c73a73-1f8f-4920-82f9-51755448b63f',wrapperPid=1234;
const row=(sequence,elapsedMs)=>({sequence,phase:['prepare','postgres','identity'][sequence-1],elapsedMs});
const journal=(...phases)=>({version:1,nativeRunId:runId,wrapperPid,phases});
const create=()=>new NativeStartupBudget({runId,wrapperPid,startedAtMs:0});
const hash='a'.repeat(64);
function request(samples,{initial=100,sampleTime=20,assertCurrent=()=>{}}={}){
 const b=create();b.observe(journal(row(1,0),row(2,100)),100);
 let clock=initial,count=0;
 const run=()=>waitForNativeStartupPermit({budget:b,sequence:2,journalSha256:hash,now:()=>clock,assertCurrent,
  sample:async()=>{clock+=sampleTime;const result=samples[count++]??'RESOURCE_FLOOR_REFUSED';if(result!==true)throw Error(result);},
  pause:async n=>{clock+=n;}});
 return {run,b,count:()=>count};
}
test('phase admission issues one permit only after a valid fresh sample',async()=>{
 const s=request(['RESOURCE_FLOOR_REFUSED','RESOURCE_FLOOR_REFUSED',true]);
 const permit=await s.run();assert.equal(s.count(),3);assert.equal(permit.journalSha256,hash);
 assert.equal(s.b.snapshot().needsPermit,false);await assert.rejects(s.run(),/PERMIT_ORDER/);
});
test('expired, missing or no longer owned phase stays unpermitted',async()=>{
 const expired=request([true],{initial:10099,sampleTime:1});await assert.rejects(expired.run(),/PERMIT_EXPIRED/);
 assert.equal(expired.b.snapshot().needsPermit,true);
 const low=request([],{initial:10095,sampleTime:1});await assert.rejects(low.run(),/PERMIT_EXPIRED|RESOURCE_FLOOR_REFUSED/);
 assert.equal(low.count(),1);assert.equal(low.b.snapshot().needsPermit,true);
 for(const error of ['OWNED_RUN_CANCELLED','STARTUP_JOURNAL_CHANGED_DURING_ADMISSION']){
  let checks=0;const target=request([true],{assertCurrent:()=>{if(++checks===2)throw Error(error);}});
  await assert.rejects(target.run(),new RegExp(error));assert.equal(target.b.snapshot().needsPermit,true);
 }
 const broken=request(['unreadable observer']);await assert.rejects(broken.run(),/unreadable observer/);
 assert.equal(broken.count(),1);assert.equal(broken.b.snapshot().needsPermit,true);
});
test('separate finite preparation/database/identity budgets require owned resource permits',()=>{
 const b=create();b.observe(journal(row(1,0)),1);assert.equal(b.tick(299999).phase,'prepare');
 const pg=b.observe(journal(row(1,0),row(2,299999)),299999);assert.equal(pg.needsPermit,true);
 assert.deepEqual(b.grant(2,300000,hash),{version:2,nativeRunId:runId,wrapperPid,sequence:2,phaseStartedMs:299999,maxAgeMs:10000,journalSha256:hash});
 b.observe(journal(row(1,0),row(2,299999),row(3,419998)),419998);assert.throws(()=>b.ready(419999));
 b.grant(3,419999,hash);assert.equal(b.ready(659997).phase,'identity');assert.throws(()=>b.ready(659998),/STARTUP_PHASE_DEADLINE/);
});
test('missing journal expires under initial preparation limit instead of creating a new wait window',()=>{
 const b=create();b.tick(299999);assert.throws(()=>b.tick(300000),/STARTUP_PHASE_DEADLINE/);
});
test('ownership, fields, future timestamps, malformed order, and elapsed rewrites fail',async t=>{
 const variants=[
  ['foreign-run',frame=>{frame.nativeRunId='00000000-0000-4000-8000-000000000000';}],
  ['foreign-pid',frame=>{frame.wrapperPid++;}],['extra-field',frame=>{frame.secret='not-permitted';}],
  ['missing-first',frame=>{frame.phases=[row(2,1)];}],['prepare-offset',frame=>{frame.phases[0].elapsedMs=1;}],
  ['future',frame=>{frame.phases.push(row(2,200));}],['fractional',frame=>{frame.phases[0].elapsedMs=0.1;}],
  ['negative',frame=>{frame.phases[0].elapsedMs=-1;}],['duplicate',frame=>{frame.phases.push(row(1,0));}],
  ['identity-skip',frame=>{frame.phases.push(row(2,1),row(3,2));}],['unknown-phase',frame=>{frame.phases[0].phase='ready';}],
 ];
 for(const [name,change] of variants)await t.test(name,()=>{const b=create(),frame=journal(row(1,0));change(frame);assert.throws(()=>b.observe(frame,100));});
 const b=create();b.observe(journal(row(1,0),row(2,1)),100);assert.throws(()=>b.observe(journal(row(1,0),row(2,2)),101),/STARTUP_JOURNAL_REWRITE/);
});
test('completed phases cannot exceed the declared edge, replay progress or reset deadlines',()=>{
 const b=create();assert.throws(()=>b.observe(journal(row(1,0),row(2,300000)),300000),/STARTUP_COMPLETED_PHASE_DEADLINE/);
 const c=create();c.observe(journal(row(1,0),row(2,1)),1);c.grant(2,2,hash);
 assert.throws(()=>c.observe(journal(row(1,0),row(2,1),row(3,120001)),120001),/STARTUP_COMPLETED_PHASE_DEADLINE/);
 const d=create();d.observe(journal(row(1,0),row(2,100)),100);assert.throws(()=>d.observe(journal(row(1,0)),101),/STARTUP_JOURNAL_REWIND/);
});
test('permits require the current observed phase, never duplicate or future grant',()=>{
 const b=create();assert.throws(()=>b.grant(2,1,hash));b.observe(journal(row(1,0),row(2,2)),2);
 assert.throws(()=>b.grant(3,3,hash));assert.throws(()=>b.grant(2,3,'wrong'),/STARTUP_PERMIT_JOURNAL_HASH/);b.grant(2,4,hash);assert.throws(()=>b.grant(2,5,hash));
});
test('resource permits cannot be granted at or beyond their request-age deadline',()=>{
 const b=create();b.observe(journal(row(1,0),row(2,2)),2);assert.throws(()=>b.grant(2,10002,hash),/STARTUP_PERMIT_EXPIRED/);
 const c=create();c.observe(journal(row(1,0),row(2,2)),2);assert.equal(c.grant(2,10001,hash).maxAgeMs,10000);
});
test('monotonic/total limits and immutable policy cannot be bypassed',()=>{
 const b=create();b.tick(10);assert.throws(()=>b.tick(9),/STARTUP_MONOTONIC_CLOCK/);
 assert.throws(()=>create().tick(660000),/STARTUP_TOTAL_DEADLINE/);
 assert.throws(()=>new NativeStartupBudget({runId,wrapperPid,startedAtMs:0,limits:{...nativeStartupLimits,prepareSeconds:900}}),/STARTUP_DECLARED_LIMITS/);
 assert.equal(Object.isFrozen(nativeStartupLimits),true);
});
