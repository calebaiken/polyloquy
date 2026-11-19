// Local readback and one-write semantics. No identity provider is started by these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {copyFreshRecoveryAgency} from '../scripts/native-owner-recovery-copy.mjs';
import {readOwnerRecoveryFence,withStoppedRecoveryFence} from '../scripts/native-owner-recovery-fence.mjs';
import {revokeOwnerSessions} from '../scripts/native-owner-sessions.mjs';

const temporary=()=>realpathSync(mkdtempSync(join(tmpdir(),'polyloquy-recovery-')));
function seed({change=()=>{},seal=true}={}){
    const root=temporary(), file=join(root,'native-agency.sqlite'), db=new DatabaseSync(file);
    const id={id:randomUUID(),accountId:randomUUID(),workspaceId:randomUUID(),epoch:randomUUID(),
        issuer:'http://127.0.0.1:18181/realms/polyloquy-e1-'+randomUUID(),subject:randomUUID()};
    const receipt={actor:'local_operator',agencyId:id.id,accountId:id.accountId,workspaceId:id.workspaceId,
        previousEpoch:randomUUID(),epoch:id.epoch,bindingSha256:createHash('sha256').update(JSON.stringify([id.issuer,id.subject])).digest('hex'),
        activeDevices:0,pendingEnrollments:0,revokedDevices:2,retiredEnrollments:1};
    change({id,receipt});
    db.exec('CREATE TABLE events(id INTEGER PRIMARY KEY,type TEXT,data TEXT); CREATE TABLE settings(id TEXT PRIMARY KEY,data TEXT);'+
        ' CREATE TABLE security_devices(data TEXT); CREATE TABLE security_enrollments(data TEXT);');
    db.prepare('INSERT INTO settings VALUES(?,?)').run('agency-security-v1',JSON.stringify({identity:id}));
    db.prepare('INSERT INTO events VALUES(?,?,?)').run(7,'security.owner_mfa_recovery',JSON.stringify(receipt));
    if(seal){
        const existing="EXISTS (SELECT 1 FROM events WHERE id=NEW.id AND type='security.owner_mfa_recovery')";
        const guards=[['INSERT',existing],['UPDATE',"OLD.type='security.owner_mfa_recovery' OR NEW.type='security.owner_mfa_recovery' OR "+existing],
            ['DELETE',"OLD.type='security.owner_mfa_recovery'"]];
        for(const [operation,condition] of guards)
            db.exec("CREATE TRIGGER owner_mfa_recovery_"+operation.toLowerCase()+" BEFORE "+operation+" ON events WHEN "+condition+" BEGIN SELECT RAISE(ABORT,'Owner recovery audit is append-only'); END");
    }
    return {db,root,file,id,receipt};
}

test('a stopped private SQLite backup preserves canonical identity and rejects an existing destination',async()=>{
    const {db,root,file,id,receipt}=seed();
    assert.throws(()=>db.exec('DELETE FROM events'),/append-only/);
    db.close();
    const sourceHash=createHash('sha256').update(readFileSync(file)).digest('hex');
    const scope={agencyId:id.id,accountId:id.accountId,workspaceId:id.workspaceId,issuer:id.issuer,ownerId:id.subject,epoch:id.epoch};
    const destination=await copyFreshRecoveryAgency(root,scope);
    await withStoppedRecoveryFence(destination,7,async(fence,recheck)=>{
        assert.equal(fence.ownerId,id.subject);
        assert.equal(fence.previousEpoch,receipt.previousEpoch);
        assert.deepEqual(fence,recheck());
        await assert.rejects(withStoppedRecoveryFence(destination,7,()=>assert.fail()),{code:'EEXIST'});
        assert.equal(readFileSync(destination+'.lock','utf8'),String(process.pid));
    });
    assert.equal(existsSync(destination+'.lock'),false);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),sourceHash);
    await assert.rejects(copyFreshRecoveryAgency(root,scope),{code:'EEXIST'});
});
test('stopped readback refuses wrong seal, owner hash, epoch, actor, live rows, or missing audit',()=>{
    for(const input of [{seal:false},{change:({receipt})=>receipt.actor='owner'},{change:({receipt})=>receipt.bindingSha256='0'.repeat(64)},
        {change:({id,receipt})=>receipt.previousEpoch=id.epoch},{change:({id})=>id.issuer='https://other.invalid'}]){
        const {db}=seed(input);
        try{assert.throws(()=>readOwnerRecoveryFence(db,7),/RECOVERY_/);}finally{db.close();}
    }
    const {db}=seed();
    try{
        assert.throws(()=>readOwnerRecoveryFence(db,8),/AUDIT_MISSING/);
        for(const table of ['security_devices','security_enrollments']){
            for(const bad of [{},{state:'active'},{state:'pending'}]){
                db.prepare('INSERT INTO '+table+' VALUES(?)').run(JSON.stringify(bad));
                assert.throws(()=>readOwnerRecoveryFence(db,7),/AGENCY_REPOPULATED/);
                db.exec('DELETE FROM '+table);
            }
        }
        db.exec("UPDATE settings SET data=json_set(data,'$.identity.accountId','00000000-0000-0000-0000-000000000000')");
        assert.throws(()=>readOwnerRecoveryFence(db,7),/AUDIT_BINDING/);
    }finally{db.close();}
});

const counts=(userSessions,clientSessions)=>({realms:1,realmUsers:1,owner:1,ownerOtp:1,ownerPasswords:1,userSessions,clientSessions});
function driver(state=counts(2,2)){
    const folder=temporary(),fence={epoch:randomUUID(),bindingSha256:'a'.repeat(64),auditEventId:7};
    const control={value:state,writes:0,auths:0};
    const provider={
        async proveRecoveryAuthority(){control.auths++;},
        async countSessions(){return {...control.value};},
        async logoutOwner(){control.writes++;control.value=counts(0,0);}
    };
    const args={folder,fence,provider,runId:randomUUID(),recoveryId:randomUUID(),verifyFence:()=>({...fence}),settle:async()=>{}};
    return {control,args,run:()=>revokeOwnerSessions(args)};
}
test('one authorized logout requires positive user and client sessions, then current zero and retained factors',async()=>{
    const {control,args,run}=driver();
    assert.equal((await run()).status,'OWNER_SESSIONS_REVOKED');
    assert.equal(control.writes,1);
    assert.equal((await run()).status,'ALREADY_VERIFIED');
    assert.equal(control.writes,1);
    const file=join(args.folder,'provider-session-result.json');
    const data=JSON.parse(readFileSync(file,'utf8'));
    writeFileSync(file,JSON.stringify({...data,status:'UNVERIFIED'}));
    await assert.rejects(run(),/RESULT_NO_LONGER_CURRENT/);
    assert.equal(control.writes,1);
});
test('an interrupted request is never reissued, and only independent zero readback reconciles it',async()=>{
    const {args,control,run}=driver();
    args.provider.logoutOwner=async()=>{control.writes++;throw Error('uncertain');};
    await assert.rejects(run(),/uncertain/);
    await assert.rejects(run(),/PREVIOUS_LOGOUT_UNCONFIRMED/);
    assert.equal(control.writes,1);
    control.value=counts(0,0);
    const reconciled=await run();
    assert.equal(reconciled.status,'ZERO_CONFIRMED_AFTER_INTERRUPTED_OPERATION');
    assert.equal(reconciled.before.userSessions,2);
    assert.equal(control.writes,1);
});
test('nonzero orphan, missing factor, changed fence and rejected authority withhold writes',async()=>{
    for(const value of [counts(1,0),counts(0,1),{...counts(1,1),ownerOtp:0},{...counts(1,1),realmUsers:2}]){
        const {control,run}=driver(value);await assert.rejects(run(),/RECOVERY_/);assert.equal(control.writes,0);
    }
    const invalid=driver();
    invalid.args.verifyFence=()=>({...invalid.args.fence,epoch:randomUUID()});
    await assert.rejects(invalid.run(),/AGENCY_CHANGED/);assert.equal(invalid.control.writes,0);
    const denied=driver();denied.args.provider.proveRecoveryAuthority=async()=>{throw Error('refused');};
    await assert.rejects(denied.run(),/refused/);assert.equal(denied.control.writes,0);
    const empty=driver(counts(0,0));assert.equal((await empty.run()).status,'NO_SESSIONS_OBSERVED');
    assert.equal(empty.control.writes,0);
});
