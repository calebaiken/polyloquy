import {createHash} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,openSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {demand} from './native-owner-recovery-fence.mjs';

function checked(value){
    const keys=['realms','realmUsers','owner','ownerOtp','ownerPasswords','userSessions','clientSessions'];
    demand(value&&Object.keys(value).length===keys.length&&keys.every(k=>Number.isSafeInteger(value[k])&&value[k]>=0),
        'RECOVERY_SESSION_COUNTS_INVALID');
    demand(['realms','realmUsers','owner','ownerOtp','ownerPasswords'].every(k=>value[k]===1),'RECOVERY_OWNER_OR_FACTORS_DIFFER');
    return value;
}
function gone(row){return row.userSessions===0&&row.clientSessions===0;}
function saveNew(file,data){
    const fd=openSync(file,'wx',0o600);
    try{writeFileSync(fd,JSON.stringify(data)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
}
function read(file){
    const stat=lstatSync(file);
    demand(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=4096&&realpathSync(file)===file,'RECOVERY_JOURNAL_LIMIT');
    return JSON.parse(readFileSync(file,'utf8'));
}

/** Caller holds the stopped agency lock and has established fresh fixture provenance. */
export async function revokeOwnerSessions({folder,fence,runId,recoveryId,verifyFence,provider,settle=()=>delay(250)}){
    const key=createHash('sha256').update(JSON.stringify([runId,recoveryId,fence.bindingSha256,fence.epoch,fence.auditEventId])).digest('hex');
    const intent=join(folder,'provider-session-intent.json'), done=join(folder,'provider-session-result.json');
    function stillFenced(){demand(JSON.stringify(verifyFence())===JSON.stringify(fence),'RECOVERY_AGENCY_CHANGED');}
    stillFenced();
    await provider.proveRecoveryAuthority(fence);
    const current=checked(await provider.countSessions(fence));
    const previousIntent=()=>{
        const prior=read(intent);
        const before=checked(prior.before);
        demand(prior.key===key&&before.userSessions>0&&before.clientSessions>0,'RECOVERY_INTENT_DIFFERS');
        return before;
    };
    if(existsSync(done)){
        const prior=read(done);
        const before=previousIntent();
        demand(prior.key===key&&['OWNER_SESSIONS_REVOKED','ZERO_CONFIRMED_AFTER_INTERRUPTED_OPERATION'].includes(prior.status)&&
            JSON.stringify(before)===JSON.stringify(prior.before)&&gone(checked(prior.counts))&&gone(current),'RECOVERY_RESULT_NO_LONGER_CURRENT');
        stillFenced();
        return {status:'ALREADY_VERIFIED',counts:current};
    }
    if(existsSync(intent)){
        const before=previousIntent();
        demand(gone(current),'RECOVERY_PREVIOUS_LOGOUT_UNCONFIRMED');
        stillFenced();
        saveNew(done,{key,status:'ZERO_CONFIRMED_AFTER_INTERRUPTED_OPERATION',before,counts:current});
        return {status:'ZERO_CONFIRMED_AFTER_INTERRUPTED_OPERATION',before,counts:current};
    }
    if(gone(current))return {status:'NO_SESSIONS_OBSERVED',counts:current};
    demand(current.userSessions>0&&current.clientSessions>0,'RECOVERY_SESSION_POSITIVE_CONTROL');
    stillFenced();
    saveNew(intent,{key,before:current});
    await provider.logoutOwner(fence);
    let after;
    for(let i=0;i<12;i++){
        after=checked(await provider.countSessions(fence));
        if(gone(after))break;
        if(i<11)await settle();
    }
    demand(gone(after),'RECOVERY_PROVIDER_SESSIONS_REMAIN');
    stillFenced();
    saveNew(done,{key,status:'OWNER_SESSIONS_REVOKED',before:current,counts:after});
    return {status:'OWNER_SESSIONS_REVOKED',before:current,counts:after};
}
