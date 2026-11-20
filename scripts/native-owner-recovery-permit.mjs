import {existsSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {demand,uuidPattern} from './native-owner-recovery-fence.mjs';

function read(file){
    const stat=lstatSync(file);
    demand(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size>0&&stat.size<=8192&&
        realpathSync(file)===file,'RECOVERY_HANDOFF_FILE');
    return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

function matches(record,target){
    return ['runId','recoveryId','auditEventId','wrapperPid'].every(key=>record[key]===target[key]);
}

export async function permitStoppedProvider({root,runId,auditEventId,expectedWrapperPid,stopOwnedJava,wrapperActive,capacity,deadline,
    now=Date.now,pause=sleep}){
    demand(uuidPattern.test(runId)&&realpathSync(root)===root&&basename(root).startsWith('keycloak-postgres-runtime-')&&
        uuidPattern.test(basename(root).slice('keycloak-postgres-runtime-'.length))&&basename(dirname(root))==='local'&&
        basename(dirname(dirname(root)))==='docs','RECOVERY_HANDOFF_ROOT');
    const owner=read(join(root,'native-launcher-owner.json'));
    const intent=read(join(root,'native-owner-recovery-intent.json'));
    const maintenance=read(join(root,'native-owner-recovery-maintenance.json'));
    const target={runId,recoveryId:intent.recoveryId,auditEventId,wrapperPid:intent.wrapperPid};
    demand(uuidPattern.test(runId)&&uuidPattern.test(target.recoveryId)&&runId!==target.recoveryId&&
        intent.runId===runId&&owner.nativeRunId===runId&&Number.isSafeInteger(target.wrapperPid)&&target.wrapperPid>0&&
        expectedWrapperPid===target.wrapperPid&&owner.wrapperPid===target.wrapperPid&&owner.cancellationFile===join(dirname(root),'native-keycloak-run-'+runId,'stop-requested')&&
        Number.isSafeInteger(auditEventId)&&auditEventId>0&&
        maintenance.runId===runId&&maintenance.recoveryId===target.recoveryId&&maintenance.auditEventId===auditEventId,
        'RECOVERY_HANDOFF_BINDING');
    const dir=join(root,'owner-recovery');
    demand(realpathSync(dir)===dir,'RECOVERY_HANDOFF_ROOT');
    const ready=join(dir,'stopped-provider.json'),permit=join(dir,'offline-permit.json'),consumed=join(dir,'offline-permit-consumed.json');
    const active=()=>wrapperActive()&&!existsSync(owner.cancellationFile)&&now()<deadline;
    demand(active()&&![ready,permit,consumed].some(existsSync),'RECOVERY_HANDOFF_NOT_FRESH');
    const requested=now();
    await stopOwnedJava();
    const waitUntil=Math.min(deadline,requested+60000);
    while(!existsSync(ready)){
        demand(active()&&now()<waitUntil,'RECOVERY_STOP_WITNESS_TIMEOUT');
        await pause(200);
    }
    const witness=read(ready);
    const valid=()=>active()&&matches(witness,target)&&uuidPattern.test(witness.challenge)&&witness.oldJvmStopped===true&&
        witness.identityPortClosed===true&&Number.isSafeInteger(witness.stoppedAtMs)&&witness.stoppedAtMs>=requested&&
        witness.stoppedAtMs<=now()&&now()-witness.stoppedAtMs<30000;
    demand(valid(),'RECOVERY_STOP_WITNESS');
    const measuredFromMs=now();
    await capacity();
    const issuedMs=now();
    demand(valid()&&issuedMs>=measuredFromMs&&issuedMs-measuredFromMs<10000&&
        JSON.stringify(read(ready))===JSON.stringify(witness)&&!existsSync(consumed),'RECOVERY_CAPACITY_PERMIT_STALE');
    const grant={...target,challenge:witness.challenge,measuredFromMs,issuedMs};
    writeFileSync(permit,JSON.stringify(grant)+'\n',{flag:'wx',mode:0o600});
    return ()=>{
        const actual=read(consumed);
        demand(!existsSync(permit)&&matches(actual,target)&&actual.challenge===grant.challenge&&
            actual.measuredFromMs===measuredFromMs&&actual.issuedMs===issuedMs,'RECOVERY_OFFLINE_PERMIT_UNCONFIRMED');
        return {oldJvmStopped:true,identityPortClosed:true,freshCapacityChecked:true,consumedBeforeOfflineAction:true};
    };
}

export function verifyOfflineCaller({root,runId,recoveryId,auditEventId,callerPid,checkFresh=false,now=Date.now}){
    const dir=join(root,'owner-recovery'),target={runId,recoveryId,auditEventId,wrapperPid:callerPid};
    const owner=read(join(root,'native-launcher-owner.json')),intent=read(join(root,'native-owner-recovery-intent.json'));
    const request=read(join(root,'native-owner-recovery-maintenance.json')),witness=read(join(dir,'stopped-provider.json'));
    const consumed=read(join(dir,'offline-permit-consumed.json'));
    demand(uuidPattern.test(runId)&&uuidPattern.test(recoveryId)&&runId!==recoveryId&&Number.isSafeInteger(callerPid)&&callerPid>0&&
        Number.isSafeInteger(auditEventId)&&auditEventId>0&&owner.nativeRunId===runId&&owner.wrapperPid===callerPid&&
        intent.runId===runId&&intent.wrapperPid===callerPid&&intent.recoveryId===recoveryId&&request.runId===runId&&
        request.recoveryId===recoveryId&&request.auditEventId===auditEventId&&matches(witness,target)&&matches(consumed,target)&&
        uuidPattern.test(witness.challenge)&&consumed.challenge===witness.challenge&&witness.oldJvmStopped===true&&
        witness.identityPortClosed===true&&Number.isSafeInteger(witness.stoppedAtMs)&&Number.isSafeInteger(consumed.measuredFromMs)&&
        Number.isSafeInteger(consumed.issuedMs)&&witness.stoppedAtMs<=consumed.measuredFromMs&&consumed.measuredFromMs<=consumed.issuedMs&&
        consumed.issuedMs<=now()&&consumed.issuedMs-consumed.measuredFromMs<10000&&
        (!checkFresh||now()-consumed.measuredFromMs<10000)&&!existsSync(join(dir,'offline-permit.json'))&&
        owner.cancellationFile===join(dirname(root),'native-keycloak-run-'+runId,'stop-requested')&&!existsSync(owner.cancellationFile),
        'RECOVERY_OFFLINE_CALLER_OR_PERMIT');
    return consumed.challenge;
}

export function authorityDisposition({authorityIntent,creationConfirmed,retirementConfirmed,isolatedProcessesClosed}){
    const status=retirementConfirmed&&creationConfirmed&&authorityIntent?'ABSENT_BY_PROVIDER_READBACK':
        authorityIntent||creationConfirmed||retirementConfirmed?'TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED':'OFFLINE_AUTHORITY_NEVER_REQUESTED';
    return {status,authorityIntent,creationConfirmed,retirementConfirmed,isolatedProcessesClosed,
        operatorAction:status==='TEMPORARY_AUTHORITY_UNCONFIRMED_RETAINED'?'KEEP_SYNTHETIC_AGENCY_STOPPED_AND_FENCED':'NONE'};
}
