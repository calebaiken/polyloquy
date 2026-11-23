// Trusted local administration: exports public binding only, never a token.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';

const originField=z.string().max(1024);
const platformField=z.enum(['windows','ios']);
const clientField=z.string().regex(/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/);
const digestField=z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema=z.union([
 z.strictObject({origin:originField,deviceId:z.uuid(),platform:platformField,redirectUri:z.string().max(1024)}),
 z.strictObject({origin:originField,enrollmentId:z.uuid()}),
]);
const identitySchema=z.object({id:z.uuid(),epoch:z.uuid(),accountId:z.uuid(),workspaceId:z.uuid(),protocolVersion:z.literal(1),issuer:z.string().max(1024),subject:z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/)}).strict();
const grantSchema=z.object({id:z.uuid(),clientId:clientField,epoch:z.uuid(),state:z.literal('active')}).passthrough();
// The exporter runs directly with Node, without a server build or writable Store.
// Only a provisioned, unconsumed schema-6 reservation can supply pending setup.
const readySchema=z.strictObject({
 id:z.uuid(),requestKey:z.string().min(8).max(100),fingerprint:digestField,
 clientId:clientField,deviceId:z.uuid(),actorDeviceId:z.uuid(),label:z.string().min(1).max(80),
 platform:platformField,redirectUri:z.string().min(1).max(512),
 agencyId:z.uuid(),epoch:z.uuid(),accountId:z.uuid(),workspaceId:z.uuid(),issuer:z.string().max(1024),ownerSubject:z.string().min(1).max(256),
 state:z.literal('ready'),createOutstanding:z.literal(false),claimAttempts:z.number().int().min(0).max(7).optional(),
 createdAt:z.number().int().nonnegative(),expiresAt:z.number().int().nonnegative(),secretHash:digestField,idpClientId:z.uuid(),profileHash:digestField,
});
function trustedUrl(raw,realm,testLoopback){
 const url=new URL(raw);
 if(url.username||url.password||url.search||url.hash||/[?#]/.test(raw)||!(url.protocol==='https:'||testLoopback&&url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port))throw Error('Untrusted setup URL');
 if(realm){if(url.href!==raw||!/^\/realms\/[a-zA-Z0-9_-]{1,80}$/.test(url.pathname))throw Error('Dedicated canonical realm required');}
 else if(raw!==url.origin&&raw!==url.origin+'/')throw Error('Canonical agency origin required');
 return url;
}

function validateRedirect(platform,redirectUri){
 const redirect=new URL(redirectUri);
 if(platform==='windows'){
  if(redirect.protocol!=='http:'||redirect.hostname!=='127.0.0.1'||!redirect.port||Number(redirect.port)<1024||Number(redirect.port)>65535||redirect.pathname!=='/callback'||redirect.username||redirect.password||redirect.search||redirect.hash||/[?#]/.test(redirectUri)||redirect.href!==redirectUri)throw Error('Exact loopback callback required');
 }else if(redirectUri!=='app.polyloquy:/callback')throw Error('Exact iPhone callback required');
}

function activeGrant(db,id,identity){
 const row=db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(id);
 const grant=grantSchema.parse(row?JSON.parse(String(row.data)):undefined);
 if(grant.id!==id||row.client_id!==grant.clientId||grant.epoch!==identity.epoch)throw Error('Active installation binding required');
 return grant;
}

function pendingBinding(db,id,identity){
 const row=db.prepare('SELECT request_key,client_id,data FROM security_enrollments WHERE id=? AND length(CAST(data AS BLOB))<=16384').get(id);
 if(!row)throw Error('Ready enrollment required');
 const record=readySchema.parse(JSON.parse(String(row.data)));
 const now=Date.now();
 if(record.id!==id||record.requestKey!==row.request_key||record.clientId!==row.client_id||
    record.expiresAt-record.createdAt!==600000||now<record.createdAt||now>=record.expiresAt||
    record.agencyId!==identity.id||record.epoch!==identity.epoch||record.accountId!==identity.accountId||
    record.workspaceId!==identity.workspaceId||record.issuer!==identity.issuer||record.ownerSubject!==identity.subject){
  throw Error('Enrollment binding has changed or expired');
 }
 const {agencyId,epoch,accountId,workspaceId,actorDeviceId,label,platform,redirectUri}=record;
 const intent={agencyId,epoch,accountId,workspaceId,actorDeviceId,label,platform,redirectUri};
 if(createHash('sha256').update(JSON.stringify(intent)).digest('hex')!==record.fingerprint)throw Error('Enrollment intent has changed');
 activeGrant(db,actorDeviceId,identity);
 const used=db.prepare("SELECT 1 FROM security_devices WHERE id=? OR client_id=? OR json_extract(data,'$.idpClientId')=? LIMIT 1").get(record.deviceId,record.clientId,record.idpClientId);
 if(used)throw Error('Enrollment installation already has a device record');
 return {clientId:record.clientId,platform,redirectUri};
}

/** Read-only consistent SQLite snapshot; never migrates or grants authority.
 * The test-only loopback option is injected by isolated fixtures, never CLI/env.
 */
export function exportNativeSetup(databasePath,raw,{testLoopback=false}={}){
 const input=inputSchema.parse(raw),origin=trustedUrl(input.origin,false,testLoopback);
 const db=new DatabaseSync(databasePath,{readOnly:true});
 try{
  db.exec('PRAGMA query_only=ON; BEGIN;');
  if(Number(db.prepare('SELECT MAX(version) AS version FROM migrations').get()?.version)!==9)throw Error('Migrate through the normal operator path first');
  const row=db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get();
  const identity=identitySchema.parse(row?JSON.parse(String(row.data)).identity:undefined);
  trustedUrl(identity.issuer,true,testLoopback);
  const {clientId,platform,redirectUri}='enrollmentId' in input?pendingBinding(db,input.enrollmentId,identity):{clientId:activeGrant(db,input.deviceId,identity).clientId,platform:input.platform,redirectUri:input.redirectUri};
  validateRedirect(platform,redirectUri);
  const setup={version:1,origin:origin.origin,issuer:identity.issuer,redirectUri,clientId,ownerSubject:identity.subject,agencyId:identity.id,epoch:identity.epoch,accountId:identity.accountId,workspaceId:identity.workspaceId,platform};
  if(Buffer.byteLength(JSON.stringify(setup))>4096)throw Error('Setup exceeds native import limit');
  return setup;
 }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  if(process.argv.length!==3||statSync(process.argv[2]).size>65536)throw Error('Bounded local JSON input required');
  const raw=JSON.parse(readFileSync(process.argv[2],'utf8'));
  process.stdout.write(JSON.stringify(exportNativeSetup(resolve(process.env.FORUM_DATA_DIR??'data','forum.sqlite'),raw))+'\n');
 }catch{process.stderr.write('Setup export failed. Check the input, current schema and installation or enrollment binding.\n');process.exitCode=1;}
}
