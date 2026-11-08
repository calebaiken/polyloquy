import test from 'node:test';
import assert from 'node:assert/strict';
import {enrollmentClientProfile,validateEnrollmentClientReadback} from '../server/enrollment-profile.js';
import {profileReadback} from './enrollment-profile.fixture.js';
const target={clientId:'polyloquy-device-78c3c0c9-5b39-455f-9db1-eacfa35993ef',platform:'windows' as const,redirectUri:'http://127.0.0.1:49199/callback'};

test('manual constrained provider representation passes and scope order is immaterial',()=>{
 const first=validateEnrollmentClientReadback(target,profileReadback(target));
 const reordered=profileReadback(target);reordered.defaultClientScopes.reverse();
 assert.deepEqual(validateEnrollmentClientReadback(target,reordered),first);
 assert.match(first.fingerprint,/^[a-f0-9]{64}$/);
});
test('each grant, identity and public-client security flag is enforced',()=>{
 const changes:Record<string,unknown>={clientId:'foreign',enabled:false,protocol:'saml',publicClient:false,bearerOnly:true,standardFlowEnabled:false,implicitFlowEnabled:true,directAccessGrantsEnabled:true,serviceAccountsEnabled:true,authorizationServicesEnabled:true,frontchannelLogout:true,fullScopeAllowed:true,consentRequired:true};
 for(const [key,value] of Object.entries(changes))assert.throws(()=>validateEnrollmentClientReadback(target,{...profileReadback(target),[key]:value}),Error,key);
});
test('redirects, origins, extra scopes, offline tokens and duplicate scopes refuse',()=>{
 const changes:Record<string,unknown>={redirectUris:['http://127.0.0.1:49199/*'],webOrigins:['*'],optionalClientScopes:['offline_access'],defaultClientScopes:['basic','acr','polyloquy:owner','offline_access']};
 for(const [key,value] of Object.entries(changes))assert.throws(()=>validateEnrollmentClientReadback(target,{...profileReadback(target),[key]:value}),Error,key);
 assert.throws(()=>validateEnrollmentClientReadback(target,{...profileReadback(target),defaultClientScopes:['basic','acr','polyloquy:owner','basic']}));
});
test('missing or altered required provider policy attributes refuse',()=>{
 for(const key of Object.keys(profileReadback(target).attributes)){
  const changed=profileReadback(target);(changed.attributes as Record<string,unknown>)[key]='unsafe';assert.throws(()=>validateEnrollmentClientReadback(target,changed),Error,key);
  const missing=profileReadback(target);delete (missing.attributes as Record<string,unknown>)[key];assert.throws(()=>validateEnrollmentClientReadback(target,missing),Error,key);
 }
});
test('unexpected secrets and malformed internal resource identity refuse without echoing values',()=>{
 for(const change of [{secret:'do-not-echo-secret'},{registrationAccessToken:'do-not-echo-registration-token'},{id:'not-an-internal-uuid'}]){
  assert.throws(()=>validateEnrollmentClientReadback(target,{...profileReadback(target),...change}),error=>error instanceof Error&&error.message==='Installation profile did not match the required security policy');
 }
});
test('client-specific flow overrides, claim mappers and authorization settings refuse',()=>{
 for(const change of [{protocolMappers:[{protocolMapper:'oidc-hardcoded-claim-mapper'}]},{protocolMappers:{}},{authenticationFlowBindingOverrides:{browser:'weaker-flow'}},{authenticationFlowBindingOverrides:[]},{authorizationSettings:{}}])assert.throws(()=>validateEnrollmentClientReadback(target,{...profileReadback(target),...change}));
 const empty={...profileReadback(target),protocolMappers:[],authenticationFlowBindingOverrides:{}};
 assert.deepEqual(validateEnrollmentClientReadback(target,empty),validateEnrollmentClientReadback(target,profileReadback(target)));
});
test('factory emits a distinct exact native callback policy for each supported platform',()=>{
 const windows=enrollmentClientProfile(target);assert.deepEqual(windows.redirectUris,[target.redirectUri]);
 const ios={...target,platform:'ios' as const,redirectUri:'app.polyloquy:/callback'};
 assert.deepEqual(enrollmentClientProfile(ios).redirectUris,['app.polyloquy:/callback']);
 validateEnrollmentClientReadback(ios,profileReadback(ios));
});
test('factory denies foreign, ambiguous and unsupported callback inputs',()=>{
 for(const redirectUri of ['http://localhost:49199/callback','https://foreign.invalid/callback','http://127.0.0.1:49199/callback?','http://127.0.0.1:80/callback'])assert.throws(()=>enrollmentClientProfile({...target,redirectUri}));
 assert.throws(()=>enrollmentClientProfile({...target,platform:'android' as 'windows'}));
 assert.throws(()=>enrollmentClientProfile({...target,clientId:'polyloquy-api'}));
});
