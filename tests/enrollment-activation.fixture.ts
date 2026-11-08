// Signed reference IdP and synthetic provisioning/readback. This fixture never
// overrides production authentication or supplies actual Keycloak acceptance.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {type TestContext} from 'node:test';
import {SignJWT,exportJWK,generateKeyPair,type JWTPayload} from 'jose';
import {Store} from '../server/storage.js';
import {AgencySecurity,bootstrapOwner,enrollOperatorDevice} from '../server/security.js';
import {EnrollmentLedger,type EnrollmentClaimContext} from '../server/enrollment.js';
import {EnrollmentCoordinator} from '../server/enrollment-coordinator.js';
import {EnrollmentClaimCoordinator} from '../server/enrollment-claim.js';
import {profileReadback} from './enrollment-profile.fixture.js';
const keys=await generateKeyPair('RS256');
const jwk={...await exportJWK(keys.publicKey),kid:'activation-reference',alg:'RS256',use:'sig'};

export async function activationFixture(t:TestContext,dbPath=':memory:'){
 let clock=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>clock);
 let active=true,introspections=0,reads=0,creates=0,gate:Promise<void>|undefined;
 let hook=()=>{};
 const secret='activation-reference-confidential-only-32';
 const idp=createServer(async(req,res)=>{
  try{
   if(req.url==='/realms/activation/protocol/openid-connect/certs'){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));return;}
   if(req.url==='/realms/activation/protocol/openid-connect/token/introspect'){
    introspections++;assert.equal(req.headers.authorization,`Basic ${Buffer.from(`polyloquy-api:${secret}`).toString('base64')}`);
    let body='';for await(const chunk of req){body+=String(chunk);if(body.length>16384)throw Error('Bounded reference input');}
    const token=new URLSearchParams(body).get('token')!;
    const claims=JSON.parse(Buffer.from(token.split('.')[1]!,'base64url').toString()) as JWTPayload;
    hook();if(gate)await gate;
    res.setHeader('content-type','application/json');res.end(JSON.stringify({active,sub:claims.sub,client_id:claims.azp,exp:claims.exp}));return;
   }
   res.statusCode=404;res.end();
  }catch{res.statusCode=500;res.end();}
 });
 await new Promise<void>(r=>idp.listen(0,'127.0.0.1',r));const address=idp.address();assert(address&&typeof address==='object');
 const issuer=`http://127.0.0.1:${address.port}/realms/activation`,store=new Store(dbPath);
 let storeClosed=false;const stopStore=()=>{if(!storeClosed){store.close();storeClosed=true;}};
 const identity=bootstrapOwner(store,{issuer,subject:'activation-owner'}),device=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Original owner installation'});
 const security=new AgencySecurity(store,{issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:secret,testLoopback:true}),ledger=new EnrollmentLedger(store,security);
 const profiles=new Map<string,ReturnType<typeof profileReadback>>();
 const coordinator=new EnrollmentCoordinator(ledger,{issuer,async create(target){creates++;const profile=profileReadback(target,randomUUID());profiles.set(target.clientId,profile);return profile;}});
 type Reader=(target:EnrollmentClaimContext['client'],signal:AbortSignal)=>Promise<unknown>;
 let read:Reader=async target=>{const profile=profiles.get(target.clientId);return profile?structuredClone(profile):undefined;};
 const reader={issuer,async read(target:EnrollmentClaimContext['client'],signal:AbortSignal){reads++;return read(target,signal);}};
 const claimer=new EnrollmentClaimCoordinator(ledger,reader);
 const headers={'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId};
 const token=async(patch:JWTPayload={})=>{const now=Math.floor(clock/1000);return new SignJWT({iss:issuer,sub:identity.subject,aud:'polyloquy-api',iat:now,exp:now+300,jti:randomUUID(),sid:'activation-session',typ:'Bearer',azp:device.clientId,scope:'openid polyloquy:owner',acr:'2',auth_time:now,...patch}).setProtectedHeader({alg:'RS256',kid:'activation-reference',typ:'JWT'}).sign(keys.privateKey);};
 const invite=async()=>{
  const owner=`Bearer ${await token()}`;
  const ready=await coordinator.issue(owner,headers,{requestKey:randomUUID(),label:'New proven installation',platform:'windows',redirectUri:'http://127.0.0.1:49199/callback'});
  const delivery=await coordinator.deliver(owner,headers,ready.id);
  return {ready,claim:{enrollmentId:ready.id,ticket:delivery.ticket},authorization:`Bearer ${await token({azp:ready.clientId})}`,owner};
 };
 const record=(id:string)=>JSON.parse(String(store.db.prepare('SELECT data FROM security_enrollments WHERE id=?').get(id)?.data)) as Record<string,unknown>;
 t.after(async()=>{claimer.close();coordinator.close();idp.closeAllConnections();await new Promise<void>(r=>idp.close(()=>r()));await new Promise<void>(r=>setImmediate(r));stopStore();});
 return {store,stopStore,identity,device,security,ledger,coordinator,claimer,reader,profiles,headers,token,invite,record,get clock(){return clock;},get reads(){return reads;},get creates(){return creates;},get introspections(){return introspections;},advance(ms:number){clock+=ms;},setActive(value:boolean){active=value;},hold(value:Promise<void>|undefined){gate=value;},onIntrospect(value:()=>void){hook=value;},readWith(value:Reader){read=value;}};
}
