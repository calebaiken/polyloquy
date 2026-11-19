// Stopped local agency readback. The operator's durable audit row authorizes one target.
import {createHash} from 'node:crypto';
import {closeSync, fstatSync, lstatSync, openSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

export const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const demand=(ok,code)=>{if(!ok)throw Error(code);};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
export function readOwnerRecoveryFence(db,auditEventId){
    demand(Number.isSafeInteger(auditEventId)&&auditEventId>0,'RECOVERY_AUDIT_ID');
    const existing="EXISTS (SELECT 1 FROM events WHERE id=NEW.id AND type='security.owner_mfa_recovery')";
    for(const [operation,condition] of [['INSERT',existing],['UPDATE',"OLD.type='security.owner_mfa_recovery' OR NEW.type='security.owner_mfa_recovery' OR "+existing],['DELETE',"OLD.type='security.owner_mfa_recovery'"]]){
        const name='owner_mfa_recovery_'+operation.toLowerCase();
        const definition="CREATE TRIGGER "+name+" BEFORE "+operation+" ON events WHEN "+condition+" BEGIN SELECT RAISE(ABORT,'Owner recovery audit is append-only'); END";
        const trigger=db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=? AND tbl_name='events'").get(name);
        demand(trigger?.sql===definition,'RECOVERY_AUDIT_SEAL');
    }
    const event=db.prepare("SELECT data FROM events WHERE id=? AND type='security.owner_mfa_recovery'").get(auditEventId);
    demand(event,'RECOVERY_AUDIT_MISSING');
    const guard=JSON.parse(event.data);
    const row=db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get();
    demand(row,'RECOVERY_AGENCY_MISSING');
    const identity=JSON.parse(row.data).identity;
    const validUuid=v=>typeof v==='string'&&uuidPattern.test(v);
    demand(identity&&['id','accountId','workspaceId','subject','epoch'].every(k=>validUuid(identity[k])),'RECOVERY_OWNER_BINDING');
    const prefix='http://127.0.0.1:18181/realms/polyloquy-e1-';
    demand(typeof identity.issuer==='string'&&identity.issuer.startsWith(prefix)&&validUuid(identity.issuer.slice(prefix.length)),
        'RECOVERY_DISPOSABLE_ISSUER');
    const bindingSha256=createHash('sha256').update(JSON.stringify([identity.issuer,identity.subject])).digest('hex');
    demand(guard.actor==='local_operator'&&guard.agencyId===identity.id&&guard.accountId===identity.accountId&&guard.workspaceId===identity.workspaceId&&
        guard.bindingSha256===bindingSha256&&guard.epoch===identity.epoch&&validUuid(guard.previousEpoch)&&
        guard.previousEpoch!==guard.epoch&&integer(guard.revokedDevices)&&integer(guard.retiredEnrollments)&&
        guard.activeDevices===0&&guard.pendingEnrollments===0,'RECOVERY_AUDIT_BINDING');
    // Permit only terminal rows with the known revocation states. Future or
    // malformed states require operator inspection before provider changes.
    const devices=db.prepare("SELECT COUNT(*) AS n FROM security_devices WHERE COALESCE(json_extract(data,'$.state'),'') <> 'revoked'").get();
    const enrollments=db.prepare("SELECT COUNT(*) AS n FROM security_enrollments WHERE COALESCE(json_extract(data,'$.state'),'') NOT IN ('consumed','retired')").get();
    demand(devices.n===0&&enrollments.n===0,'RECOVERY_AGENCY_REPOPULATED');
    return {issuer:identity.issuer,ownerId:identity.subject,realm:new URL(identity.issuer).pathname.split('/').at(-1),
        agencyId:identity.id,accountId:identity.accountId,workspaceId:identity.workspaceId,
        previousEpoch:guard.previousEpoch,epoch:identity.epoch,auditEventId,bindingSha256};
}

export async function withStoppedAgency(database,operation){
    const file=lstatSync(database);
    demand(file.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&realpathSync(database)===database,'RECOVERY_DATABASE_PATH');
    const lock=database+'.lock';
    // Use the same exclusive lock name as Store. An existing lock is retained.
    const fd=openSync(lock,'wx',0o600);
    let db;
    try{
        writeFileSync(fd,String(process.pid));
        db=new DatabaseSync(database,{readOnly:true});
        db.exec('PRAGMA query_only=ON');
        return await operation(db);
    }finally{
        try{db?.close();}finally{
            const held=fstatSync(fd,{bigint:true});
            closeSync(fd);
            const now=lstatSync(lock,{bigint:true});
            demand(now.isFile()&&!now.isSymbolicLink()&&held.dev===now.dev&&held.ino===now.ino,'RECOVERY_LOCK_CHANGED');
            unlinkSync(lock);
        }
    }
}

export function withStoppedRecoveryFence(database,auditEventId,operation){
    return withStoppedAgency(database,async db=>{
        const verify=()=>readOwnerRecoveryFence(db,auditEventId);
        const initial=verify();
        const result=await operation(initial,verify);
        demand(JSON.stringify(initial)===JSON.stringify(verify()),'RECOVERY_AGENCY_CHANGED');
        return result;
    });
}
