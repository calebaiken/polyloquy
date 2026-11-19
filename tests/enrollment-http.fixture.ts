// Shared synthetic, signed identity provider for Fastify enrollment reference tests.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {SignJWT,generateKeyPair,exportJWK,type JWTPayload} from 'jose';
import {createApp} from '../server/app.js';
import {Store} from '../server/storage.js';
import {bootstrapOwner,enrollOperatorDevice} from '../server/security.js';
import {profileReadback} from './enrollment-profile.fixture.js';

const keys=await generateKeyPair('RS256'),jwk={...await exportJWK(keys.publicKey),kid:'http-reference',alg:'RS256',use:'sig'};
export const claimUrl='/api/enrollments/claim';
export async function enrollmentHttpFixture(enabled=true){
 const tempRoot=realpathSync(tmpdir());
 const root=mkdtempSync(join(tempRoot,'polyloquy-enrollment-http-')),path=join(root,'agency.sqlite');
 let introspections=0,creates=0,reads=0,active=true,hold:Promise<void>|undefined,serialize=()=>{},provisionFailure=false,closeFailureExpected=false;
 const secret='synthetic-http-confidential-reference-32';
 const idp=createServer(async(req,res)=>{try{
  if(req.url==='/realms/http/protocol/openid-connect/certs'){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));return;}
  if(req.url==='/realms/http/protocol/openid-connect/token/introspect'){
   introspections++;assert.equal(req.headers.authorization,`Basic ${Buffer.from(`reference-api:${secret}`).toString('base64')}`);
   let body='';for await(const chunk of req){body+=String(chunk);if(body.length>16384)throw Error('Input bound');}
   const claims=JSON.parse(Buffer.from(new URLSearchParams(body).get('token')!.split('.')[1]!,'base64url').toString()) as JWTPayload;
   if(hold)await hold;res.setHeader('content-type','application/json');res.end(JSON.stringify({active,sub:claims.sub,client_id:claims.azp,exp:claims.exp}));return;
  }
  res.statusCode=404;res.end();
 }catch{res.statusCode=500;res.end();}});
 await new Promise<void>(r=>idp.listen(0,'127.0.0.1',r));const address=idp.address();assert(address&&typeof address==='object');
 const issuer=`http://127.0.0.1:${address.port}/realms/http`,store=new Store(path),identity=bootstrapOwner(store,{issuer,subject:'http-owner'});
 const owner=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Original owner'});store.close();
 const profiles=new Map<string,ReturnType<typeof profileReadback>>();
 const provision={issuer,async create(target:Parameters<typeof profileReadback>[0]){creates++;if(provisionFailure)throw Error('PRIVATE_ADMIN_CANARY');const profile=profileReadback(target,randomUUID());profiles.set(target.clientId,profile);return profile;}};
 const reader={issuer,async read(target:{clientId:string}){reads++;return structuredClone(profiles.get(target.clientId));}};
 const oidc={issuer,audience:'polyloquy-api',introspectionClientId:'reference-api',introspectionSecret:secret,testLoopback:true};
 const api=await createApp({dbPath:path,workspaceRoot:join(root,'tools'),webRoot:join(root,'no-web'),startScheduler:false,oidc,...(enabled?{enrollment:{provision,profiles:reader}}:{})});
 api.app.addHook('preSerialization',(req,reply,payload,done)=>{if(req.routeOptions.url===claimUrl&&reply.statusCode<400)serialize();done(null,payload);});
 const token=async(patch:JWTPayload={})=>{const now=Math.floor(Date.now()/1000);return new SignJWT({iss:issuer,sub:identity.subject,aud:'polyloquy-api',azp:owner.clientId,iat:now,exp:now+300,jti:randomUUID(),sid:'http-session',typ:'Bearer',scope:'openid polyloquy:owner',auth_time:now,acr:'2',...patch}).setProtectedHeader({alg:'RS256',typ:'JWT',kid:'http-reference'}).sign(keys.privateKey);};
 const headers=(token:string)=>({authorization:`Bearer ${token}`,'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId});
 const issue=async()=>{const ownerToken=await token(),response=await api.app.inject({method:'POST',url:'/api/enrollments',headers:headers(ownerToken),payload:{requestKey:randomUUID(),label:'HTTP new device',platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'}});assert.equal(response.statusCode,200,response.body);return {ownerToken,ready:response.json<{id:string;clientId:string;deviceId:string;state:string}>()};};
 const invite=async()=>{const result=await issue(),delivery=await api.app.inject({method:'POST',url:`/api/enrollments/${result.ready.id}/delivery`,headers:headers(result.ownerToken),payload:{}});assert.equal(delivery.statusCode,200,delivery.body);const value=delivery.json<{enrollmentId:string;ticket:string}>();return {...result,claim:{enrollmentId:value.enrollmentId,ticket:value.ticket},newToken:await token({azp:result.ready.clientId})};};
 const close=async()=>{hold=undefined;let fault:unknown;try{await api.app.close();}catch(error){if(!closeFailureExpected)fault=error;}finally{idp.closeAllConnections();await new Promise<void>(r=>idp.close(()=>r()));assert.equal(dirname(realpathSync(root)),tempRoot);assert(basename(root).startsWith('polyloquy-enrollment-http-'));rmSync(root,{recursive:true,force:true});}if(fault)throw fault;};
 return {api,dbPath:path,close,identity,owner,oidc,headers,token,issue,invite,get creates(){return creates;},get reads(){return reads;},get introspections(){return introspections;},setActive(value:boolean){active=value;},hold(value:Promise<void>|undefined){hold=value;},onSerialize(value:()=>void){serialize=value;},failProvision(){provisionFailure=true;},expectCloseFailure(){closeFailureExpected=true;}};
}
