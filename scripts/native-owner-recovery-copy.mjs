import {DatabaseSync,backup} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {demand,withStoppedAgency} from './native-owner-recovery-fence.mjs';

/** Called only after the live fixture has closed the original agency and its bridge. */
export async function copyFreshRecoveryAgency(root,expected){
    const src=join(root,'native-agency.sqlite'), work=join(root,'owner-recovery');
    return withStoppedAgency(src,async db=>{
        const id=JSON.parse(db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get()?.data??'null')?.identity;
        demand(id?.id===expected.agencyId&&id.accountId===expected.accountId&&id.workspaceId===expected.workspaceId&&
            id.issuer===expected.issuer&&id.subject===expected.ownerId&&id.epoch===expected.epoch,'RECOVERY_SOURCE_IDENTITY');
        // No recursive mkdir. Even a partial or empty previous destination is retained.
        mkdirSync(work,{mode:0o700});
        const agency=join(work,'agency');
        mkdirSync(agency,{mode:0o700});
        const destination=join(agency,'forum.sqlite');
        await backup(db,destination);
        const snapshot=new DatabaseSync(destination,{readOnly:true});
        try{
            const check=snapshot.prepare('PRAGMA quick_check').get();
            const copied=JSON.parse(snapshot.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get().data).identity;
            demand(check.quick_check==='ok'&&JSON.stringify(copied)===JSON.stringify(id),'RECOVERY_COPY_UNCONFIRMED');
        }finally{snapshot.close();}
        return destination;
    });
}
