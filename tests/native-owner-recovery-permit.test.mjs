import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {authorityDisposition,permitStoppedProvider,verifyOfflineCaller} from '../scripts/native-owner-recovery-permit.mjs';

function fixture(t){
    const tmp=realpathSync(mkdtempSync(join(tmpdir(),'recovery-permit-')));
    t.after(()=>rmSync(tmp,{recursive:true,force:true}));
    const local=join(tmp,'docs','local'),root=join(local,'keycloak-postgres-runtime-'+randomUUID()),dir=join(root,'owner-recovery');
    mkdirSync(dir,{recursive:true});
    const runId=randomUUID(),recoveryId=randomUUID(),auditEventId=2,wrapperPid=7;
    const runDir=join(local,'native-keycloak-run-'+runId);
    mkdirSync(runDir);
    const cancellationFile=join(runDir,'stop-requested');
    const save=(file,value)=>writeFileSync(file,JSON.stringify(value));
    save(join(root,'native-launcher-owner.json'),{nativeRunId:runId,wrapperPid,cancellationFile});
    save(join(root,'native-owner-recovery-intent.json'),{runId,recoveryId,wrapperPid});
    save(join(root,'native-owner-recovery-maintenance.json'),{runId,recoveryId,auditEventId});
    const t0=1700000000000,events=[];
    const witness={runId,recoveryId,wrapperPid,auditEventId,oldJvmStopped:true,identityPortClosed:true,stoppedAtMs:t0,challenge:randomUUID()};
    const ready=join(dir,'stopped-provider.json'),permit=join(dir,'offline-permit.json'),used=join(dir,'offline-permit-consumed.json');
    const state={clock:t0,active:true};
    const args={root,runId,auditEventId,expectedWrapperPid:wrapperPid,wrapperActive:()=>state.active,now:()=>state.clock,deadline:t0+500000,
        pause:async()=>{state.clock+=10000;},stopOwnedJava:async()=>{events.push('stop');save(ready,witness);},
        capacity:async()=>{events.push('capacity');assert.ok(existsSync(ready));assert.equal(existsSync(permit),false);}};
    return {state,args,witness,events,ready,permit,used,cancellationFile,save};
}

test('a verified stopped JVM precedes capacity, id-bound publication and one-use consumption',async t=>{
    const f=fixture(t),read=await permitStoppedProvider(f.args);
    assert.deepEqual(f.events,['stop','capacity']);
    assert.throws(read);
    renameSync(f.permit,f.used);
    const direct={root:f.args.root,runId:f.args.runId,recoveryId:f.witness.recoveryId,auditEventId:2,callerPid:7,checkFresh:true,now:f.args.now};
    assert.equal(verifyOfflineCaller(direct),f.witness.challenge);
    assert.throws(()=>verifyOfflineCaller({...direct,callerPid:88}),/CALLER_OR_PERMIT/);
    assert.throws(()=>verifyOfflineCaller({...direct,auditEventId:3}),/CALLER_OR_PERMIT/);
    assert.throws(()=>verifyOfflineCaller({...direct,now:()=>f.state.clock+10000}),/CALLER_OR_PERMIT/);
    assert.deepEqual(read(),{oldJvmStopped:true,identityPortClosed:true,freshCapacityChecked:true,consumedBeforeOfflineAction:true});
    const old=JSON.parse(readFileSync(f.used,'utf8'));
    f.save(f.used,{...old,challenge:randomUUID()});
    assert.throws(read,/PERMIT_UNCONFIRMED/);
    await assert.rejects(permitStoppedProvider(f.args),/NOT_FRESH/);
});

for(const [name,change] of [
    ['foreign run',f=>{f.witness.runId=randomUUID();}],
    ['wrong wrapper',f=>{f.witness.wrapperPid++;}],
    ['foreign OS wrapper handle',f=>{f.args.expectedWrapperPid++;}],
    ['different audit',f=>{f.witness.auditEventId++;}],
    ['unconfirmed JVM stop',f=>{f.witness.oldJvmStopped=false;}],
    ['live identity listener',f=>{f.witness.identityPortClosed=false;}],
    ['stale witness',f=>{f.witness.stoppedAtMs--;}],
    ['future witness',f=>{f.witness.stoppedAtMs++;}],
    ['missing challenge',f=>{delete f.witness.challenge;}],
    ['old consumption',f=>{f.save(f.used,{});}],
    ['unavailable owner',f=>{f.state.active=false;}],
    ['stop failure',f=>{f.args.stopOwnedJava=async()=>{throw Error('failed to stop');};}],
    ['missing witness',f=>{f.args.stopOwnedJava=async()=>{};}],
    ['capacity refusal',f=>{f.args.capacity=async()=>{throw Error('RESOURCE_FLOOR_REFUSED');};}],
    ['expired measurement',f=>{f.args.capacity=async()=>{f.state.clock+=10000;};}],
    ['wrapper exit during measure',f=>{f.args.capacity=async()=>{f.state.active=false;};}],
    ['cancellation during measure',f=>{f.args.capacity=async()=>{writeFileSync(f.cancellationFile,'stop');};}],
    ['substituted witness',f=>{f.args.capacity=async()=>{f.save(f.ready,{...f.witness,challenge:randomUUID()});};}],
]){
    test(name+' does not publish an offline startup permit',async t=>{
        const f=fixture(t);
        change(f);
        await assert.rejects(permitStoppedProvider(f.args));
        assert.equal(existsSync(f.permit),false);
    });
}

test('unconfirmed temporary authority in a closed fixture requires operator inspection',()=>{
    const d=(intent,created,retired)=>authorityDisposition({authorityIntent:intent,creationConfirmed:created,
        retirementConfirmed:retired,isolatedProcessesClosed:true});
    assert.equal(d(false,false,false).status,'OFFLINE_AUTHORITY_NEVER_REQUESTED');
    for(const args of [[true,false,false],[true,true,false],[false,true,false],[false,false,true]]){
        assert.equal(d(...args).status,'TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED');
        assert.equal(d(...args).operatorAction,'KEEP_SYNTHETIC_AGENCY_STOPPED_AND_FENCED');
    }
    assert.equal(d(true,true,true).status,'ABSENT_BY_PROVIDER_READBACK');
});
