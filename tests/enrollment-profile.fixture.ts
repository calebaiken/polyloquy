// Hand-written provider representation for component checks; no call to the
// candidate profile factory. This is not actual Keycloak readback evidence.
export function profileReadback(target:{clientId:string;redirectUri:string;platform:'windows'|'ios'},id='534d298c-6395-47db-938b-58509786bd46'){
 return {id,clientId:target.clientId,enabled:true,protocol:'openid-connect',publicClient:true,bearerOnly:false,
  standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,
  authorizationServicesEnabled:false,frontchannelLogout:false,fullScopeAllowed:false,consentRequired:false,
  redirectUris:[target.redirectUri],webOrigins:[],defaultClientScopes:['acr','polyloquy:owner','basic'],optionalClientScopes:[],
  attributes:{'pkce.code.challenge.method':'S256','minimum.acr.value':'2','default.acr.values':'2',
   'access.token.lifespan':'300','client.session.idle.timeout':'86400','client.session.max.lifespan':'2592000',
   'standard.token.exchange.enabled':'false','oauth2.device.authorization.grant.enabled':'false',
   'oidc.ciba.grant.enabled':'false','oauth2.jwt.authorization.grant.enabled':'false',
   'backchannel.logout.session.required':'true','backchannel.logout.revoke.offline.tokens':'true',
   'post.logout.redirect.uris':target.platform==='windows'?'http://127.0.0.1:49199/logout-callback':'app.polyloquy:/logout-callback'},
 };
}
