import {execFile} from 'node:child_process';
import {existsSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {nativeLabEnvironment} from './native-keycloak-env.mjs';
import {demand} from './native-owner-recovery-fence.mjs';
import {checkBootstrapCounts} from './native-bootstrap-retirement.mjs';
import {permitStoppedProvider} from './native-owner-recovery-permit.mjs';

const execute=promisify(execFile);
async function discoveryIssuer(url){
    const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(1500)});
    if(response.status!==200){await response.body?.cancel();return null;}
    let bytes=0;
    const parts=[];
    for await(const chunk of response.body??[]){
        bytes+=chunk.length;demand(bytes<=131072,'RECOVERY_DISCOVERY_LIMIT');parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')).issuer;
}
async function safeChild(args,{env=nativeLabEnvironment(),timeout=60000}={}){
    try{
        const {stdout}=await execute(process.execPath,['--max-old-space-size=128',...args],{
            windowsHide:true,env,timeout,maxBuffer:16384});
        return JSON.parse(stdout);
    }catch(error){
        const code=typeof error.stderr==='string'?error.stderr.trim():'';
        throw Error(/^RECOVERY_[A-Z_]+$/.test(code)?code:'RECOVERY_CHILD_UNCONFIRMED');
    }
}

// The original Keycloak JVM and both SDK sessions must already have been observed.
// The wrapper retains its private PostgreSQL cluster through exactly this handoff.
export async function rehearseOwnerSessionRecovery({fixture,root,runId,operatorPath,phaseTool,
    stopOwnedJava,check,capacity,expectedWrapperPid,wrapperActive,revalidateOperator,staleClient}){
    const copy=await fixture.stageLostOwnerCopy();
    const {database,providerBefore,...expected}=copy;
    const input=join(dirname(database),'recovery-input.json');
    writeFileSync(input,JSON.stringify({...expected,confirmRevokeAll:true})+'\n',{flag:'wx',mode:0o600});
    await revalidateOperator();
    const audit=await safeChild([operatorPath,'recover-owner-mfa',input],{
        env:{...nativeLabEnvironment(),FORUM_DATA_DIR:dirname(database)}});
    demand(audit.actor==='local_operator'&&audit.agencyId===expected.expectedAgencyId&&
        audit.accountId===expected.expectedAccountId&&audit.previousEpoch===expected.expectedEpoch&&
        audit.epoch!==audit.previousEpoch&&Number.isSafeInteger(audit.auditEventId)&&audit.auditEventId>0&&
        Number.isSafeInteger(audit.revokedDevices)&&audit.revokedDevices>0&&Number.isSafeInteger(audit.retiredEnrollments)&&
        audit.retiredEnrollments>=0&&audit.activeDevices===0&&audit.pendingEnrollments===0,'RECOVERY_OPERATOR_FENCE_UNCONFIRMED');
    await fixture.requestOfflineRecovery(audit.auditEventId);
    check('OWNER-RECOVERY-AGENCY-FENCED',true,{revokedDevices:audit.revokedDevices,activeDevices:0,
        retiredEnrollments:audit.retiredEnrollments,pendingEnrollments:0,epochChanged:true,matchedStoredOwner:true,
        persistedUserSessions:providerBefore.userSessions,persistedClientSessions:providerBefore.clientSessions});
    const startupDeadline=Date.now()+500000;
    const readPermit=await permitStoppedProvider({root,runId,auditEventId:audit.auditEventId,
        expectedWrapperPid,stopOwnedJava,wrapperActive,capacity,deadline:startupDeadline});
    const ready=join(root,'owner-recovery','offline-admin-created.json');
    const discovery=fixture.issuer+'/.well-known/openid-configuration';
    let restarted=false;
    while(Date.now()<startupDeadline){
        demand(wrapperActive(),'RECOVERY_WRAPPER_STOPPED');
        if(existsSync(ready)){
            try{
                if(await discoveryIssuer(discovery)===fixture.issuer){restarted=true;break;}
            }catch{}
        }
        await delay(750);
    }
    demand(restarted,'RECOVERY_PROVIDER_RESTART_UNCONFIRMED');
    const phase=mode=>safeChild([phaseTool,mode,root,runId,String(audit.auditEventId)]);
    try{
        const offlinePermit=readPermit();
        const result=await phase('revoke-sessions');
        demand(result.status==='OWNER_SESSIONS_REVOKED'&&result.before?.userSessions===providerBefore.userSessions&&
            result.before.clientSessions===providerBefore.clientSessions&&
            result.counts?.userSessions===0&&result.counts.clientSessions===0&&result.counts.owner===1&&
            result.counts.ownerOtp===1&&result.counts.ownerPasswords===1,'RECOVERY_LIVE_SESSION_REVOCATION_UNCONFIRMED');
        check('OWNER-RECOVERY-SESSIONS-REVOKED',true,{before:result.before,after:result.counts,offlineTemporaryAdminUsed:true,offlinePermit});
        const stale=await staleClient();
        const end=stale.events.at(-1);
        demand(stale.code===1&&!stale.timedOut&&!stale.spawnError&&JSON.stringify(stale.providerTokenStatuses)==='[400]'&&
            end?.refreshEntries===1&&end.loginEntries===0&&stale.events.some(e=>e.event==='driver_entry'&&e.operation==='refresh')&&
            !stale.events.some(e=>['driver_validated','session_admitted','api_read','api_write'].includes(e.event)),'RECOVERY_OLD_REFRESH_UNCONFIRMED');
        check('OWNER-RECOVERY-OLD-REFRESH-DENIED',true,{refreshAttempts:1,providerTokenStatuses:[400],clientAdmitted:false});
    }finally{
        const result=await phase('retire-temporary');
        demand(result.status==='TEMPORARY_AUTHORITY_ABSENT','RECOVERY_AUTHORITY_RETIREMENT_UNCONFIRMED');
        const counts=checkBootstrapCounts(result.counts,'after');
        const factors=await fixture.recoveryFactorMetadata();
        demand(factors.realms===1&&factors.owners===1&&factors.originalOtp===1&&factors.otherOtp===0&&factors.passwords===1,
            'RECOVERY_OWNER_FACTOR_STATE_DIFFERS');
        check('OWNER-RECOVERY-AUTHORITY-RETIRED',true,{...counts,factors,replacementFactorMfa:'NOT_REHEARSED'});
    }
}
