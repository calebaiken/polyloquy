// Isolated retirement-policy fixture builders. No credentials, network or activation.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function retirementPrincipal(clientId) {
  if(!/^polyloquy-retirement-[a-zA-Z0-9_-]{16,80}$/.test(clientId))throw Error('Invalid dedicated retirement principal');
  return {clientId,enabled:true,protocol:'openid-connect',publicClient:false,clientAuthenticatorType:'client-secret',
    standardFlowEnabled:false,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:true,fullScopeAllowed:false,
    redirectUris:[],webOrigins:[],defaultClientScopes:['basic','roles','kc-admin-api'],optionalClientScopes:[],
    attributes:{'access.token.lifespan':'60','client_credentials.use_refresh_token':'false','standard.token.exchange.enabled':'false',
      'oauth2.device.authorization.grant.enabled':'false','oidc.ciba.grant.enabled':'false','oauth2.jwt.authorization.grant.enabled':'false'}};
}
export function retirementUserPolicy(serviceAccountId) {
  if(!uuid.test(serviceAccountId))throw Error('Invalid service-account identity');
  return {name:'polyloquy-retirement-principal',logic:'POSITIVE',users:[serviceAccountId]};
}
export function retirementPermission(resourceIds) {
  if(!Array.isArray(resourceIds)||resourceIds.length<1||resourceIds.length>16||resourceIds.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(resourceIds).size!==resourceIds.length)
    throw Error('An explicit bounded set of installation resource UUIDs is required');
  // Keycloak manage is broader than disable/delete; this is resource-specific, not operation-specific.
  return {name:'polyloquy-retirement-installations',resourceType:'Clients',scopes:['view','manage'],resources:[...resourceIds],policies:['polyloquy-retirement-principal']};
}
