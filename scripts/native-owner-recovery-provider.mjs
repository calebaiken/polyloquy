import {bootstrapIssuer,verifyBootstrapGrant} from './native-bootstrap-grant.mjs';
import {boundTemporaryId,checkBootstrapCounts,retirementName} from './native-bootstrap-retirement.mjs';
import {demand,uuidPattern} from './native-owner-recovery-fence.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const origin=new URL(bootstrapIssuer).origin;
async function request(path,options={}){
    const url=new URL(path,origin);
    demand(url.origin===origin&&!url.username&&!url.password&&!url.hash,'RECOVERY_PROVIDER_ORIGIN');
    const res=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(15000)});
    let text='';
    let size=0;
    const parts=[];
    try{
        for await(const bytes of res.body??[]){
            size+=bytes.length;
            demand(size<=512*1024,'RECOVERY_PROVIDER_LIMIT');
            parts.push(bytes);
        }
        if(size)text=Buffer.concat(parts).toString('utf8');
    }finally{if(res.body&&!res.body.locked)await res.body.cancel().catch(()=>{});}
    return {status:res.status,json:()=>JSON.parse(text)};
}

export function recoverySessionProvider({scope,secret,pg}){
    demand(typeof secret==='string'&&/^[a-f0-9]{64}$/.test(secret)&&
        uuidPattern.test(scope.recoveryId)&&scope.recoveryId!==scope.runId,'RECOVERY_AUTHORITY_CONFIGURATION');
    let verified;
    async function accepted(path,bearer){
        const result=await request(path,{headers:{authorization:'Bearer '+bearer}});
        demand(result.status===200,'RECOVERY_ADMIN_READ_REFUSED');
        return result.json();
    }
    return {
        async proveRecoveryAuthority(fence){
            verified=undefined;
            demand(fence.issuer===scope.issuer&&fence.ownerId===scope.ownerId,'RECOVERY_SCOPE_OWNER');
            const username=retirementName(scope.recoveryId);
            const tokens=await request('/realms/master/protocol/openid-connect/token',{method:'POST',
                body:new URLSearchParams({grant_type:'password',client_id:'admin-cli',scope:'openid',username,password:secret})});
            demand(tokens.status===200,'RECOVERY_TEMPORARY_GRANT_REFUSED');
            const pair=tokens.json();
            const keys=await request('/realms/master/protocol/openid-connect/certs');
            demand(keys.status===200,'RECOVERY_MASTER_KEYS');
            const grant=await verifyBootstrapGrant({idToken:pair.id_token,accessToken:pair.access_token,jwks:keys.json()});
            const bearer=pair.access_token;
            const found=await accepted('/admin/realms/master/users?username='+encodeURIComponent(username)+'&exact=true',bearer);
            demand(Array.isArray(found)&&found.length===1&&typeof found[0]?.id==='string'&&uuidPattern.test(found[0].id),'RECOVERY_TEMPORARY_LOOKUP');
            const detail=await accepted('/admin/realms/master/users/'+found[0].id,bearer);
            const claims=JSON.parse(Buffer.from(bearer.split('.')[1],'base64url').toString('utf8'));
            const adminId=boundTemporaryId({runId:scope.recoveryId,username,found,detail,claims,grant,ownerId:fence.ownerId});
            const owner=await accepted('/admin/realms/'+fence.realm+'/users/'+fence.ownerId,bearer);
            demand(owner.id===fence.ownerId&&owner.username==='owner'&&owner.enabled===true&&!owner.serviceAccountClientId,
                'RECOVERY_CANONICAL_OWNER_DIFFERS');
            checkBootstrapCounts(await pg.bootstrapCounts({runId:scope.recoveryId,realm:fence.realm,ownerId:fence.ownerId,adminId}),'before');
            verified={bearer,adminId,ownerId:fence.ownerId,realm:fence.realm};
        },
        countSessions(fence){return pg.ownerRecoverySessionCounts(fence.realm,fence.ownerId);},
        async logoutOwner(fence){
            demand(verified?.ownerId===fence.ownerId&&verified.realm===fence.realm,'RECOVERY_LOGOUT_UNBOUND');
            const {bearer}=verified;
            verified=undefined;
            const response=await request('/admin/realms/'+fence.realm+'/users/'+fence.ownerId+'/logout',
                {method:'POST',headers:{authorization:'Bearer '+bearer}});
            demand(response.status===204,'RECOVERY_LOGOUT_UNCONFIRMED');
        },
        async retireTemporary(fence,recordIntent){
            demand(verified?.ownerId===fence.ownerId&&verified.realm===fence.realm,'RECOVERY_RETIRE_UNBOUND');
            const {bearer,adminId}=verified;
            verified=undefined;
            recordIntent(adminId);
            const res=await request('/admin/realms/master/users/'+adminId,
                {method:'DELETE',headers:{authorization:'Bearer '+bearer}});
            demand(res.status===204,'RECOVERY_RETIRE_UNCONFIRMED');
            const args={runId:scope.recoveryId,realm:fence.realm,ownerId:fence.ownerId,adminId};
            for(let i=0;i<12;i++){
                const row=await pg.bootstrapCounts(args);
                if(row.masterUsers===0&&row.adminSessions===0&&row.masterClientSessions===0)return checkBootstrapCounts(row,'after');
                if(i<11)await delay(250);
            }
            throw Error('RECOVERY_TEMPORARY_AUTHORITY_REMAINS');
        }
    };
}
