// Local operator phases for a newly marked disposable copy. No production route imports this tool.
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,openSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {nativeLabEnvironment} from './native-keycloak-env.mjs';
import {postgresLab} from './postgres-lab.mjs';
import {withStoppedRecoveryFence,demand,uuidPattern} from './native-owner-recovery-fence.mjs';
import {recoverySessionProvider} from './native-owner-recovery-provider.mjs';
import {revokeOwnerSessions} from './native-owner-sessions.mjs';
import {checkBootstrapCounts} from './native-bootstrap-retirement.mjs';
import {verifyOfflineCaller} from './native-owner-recovery-permit.mjs';

const exec=promisify(execFile);
const scripts=dirname(fileURLToPath(import.meta.url));
function jsonFile(path,limit=8192){
    const stat=lstatSync(path);
    demand(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=limit,'RECOVERY_FILE_SCOPE');
    return JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
}
function save(path,row){
    const fd=openSync(path,'wx',0o600);
    try{writeFileSync(fd,JSON.stringify(row)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
}
async function powershell(name,args,expected,additional={},timeout=15000){
    const result=await exec('pwsh',['-NoProfile','-NonInteractive','-File',join(scripts,name),...args],
        {windowsHide:true,env:{...nativeLabEnvironment(),...additional},timeout,maxBuffer:8192});
    demand(result.stdout.trim()===expected&&!result.stderr,'RECOVERY_HELPER_UNCONFIRMED');
}
export function offlineRowsMatch(row,created){
    const n=created?1:0;
    return row?.masterRealms===1&&row.masterUsers===n&&row.recoveryTemporary===n&&
        row.masterUserSessions===0&&row.masterClientSessions===0&&row.otherConnections===0;
}
async function main(){
    const [mode,selectedRoot,runId,eventText,...extra]=process.argv.slice(2);
    demand(process.platform==='win32'&&['bootstrap-offline','revoke-sessions','retire-temporary'].includes(mode)&&extra.length===0&&
        uuidPattern.test(runId??'')&&/^[1-9][0-9]{0,14}$/.test(eventText??''),'RECOVERY_USAGE');
    const root=realpathSync(selectedRoot);
    demand(root===resolve(selectedRoot)&&/^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(basename(root))&&
        basename(dirname(root))==='local'&&basename(dirname(dirname(root)))==='docs','RECOVERY_DISPOSABLE_ROOT');
    const purpose=jsonFile(join(root,'native-owner-recovery-intent.json'));
    const scope=jsonFile(join(root,'native-owner-recovery-target.json'));
    demand(purpose.kind==='Fresh disposable owner factor recovery'&&purpose.runId===runId&&scope.runId===runId&&
        typeof scope.recoveryId==='string'&&uuidPattern.test(scope.recoveryId)&&scope.recoveryId!==runId&&scope.recoveryId===purpose.recoveryId,
        'RECOVERY_SCOPE_BINDING');
    const folder=join(root,'owner-recovery');
    const db=join(folder,'agency','forum.sqlite');
    const conditions=['-RuntimeRoot',root,'-RunId',runId];
    const offlineCaller=fresh=>verifyOfflineCaller({root,runId,recoveryId:scope.recoveryId,auditEventId:Number(eventText),callerPid:process.ppid,checkFresh:fresh});
    const challenge=mode==='bootstrap-offline'?offlineCaller(true):null;
    const verifyProcess=()=>powershell('native-owner-recovery-runtime.ps1',[...conditions,'-Mode',mode==='bootstrap-offline'?'Offline':'Online',
        ...(mode==='bootstrap-offline'?['-ForBootstrap']:[])],
        'OWNED_RECOVERY_RUNTIME');
    await verifyProcess();
    demand(realpathSync(folder)===folder&&realpathSync(dirname(db))===dirname(db),'RECOVERY_STAGED_PATH');
    const pg=postgresLab(join(root,'bootstrap.json'));
    const secretFile=join(folder,'temporary-operator.json'), ready=join(folder,'offline-admin-created.json');
    const result=await withStoppedRecoveryFence(db,Number(eventText),async(fence,verifyFence)=>{
        demand(['agencyId','accountId','workspaceId','ownerId','issuer'].every(k=>scope[k]===fence[k])&&
            scope.epoch===fence.previousEpoch,'RECOVERY_SCOPE_OWNER');
        const expected={runId,recoveryId:scope.recoveryId,auditEventId:fence.auditEventId,bindingSha256:fence.bindingSha256,epoch:fence.epoch};
        const same=row=>Object.entries(expected).every(([k,v])=>row?.[k]===v);
        const stillFenced=()=>demand(JSON.stringify(fence)===JSON.stringify(verifyFence()),'RECOVERY_AGENCY_CHANGED');
        const confirmed=()=>{const row=jsonFile(ready);return same(row)&&row.result==='CONFIRMED_FROM_PROVIDER';};
        if(mode==='bootstrap-offline'){
            const controls=await pg.recoveryOfflineControls(scope.recoveryId);
            if(existsSync(secretFile)){
                demand(same(jsonFile(secretFile))&&offlineRowsMatch(controls,true),'RECOVERY_PREVIOUS_BOOTSTRAP_UNCONFIRMED');
                if(!existsSync(ready))save(ready,{...expected,result:'CONFIRMED_FROM_PROVIDER'});
                demand(confirmed(),'RECOVERY_PREVIOUS_BOOTSTRAP_MISMATCH');
                return {status:'OFFLINE_AUTHORITY_CONFIRMED'};
            }
            demand(!existsSync(ready)&&offlineRowsMatch(controls,false),'RECOVERY_MASTER_NOT_EMPTY_OR_NOT_IDLE');
            const before=await pg.ownerRecoverySessionCounts(fence.realm,fence.ownerId);
            demand(before.realms===1&&before.realmUsers===1&&before.owner===1&&before.ownerOtp===1&&before.ownerPasswords===1,
                'RECOVERY_OWNER_FACTORS_DIFFER');
            const secret=randomBytes(32).toString('hex');
            await verifyProcess();
            stillFenced();
            demand(offlineCaller(false)===challenge,'RECOVERY_OFFLINE_HANDOFF_CHANGED');
            save(secretFile,{...expected,password:secret});
            await powershell('native-owner-recovery-command.ps1',[...conditions,'-RecoveryId',scope.recoveryId,'-AuditEventId',eventText],
                'RECOVERY_COMMAND_FINISHED',{POLYLOQUY_FIXTURE_RECOVERY_SECRET:secret},275000);
            demand(offlineRowsMatch(await pg.recoveryOfflineControls(scope.recoveryId),true),'RECOVERY_TEMPORARY_AUTHORITY_UNCONFIRMED');
            save(ready,{...expected,result:'CONFIRMED_FROM_PROVIDER'});
            return {status:'OFFLINE_AUTHORITY_CONFIRMED'};
        }
        const credential=jsonFile(secretFile);
        demand(same(credential)&&confirmed(),'RECOVERY_AUTHORITY_RECEIPT');
        const provider=recoverySessionProvider({scope,secret:credential.password,pg});
        if(mode==='retire-temporary'){
            const file=join(folder,'temporary-retirement-intent.json');
            if(existsSync(file)){
                const intent=jsonFile(file);
                demand(same(intent)&&uuidPattern.test(intent.adminId),'RECOVERY_RETIRE_INTENT');
                const counts=checkBootstrapCounts(await pg.bootstrapCounts({runId:scope.recoveryId,realm:fence.realm,ownerId:fence.ownerId,adminId:intent.adminId}),'after');
                return {status:'TEMPORARY_AUTHORITY_ABSENT',counts};
            }
            await provider.proveRecoveryAuthority(fence);
            stillFenced();
            const counts=await provider.retireTemporary(fence,adminId=>save(file,{...expected,adminId}));
            return {status:'TEMPORARY_AUTHORITY_ABSENT',counts};
        }
        return revokeOwnerSessions({folder,fence,runId,recoveryId:scope.recoveryId,verifyFence,provider});
    });
    process.stdout.write(JSON.stringify(result)+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    main().catch(error=>{
        process.stderr.write((/^RECOVERY_[A-Z_]+$/.test(error?.message)?error.message:'RECOVERY_OPERATION_UNCONFIRMED')+'\n');
        process.exitCode=1;
    });
}
