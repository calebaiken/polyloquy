import { retirementPrincipal, retirementUserPolicy, retirementPermission } from '../keycloak-retirement-profile.mjs';

// Only for the disposable realm generated in verify-keycloak.mjs. Neither
// the owner nor the API receives the retirement account's credentials.
export async function provisionLabRetirement({ admin, realm, issuer, managementId, retiringInternalId, check }) {
    check(/^polyloquy-e1-[a-f0-9-]{36}$/.test(realm) &&
      ['http', 'https'].some(scheme => issuer === scheme + '://127.0.0.1:18181/realms/' + realm),
    'Retirement fixture requires the generated loopback realm');
    const permission = retirementPermission(Array.isArray(retiringInternalId) ? retiringInternalId : [retiringInternalId]);
    await admin(`realms/${realm}`,'PUT',{adminPermissionsEnabled:true});
    const permissions=(await admin(`realms/${realm}/clients?clientId=admin-permissions`))[0];
    check(permissions?.id,'FGAPv2 admin-permissions client unavailable');
    await admin(`realms/${realm}/clients`,'POST',retirementPrincipal(managementId));
    const managementInternalId=(await admin(`realms/${realm}/clients?clientId=${managementId}`))[0].id;
    const managementSecret=(await admin(`realms/${realm}/clients/${managementInternalId}/client-secret`)).value;
    const service=await admin(`realms/${realm}/clients/${managementInternalId}/service-account-user`);
    const managementSubject=service.id;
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
    await admin(`${resourceServer}/permission/scope`,'POST',permission);
    return { managementInternalId, managementSecret, managementSubject, realmManagement };
}
