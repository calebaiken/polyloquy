// Fixed profile for approved per-installation enrollment. The coordinator must
// obtain readback from its configured realm; caller-supplied JSON is no proof.
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {DomainError} from './storage.js';

export interface InstallationTarget {clientId:string;platform:'windows'|'ios';redirectUri:string}
const commonAttributes={
 'pkce.code.challenge.method':'S256','minimum.acr.value':'2','default.acr.values':'2',
 'access.token.lifespan':'300','client.session.idle.timeout':'86400','client.session.max.lifespan':'2592000',
 'standard.token.exchange.enabled':'false','oauth2.device.authorization.grant.enabled':'false',
 'oidc.ciba.grant.enabled':'false','oauth2.jwt.authorization.grant.enabled':'false',
 'backchannel.logout.session.required':'true','backchannel.logout.revoke.offline.tokens':'true',
};
function checkedTarget(target:InstallationTarget){
 if(!/^polyloquy-device-[A-Za-z0-9_-]{16,80}$/.test(target.clientId))throw new DomainError(400,'Invalid installation identity');
 if(target.platform==='ios'){
  if(target.redirectUri!=='app.polyloquy:/callback')throw new DomainError(400,'Invalid installation callback');
 }else if(target.platform==='windows'){
  let u:URL;try{u=new URL(target.redirectUri);}catch{throw new DomainError(400,'Invalid installation callback');}
  if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||Number(u.port)<1024||u.pathname!=='/callback'||u.search||u.hash||u.username||u.password||u.href!==target.redirectUri||/[?#]/.test(target.redirectUri))throw new DomainError(400,'Invalid installation callback');
 }else throw new DomainError(400,'Unsupported installation platform');
 return target;
}
export function enrollmentClientProfile(raw:InstallationTarget){
 const target=checkedTarget(raw);
 const logout=target.platform==='windows'?new URL('/logout-callback',new URL(target.redirectUri).origin).href:'app.polyloquy:/logout-callback';
 return {clientId:target.clientId,enabled:true,protocol:'openid-connect',publicClient:true,bearerOnly:false,
  standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,
  authorizationServicesEnabled:false,frontchannelLogout:false,fullScopeAllowed:false,consentRequired:false,
  redirectUris:[target.redirectUri],webOrigins:[],defaultClientScopes:['basic','acr','polyloquy:owner'],optionalClientScopes:[],
  authenticationFlowBindingOverrides:{},protocolMappers:[],
  attributes:{...commonAttributes,'post.logout.redirect.uris':logout},
 };
}
export function validateEnrollmentClientReadback(target:InstallationTarget,raw:unknown):{id:string;fingerprint:string}{
 const desired=enrollmentClientProfile(target);
 try{
  const value=z.object({id:z.uuid(),clientId:z.string(),enabled:z.boolean(),protocol:z.string(),publicClient:z.boolean(),bearerOnly:z.boolean(),standardFlowEnabled:z.boolean(),implicitFlowEnabled:z.boolean(),directAccessGrantsEnabled:z.boolean(),serviceAccountsEnabled:z.boolean(),authorizationServicesEnabled:z.boolean().optional(),frontchannelLogout:z.boolean(),fullScopeAllowed:z.boolean(),consentRequired:z.boolean(),redirectUris:z.array(z.string()).max(2),webOrigins:z.array(z.string()).max(2),defaultClientScopes:z.array(z.string()).max(8),optionalClientScopes:z.array(z.string()).max(8),attributes:z.record(z.string(),z.unknown()),secret:z.unknown().optional(),registrationAccessToken:z.unknown().optional()}).passthrough().parse(raw);
  const scalarKeys=['clientId','enabled','protocol','publicClient','bearerOnly','standardFlowEnabled','implicitFlowEnabled','directAccessGrantsEnabled','serviceAccountsEnabled','frontchannelLogout','fullScopeAllowed','consentRequired'] as const;
  if(scalarKeys.some(key=>value[key]!==desired[key])||value.authorizationServicesEnabled===true||value.secret!=null&&value.secret!==''||value.registrationAccessToken!=null||value.authorizationSettings!=null)throw Error('unsafe_profile');
  if(value.protocolMappers!==undefined&&(!Array.isArray(value.protocolMappers)||value.protocolMappers.length!==0))throw Error('unsafe_protocol_mappers');
  if(value.authenticationFlowBindingOverrides!==undefined&&(value.authenticationFlowBindingOverrides===null||typeof value.authenticationFlowBindingOverrides!=='object'||Array.isArray(value.authenticationFlowBindingOverrides)||Object.keys(value.authenticationFlowBindingOverrides).length!==0))throw Error('unsafe_flow_overrides');
  for(const key of ['redirectUris','webOrigins','defaultClientScopes','optionalClientScopes'] as const){
   if(new Set(value[key]).size!==value[key].length||JSON.stringify([...value[key]].sort())!==JSON.stringify([...desired[key]].sort()))throw Error('unsafe_scope_or_redirect');
  }
  if(Object.entries(desired.attributes).some(([key,expected])=>value.attributes[key]!==expected))throw Error('unsafe_attributes');
  return {id:value.id,fingerprint:createHash('sha256').update(JSON.stringify({id:value.id,...desired}),'utf8').digest('hex')};
 }catch{throw new DomainError(409,'Installation profile did not match the required security policy');}
}
