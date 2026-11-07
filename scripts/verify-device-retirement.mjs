// Opt-in extension of the disposable PostgreSQL/Keycloak lab, never a production operator.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { jwtVerify, createRemoteJWKSet } from 'jose';
import { retirementPrincipal, retirementUserPolicy, retirementPermission } from './keycloak-retirement-profile.mjs';
import { installationClient, apiClientId } from './keycloak-profile.mjs';
import { KeycloakDeviceAdmin } from '../server/keycloak-device-admin.ts';
import { CleanupFault, cleanupJob } from '../server/device-cleanup.ts';
import { agencyIdentity, enrollOperatorDevice } from '../server/security.ts';
import { createApp } from '../server/app.ts';

export async function verifyDeviceRetirement(context) {
  const { issuer, realm, ownerId, clientId, clientInternalId, apiSecret, session, receiptRoot, redirect, admin, request, authorization, exchange, token, caseOf, check, postgres, setApp }=context;
  check(/^polyloquy-e1-[a-f0-9-]{36}$/.test(realm)&&new URL(issuer).hostname==='127.0.0.1'&&postgres, 'Retirement is restricted to the created disposable PostgreSQL fixture');
  let app=context.app, managementInternalId, managementSecret, managementSubject, retiringInternalId, retiringGrant, actorTokens, retiringTokens;
  const managementId=`polyloquy-retirement-${randomUUID()}`,retiringId=`polyloquy-device-${randomUUID()}`;
  const dbPath=join(receiptRoot,'agency.sqlite');
  const options={dbPath,workspaceRoot:join(receiptRoot,'tools'),oidc:{issuer,audience:apiClientId,introspectionClientId:apiClientId,introspectionSecret:apiSecret,testLoopback:true}};
  const basic=(id,secret)=>`Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;
  const post=body=>({method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  async function managementToken(){
    const reply=await request(`${issuer}/protocol/openid-connect/token`,{...post({grant_type:'client_credentials'}),headers:{'content-type':'application/x-www-form-urlencoded',authorization:basic(managementId,managementSecret)}});
    check(reply.status===200,'Management client-credentials authentication failed');return reply.json().access_token;
  }
  async function stage(label,operation){
    try{return await operation();}catch(error){check(false,`Retirement stage ${label} failed${error instanceof CleanupFault?': '+error.reason:''}`);}
  }
  async function until(predicate,message,limit=20000){
    const start=Date.now();while(Date.now()-start<limit){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,100));}check(false,message);
  }
  async function restart(adapter,alreadyClosed=false){
    if(!alreadyClosed)await app.app.close();app=await createApp({...options,idpCleanup:adapter});setApp(app);
    return app.app.listen({host:'127.0.0.1',port:0});
  }
  await caseOf('actual FGAP principal has exact-client write permission, metadata query and no owner or global write authority',async()=>{
    await admin(`realms/${realm}`,'PUT',{adminPermissionsEnabled:true});
    const permissions=(await admin(`realms/${realm}/clients?clientId=admin-permissions`))[0];
    check(permissions?.id,'FGAPv2 admin-permissions client unavailable');
    await admin(`realms/${realm}/clients`,'POST',installationClient(retiringId,redirect));
    retiringInternalId=(await admin(`realms/${realm}/clients?clientId=${retiringId}`))[0].id;
    await admin(`realms/${realm}/clients`,'POST',retirementPrincipal(managementId));
    managementInternalId=(await admin(`realms/${realm}/clients?clientId=${managementId}`))[0].id;
    managementSecret=(await admin(`realms/${realm}/clients/${managementInternalId}/client-secret`)).value;
    const service=await admin(`realms/${realm}/clients/${managementInternalId}/service-account-user`);managementSubject=service.id;
    const defaults=await admin(`realms/${realm}/users/${managementSubject}/role-mappings/realm`);
    if(defaults.length)await admin(`realms/${realm}/users/${managementSubject}/role-mappings/realm`,'DELETE',defaults);
    const roles=await admin(`realms/${realm}/users/${managementSubject}/role-mappings/realm/composite`);
    check(roles.length===0,'Management account retained realm roles');
    const realmManagement=(await admin(`realms/${realm}/clients?clientId=realm-management`))[0];
    const queryRole=await admin(`realms/${realm}/clients/${realmManagement.id}/roles/query-clients`);
    await admin(`realms/${realm}/users/${managementSubject}/role-mappings/clients/${realmManagement.id}`,'POST',[{id:queryRole.id,name:queryRole.name}]);
    await admin(`realms/${realm}/clients/${managementInternalId}/scope-mappings/clients/${realmManagement.id}`,'POST',[{id:queryRole.id,name:queryRole.name}]);
    const mapped=await admin(`realms/${realm}/users/${managementSubject}/role-mappings/clients/${realmManagement.id}`);
    check(mapped.length===1&&mapped[0].name==='query-clients','Management service has broader realm-management roles');
    const resourceServer=`realms/${realm}/clients/${permissions.id}/authz/resource-server`;
    await admin(`${resourceServer}/policy/user`,'POST',retirementUserPolicy(managementSubject));
    await admin(`${resourceServer}/permission/scope`,'POST',retirementPermission([retiringInternalId]));
    const bearer=await managementToken();
    const verified=await stage('management JWT claims',()=>jwtVerify(bearer,createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`)),{issuer,audience:`${new URL(issuer).origin}/admin/realms/${realm}`,algorithms:['RS256']}));
    check(verified.payload.azp===managementId&&verified.payload.sub===managementSubject&&verified.payload.sub!==ownerId&&String(verified.payload.scope??'').split(' ').includes('kc-admin-api')&&!String(verified.payload.scope??'').split(' ').includes('polyloquy:owner'),'Management token carries unexpected identity/owner authority');
    const adapter=new KeycloakDeviceAdmin({issuer,clientId:managementId,secret:managementSecret,testLoopback:true});
    check((await stage('per-resource read',()=>adapter.read({issuer,clientId:retiringId,idpClientId:retiringInternalId},new AbortController().signal)))?.enabled===true,'Per-resource management permission was not effective');
    const adminRole=await admin(`realms/${realm}/clients/${realmManagement.id}/roles/realm-admin`);
    const denied=[
      [`clients/${clientInternalId}`,'GET'],[`clients/${clientInternalId}`,'PUT',{enabled:false}],[`clients/${clientInternalId}`,'DELETE'],
      ['','PUT',{registrationAllowed:true}],[`users/${ownerId}`,'GET'],['clients','POST',installationClient(`polyloquy-device-${randomUUID()}`,redirect)],
      [`users/${managementSubject}/role-mappings/clients/${realmManagement.id}`,'POST',[{id:adminRole.id,name:adminRole.name}]],
    ];
    for(const [index,[path,method,body]] of denied.entries()){
      const response=await request(`${new URL(issuer).origin}/admin/realms/${realm}${path?'/'+path:''}`,{method,headers:{authorization:`Bearer ${bearer}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      check(response.status===403,`Management scope denial ${index+1} did not hold`);
    }
    check((await app.app.inject({url:'/api/state',headers:{...session,authorization:`Bearer ${bearer}`}})).statusCode===401,'Management service principal gained human owner API authority');
    return {realmRoleMappings:0,realmManagementRoles:['query-clients'],targetRead:200,foreignClientGetPutDelete:403,realmChange:403,ownerRead:403,globalClientCreate:403,selfRoleEscalation:403,ownerApi:401,
      scope:'FGAP view/manage for one UUID plus read-only realm client-query capability required for absent UUID404. Manage permits broader target configuration and query is broader metadata read than the adapter exposes. Real credential activation and deletion remain separate operational gates.'};
  });
  let lostDeleteCalls=0, streamClosedMs;
  await caseOf('durable local revocation survives actual management denial and lost deletion response across runtime reopen',async()=>{
    const actorAuth=await authorization();const actor=await exchange(actorAuth);check(actor.status===200,'Peer owner setup login failed');actorTokens=actor.json();
    const retiredAuth=await authorization({client_id:retiringId});const retired=await exchange(retiredAuth,{client_id:retiringId});check(retired.status===200,'Retiring installation setup login failed');retiringTokens=retired.json();
    const keys=createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
    const claims=await jwtVerify(retiringTokens.access_token,keys,{issuer,audience:apiClientId,algorithms:['RS256']});
    check(claims.payload.azp===retiringId&&claims.payload.sub===ownerId&&claims.payload.acr==='2','Retiring fixture is not the MFA owner installation');
    retiringGrant=enrollOperatorDevice(app.store,{clientId:retiringId,label:'Disposable retirement fixture',idpClientId:retiringInternalId});
    const real=new KeycloakDeviceAdmin({issuer,clientId:managementId,secret:managementSecret,testLoopback:true,allowPermanentRetirement:true});
    const lost={issuer,read:real.read.bind(real),disable:real.disable.bind(real),async retire(target,signal){await real.retire(target,signal);lostDeleteCalls++;throw Error('Synthetic lost retirement response after actual provider acceptance');}};
    // This disables only the synthetic management client, not a real owner or another installation.
    await admin(`realms/${realm}/clients/${managementInternalId}`,'PUT',{enabled:false});
    const address=await restart(lost),actorHeaders={...session,authorization:`Bearer ${actorTokens.access_token}`},retiringHeaders={...session,authorization:`Bearer ${retiringTokens.access_token}`};
    check((await app.app.inject({url:'/api/state',headers:retiringHeaders})).statusCode===200,'Active retiring installation not admitted');
    const room=app.store.list('rooms')[0],abort=new AbortController();
    const stream=await fetch(`${address}/api/events?roomId=${room.id}&after=${app.store.cursor()}`,{headers:retiringHeaders,signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)])});
    check(stream.status===200,'Retiring installation stream failed');const reader=stream.body.getReader();check(!(await reader.read()).done,'Retiring stream never connected');
    try{
      const started=performance.now();
      const ended=(async()=>{try{for(;;){if((await reader.read()).done)return;}}catch{}})();
      const revoked=await app.app.inject({method:'POST',url:`/api/devices/${retiringGrant.id}/revoke`,headers:actorHeaders,payload:{}});
      check(revoked.statusCode===200&&revoked.json().idpCleanup==='pending','Actual owner revocation did not queue cleanup');
      let streamTimer;
      try{await Promise.race([ended,new Promise((_,reject)=>{streamTimer=setTimeout(()=>reject(Error('Local revocation stream limit')),2000);streamTimer.unref();})]);}
      finally{clearTimeout(streamTimer);}
      streamClosedMs=Math.ceil(performance.now()-started);check(streamClosedMs<=2000,'Local revocation stream exceeded declared component limit');
      check((await app.app.inject({url:'/api/state',headers:retiringHeaders})).statusCode===401,'Revoked local installation still has API access');
      check((await admin(`realms/${realm}/clients/${retiringInternalId}`)).enabled===true,'Management denial fixture did not preserve upstream client');
      await until(()=>cleanupJob(app.store,retiringGrant.id)?.lastError==='permission_denied','Actual management401 was not retained as retryable cleanup');
      check(cleanupJob(app.store,retiringGrant.id).state==='pending','Management denial falsely completed or discarded cleanup');
    }finally{abort.abort();reader.releaseLock();}
    const before=await postgres.clientSessionCounts([retiringInternalId,clientInternalId]);
    check(before.every(row=>row.sessions>=1),'Live client sessions not observed in PostgreSQL before retirement');
    await app.app.close();await admin(`realms/${realm}/clients/${managementInternalId}`,'PUT',{enabled:true});
    await restart(lost,true);
    await until(()=>{const job=cleanupJob(app.store,retiringGrant.id);return job?.phase==='retire'&&job.attempts>=1&&lostDeleteCalls===1;},'Lost provider deletion response was not retained durably');
    check(cleanupJob(app.store,retiringGrant.id).state==='pending','Uncertain deletion was falsely completed');
    await restart(real);
    await until(()=>cleanupJob(app.store,retiringGrant.id)?.state==='complete','Reopened runtime did not reconcile exact retired resource absence');
    check(lostDeleteCalls===1,'Successful retirement was repeated after the lost response');
    const deniedRefresh=await token({client_id:retiringId,grant_type:'refresh_token',refresh_token:retiringTokens.refresh_token});
    check(deniedRefresh.status>=400&&deniedRefresh.status<500,'Retired installation refresh token remains usable');
    check((await app.app.inject({url:'/api/state',headers:retiringHeaders})).statusCode===401,'Retirement restored local access');
    check((await app.app.inject({url:'/api/state',headers:actorHeaders})).statusCode===200,'Retiring one client affected the other owner installation');
    const binding=agencyIdentity(app.store);check(binding.id===session['x-polyloquy-agency']&&binding.epoch===session['x-polyloquy-epoch'],'Runtime reopen changed the agency binding');
    return {localApiAfterRevocation:401,streamClosedMs,streamLimitMs:2000,managementDenial:'real401 retained pending',databaseBefore:before,
      successfulRetirementCalls:lostDeleteCalls,lostResponse:'provider DELETE accepted then reference discards acknowledgment',runtimeReopens:3,cleanup:'complete after fresh absence readback',retiredRefresh:deniedRefresh.status,otherOwnerApi:200,
      operationalGate:'Only this newly created disposable client is deleted; real installation retirement/management credentials remain unactivated.'};
  });
  await caseOf('actual PostgreSQL client sessions are removed only for the retired installation and peer refresh survives',async()=>{
    let counts;
    await until(async()=>{counts=await postgres.clientSessionCounts([retiringInternalId,clientInternalId]);return counts.find(row=>row.clientId===retiringInternalId)?.sessions===0;},'Retired client sessions remain in PostgreSQL',10000);
    check(counts.find(row=>row.clientId===clientInternalId)?.sessions>=1,'Other installation sessions were removed');
    const peer=await token({client_id:clientId,grant_type:'refresh_token',refresh_token:actorTokens.refresh_token});check(peer.status===200,'Other installation refresh was revoked');
    const peerTokens=peer.json();check((await app.app.inject({url:'/api/state',headers:{...session,authorization:`Bearer ${peerTokens.access_token}`}})).statusCode===200,'Other refreshed installation lost API access');
    return {databaseAfter:counts,otherInstallationRefresh:200,otherInstallationApi:200,sessionIsolation:'Actual pinned provider and PostgreSQL point observation, not all shared-session/provider configurations'};
  });
  return app;
}
