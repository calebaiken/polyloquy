// Actual app/JOSE/SQLite/HTTP/custody integration against a synthetic loopback
// reference. No real Keycloak, owner credential, native client or Linux proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync,rmSync,existsSync,symlinkSync,linkSync} from 'node:fs';
import {enrollmentTemp} from './enrollment-temp.fixture.js';
import {resolve,join,dirname,basename} from 'node:path';
import {SignJWT,generateKeyPair,exportJWK,type JWTPayload} from 'jose';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import {createApp,type OwnedEnrollmentAdapters} from '../server/app.js';
import {Store} from '../server/storage.js';
import {bootstrapOwner,enrollOperatorDevice} from '../server/security.js';
import {openKeycloakEnrollmentAdapters} from '../server/keycloak-enrollment.js';
import {RegistrationCredentialVault} from '../server/enrollment-vault.js';
const secret='synthetic-factory-introspection-secret',serviceSecret='synthetic-factory-creator-secret-32',creatorToken='synthetic-factory-creator-token-'+randomUUID(),rat='synthetic-factory-registration-token-'+randomUUID();
const oidc=(issuer:string,testLoopback=false)=>({issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:secret,testLoopback});
function root(){const directory=enrollmentTemp('enrollment-factory-fixture-');mkdirSync(join(directory,'application'));return {directory,path:join(directory,'application/agency.sqlite'),privateDirectory:join(directory,'workspace-private'),workspace:join(directory,'workspace')};}
function remove(directory:string){assert.equal(dirname(directory),resolve('docs/local'));assert(basename(directory).startsWith('enrollment-factory-fixture-'));rmSync(directory,{recursive:true,force:true});}
test('trusted async factory provisions through actual HTTP then exact pending claim persists one grant',async t=>{
 const f=root(),keys=await generateKeyPair('RS256'),jwk={...await exportJWK(keys.publicKey),alg:'RS256',use:'sig',kid:'factory-reference'};
 const webRoot=join(f.directory,'public');mkdirSync(webRoot);writeFileSync(join(webRoot,'index.html'),'<h1>Public reference</h1>');writeFileSync(join(webRoot,'public.txt'),'PUBLIC-ASSET');symlinkSync(f.privateDirectory,join(webRoot,'private-link'),'junction');
 const linkedSecret='SYNTHETIC-STATIC-SECRET-'+randomUUID(),outside=join(f.directory,'outside.txt');writeFileSync(outside,linkedSecret);linkSync(outside,join(webRoot,'hardlink.txt'));
 const profiles=new Map<string,Record<string,unknown>>();let issuer='',serviceId='',creates=0,reads=0,closes=0;
 const idp=createServer(async(req,res)=>{try{
  res.setHeader('content-type','application/json');let body='';for await(const chunk of req){body+=String(chunk);if(body.length>32768)throw Error('Fixture input bound');}
  if(req.url==='/realms/factory/protocol/openid-connect/certs'){res.end(JSON.stringify({keys:[jwk]}));return;}
  if(req.url==='/realms/factory/protocol/openid-connect/token/introspect'){
   assert.equal(req.headers.authorization,'Basic '+Buffer.from('polyloquy-api:'+secret).toString('base64'));const jwt=new URLSearchParams(body).get('token')!;const claims=JSON.parse(Buffer.from(jwt.split('.')[1]!,'base64url').toString()) as JWTPayload;
   res.end(JSON.stringify({active:true,sub:claims.sub,client_id:claims.azp,exp:claims.exp}));return;
  }
  if(req.url==='/realms/factory/protocol/openid-connect/token'){assert.equal(req.method,'POST');assert.equal(req.headers.authorization,'Basic '+Buffer.from(encodeURIComponent(serviceId)+':'+encodeURIComponent(serviceSecret)).toString('base64'));assert.equal(new URLSearchParams(body).get('grant_type'),'client_credentials');res.end(JSON.stringify({token_type:'Bearer',access_token:creatorToken,expires_in:60,scope:'basic roles kc-admin-api'}));return;}
  if(req.url==='/realms/factory/clients-registrations/default'&&req.method==='POST'){
   assert.equal(req.headers.authorization,'Bearer '+creatorToken);const profile=JSON.parse(body) as Record<string,unknown>;assert.equal(profile.publicClient,true);assert.equal(profile.directAccessGrantsEnabled,false);profile.id=randomUUID();profiles.set(String(profile.clientId),profile);creates++;res.statusCode=201;res.setHeader('location',issuer+'/clients-registrations/default/'+profile.clientId);res.end(JSON.stringify({...profile,registrationAccessToken:rat}));return;
  }
  const prefix='/realms/factory/clients-registrations/default/';if(req.url?.startsWith(prefix)&&req.method==='GET'){assert.equal(req.headers.authorization,'Bearer '+rat);const profile=profiles.get(decodeURIComponent(req.url.slice(prefix.length)));assert(profile);reads++;res.end(JSON.stringify({...profile,registrationAccessToken:rat}));return;}
  res.statusCode=404;res.end('{}');
 }catch{res.statusCode=500;res.end('{"error":"synthetic fixture failure"}');}});
 let api:Awaited<ReturnType<typeof createApp>>|undefined;
 t.after(async()=>{try{await api?.app.close();}finally{idp.closeAllConnections();if(idp.listening)await new Promise<void>(resolve=>idp.close(()=>resolve()));remove(f.directory);}});
 await new Promise<void>(resolve=>idp.listen(0,'127.0.0.1',resolve));const address=idp.address();assert(address&&typeof address==='object');issuer=`http://127.0.0.1:${address.port}/realms/factory`;
 const setup=new Store(f.path),identity=bootstrapOwner(setup,{issuer,subject:'factory-owner'}),owner=enrollOperatorDevice(setup,{clientId:'polyloquy-device-'+randomUUID(),label:'Factory owner'});setup.close();
 let owned:OwnedEnrollmentAdapters|undefined;
 api=await createApp({dbPath:f.path,workspaceRoot:f.workspace,webRoot,startScheduler:false,oidc:oidc(issuer,true),enrollmentFactory:async (security,context)=>{
  assert.equal(security.store.get<{identity:{id:string}}>('settings','agency-security-v1')?.identity.id,identity.id);
  serviceId='polyloquy-enrollment-'+randomUUID();owned=await openKeycloakEnrollmentAdapters(security,{issuer,clientId:serviceId,secret:serviceSecret,credentialDirectory:f.privateDirectory,testLoopback:true},context);const close=owned.close;return {...owned,close:()=>{closes++;return close();}};
 }});
 const token=async(clientId:string)=>{const now=Math.floor(Date.now()/1000);return new SignJWT({iss:issuer,sub:identity.subject,aud:'polyloquy-api',azp:clientId,iat:now,exp:now+300,jti:randomUUID(),sid:'factory-session',typ:'Bearer',scope:'openid polyloquy:owner',acr:'2',auth_time:now}).setProtectedHeader({alg:'RS256',typ:'JWT',kid:jwk.kid}).sign(keys.privateKey);};
 const headers=(jwt:string)=>({authorization:'Bearer '+jwt,'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId});
 const ownerJwt=await token(owner.clientId),issued=await api.app.inject({method:'POST',url:'/api/enrollments',headers:headers(ownerJwt),payload:{requestKey:randomUUID(),label:'Factory pending installation',platform:'windows',redirectUri:'http://127.0.0.1:49307/callback'}});assert.equal(issued.statusCode,200,issued.body);
 const ready=issued.json<{id:string;clientId:string}>();assert.equal(creates,1);assert.equal(reads,1);
 const delivery=await api.app.inject({method:'POST',url:'/api/enrollments/'+ready.id+'/delivery',headers:headers(ownerJwt),payload:{}});assert.equal(delivery.statusCode,200);
 const delivered=delivery.json<{enrollmentId:string;ticket:string}>();
 const pendingJwt=await token(ready.clientId);assert.equal((await api.app.inject({url:'/api/state',headers:headers(pendingJwt)})).statusCode,401);
 const claimed=await api.app.inject({method:'POST',url:'/api/enrollments/claim',headers:headers(pendingJwt),payload:{enrollmentId:delivered.enrollmentId,ticket:delivered.ticket}});assert.equal(claimed.statusCode,200,claimed.body);assert.equal(reads,2);assert.equal(api.store.db.prepare('SELECT COUNT(*) AS n FROM security_devices').get()?.n,2);
 const publicData=JSON.stringify(api.store.db.prepare('SELECT data FROM security_enrollments').all())+JSON.stringify(api.store.db.prepare('SELECT data FROM events').all());for(const value of [rat,creatorToken,serviceSecret,ownerJwt,pendingJwt,delivered.ticket])assert.equal(publicData.includes(value),false);
 const ordinary=await api.app.inject({url:'/public.txt',headers:headers(ownerJwt)});assert.equal(ordinary.statusCode,200);assert.equal(ordinary.body,'PUBLIC-ASSET');
 const reference=Fastify();try{
  await reference.register(fastifyStatic,{root:webRoot});const unconfined=await reference.inject({url:'/private-link/credentials.sqlite'});assert.equal(unconfined.statusCode,200);assert.equal(unconfined.rawPayload.includes(Buffer.from(rat)),true);
 }finally{await reference.close();}
 const denied=await api.app.inject({url:'/private-link/credentials.sqlite',headers:headers(ownerJwt)});assert.equal(denied.statusCode,404);assert.equal(denied.rawPayload.includes(Buffer.from(rat)),false);assert.equal(denied.rawPayload.includes(Buffer.from('SQLite format 3')),false);
 const hardlink=await api.app.inject({url:'/hardlink.txt',headers:headers(ownerJwt)});assert.equal(hardlink.statusCode,404);assert.equal(hardlink.body.includes(linkedSecret),false);
 await api.app.close();await api.app.close();assert.equal(closes,1);const reopened=await RegistrationCredentialVault.open({directory:f.privateDirectory,issuer});reopened.close();
});
test('partial startup closes factory-owned custody once and releases the application database lock',async t=>{
 const f=root(),issuer='https://idp.invalid/realms/factory-startup';writeFileSync(f.workspace,'blocked directory');const setup=new Store(f.path);bootstrapOwner(setup,{issuer,subject:'synthetic-owner'});setup.close();let closes=0;
 t.after(()=>remove(f.directory));
 await assert.rejects(createApp({dbPath:f.path,workspaceRoot:f.workspace,startScheduler:false,oidc:oidc(issuer),enrollmentFactory:async (security,context)=>{
  const owned=await openKeycloakEnrollmentAdapters(security,{issuer,clientId:'polyloquy-enrollment-'+randomUUID(),secret:serviceSecret,credentialDirectory:f.privateDirectory},context);return {...owned,close:()=>{closes++;return owned.close();}};
 }}));assert.equal(closes,1);const reopened=await RegistrationCredentialVault.open({directory:f.privateDirectory,issuer});reopened.close();const data=new Store(f.path);data.close();
});
test('custody in the model workspace is refused before directory allocation or tool/HTTP startup',async t=>{
 const f=root(),issuer='https://idp.invalid/realms/factory-overlap';const setup=new Store(f.path);bootstrapOwner(setup,{issuer,subject:'synthetic-owner'});setup.close();let closes=0;t.after(()=>remove(f.directory));
 await assert.rejects(createApp({dbPath:f.path,workspaceRoot:f.workspace,startScheduler:false,oidc:oidc(issuer),enrollmentFactory:async (security,context)=>{const owned=await openKeycloakEnrollmentAdapters(security,{issuer,clientId:'polyloquy-enrollment-'+randomUUID(),secret:serviceSecret,credentialDirectory:f.workspace},context);return {...owned,close:()=>{closes++;return owned.close();}};}}));assert.equal(closes,0);assert.equal(existsSync(f.workspace),false);const data=new Store(f.path);data.close();
});
test('dangling workspace aliases fail closed before custody allocation',async t=>{
 const f=root(),issuer='https://idp.invalid/realms/factory-alias';const setup=new Store(f.path);bootstrapOwner(setup,{issuer,subject:'synthetic-owner'});setup.close();symlinkSync(join(f.directory,'missing-target'),f.workspace,'junction');t.after(()=>remove(f.directory));
 await assert.rejects(createApp({dbPath:f.path,workspaceRoot:f.workspace,startScheduler:false,oidc:oidc(issuer),enrollmentFactory:(security,context)=>openKeycloakEnrollmentAdapters(security,{issuer,clientId:'polyloquy-enrollment-'+randomUUID(),secret:serviceSecret,credentialDirectory:f.privateDirectory},context)}));assert.equal(existsSync(f.privateDirectory),false);const data=new Store(f.path);data.close();
});
test('a supplied custody alias inside static files is refused before allocation',async t=>{
 const f=root(),issuer='https://idp.invalid/realms/factory-static-alias',webRoot=join(f.directory,'public'),external=join(f.directory,'external-empty');mkdirSync(webRoot);mkdirSync(external);writeFileSync(join(webRoot,'index.html'),'PUBLIC');const alias=join(webRoot,'private-link');symlinkSync(external,alias,'junction');const setup=new Store(f.path);bootstrapOwner(setup,{issuer,subject:'synthetic-owner'});setup.close();t.after(()=>remove(f.directory));
 await assert.rejects(createApp({dbPath:f.path,workspaceRoot:f.workspace,webRoot,startScheduler:false,oidc:oidc(issuer),enrollmentFactory:(security,context)=>openKeycloakEnrollmentAdapters(security,{issuer,clientId:'polyloquy-enrollment-'+randomUUID(),secret:serviceSecret,credentialDirectory:alias},context)}),/overlaps/);assert.equal(existsSync(join(external,'credentials.sqlite')),false);const data=new Store(f.path);data.close();
});
