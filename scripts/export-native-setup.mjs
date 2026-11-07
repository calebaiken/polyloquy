// Trusted local administration: exports public binding only, never a token.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';

const inputSchema=z.object({origin:z.string().max(1024),deviceId:z.uuid(),platform:z.enum(['windows','ios']),redirectUri:z.string().max(1024)}).strict();
const identitySchema=z.object({id:z.uuid(),epoch:z.uuid(),accountId:z.uuid(),workspaceId:z.uuid(),protocolVersion:z.literal(1),issuer:z.string().max(1024),subject:z.string().min(1).max(256).regex(/^[^\x00-\x20\x7f]+$/)}).strict();
const grantSchema=z.object({id:z.uuid(),clientId:z.string().regex(/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/),epoch:z.uuid(),state:z.literal('active')}).passthrough();
function trustedUrl(raw,realm,testLoopback){
 const url=new URL(raw);
 if(url.username||url.password||url.search||url.hash||/[?#]/.test(raw)||!(url.protocol==='https:'||testLoopback&&url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port))throw Error('Untrusted setup URL');
 if(realm){if(url.href!==raw||!/^\/realms\/[a-zA-Z0-9_-]{1,80}$/.test(url.pathname))throw Error('Dedicated canonical realm required');}
 else if(raw!==url.origin&&raw!==url.origin+'/')throw Error('Canonical agency origin required');
 return url;
}

/** Read-only consistent SQLite snapshot; never migrates or grants authority.
 * The test-only loopback option is injected by isolated fixtures, never CLI/env.
 */
export function exportNativeSetup(databasePath,raw,{testLoopback=false}={}){
 const input=inputSchema.parse(raw),origin=trustedUrl(input.origin,false,testLoopback);
 const redirect=new URL(input.redirectUri);
 if(input.platform==='windows'){
  if(redirect.protocol!=='http:'||redirect.hostname!=='127.0.0.1'||!redirect.port||Number(redirect.port)<1024||Number(redirect.port)>65535||redirect.pathname!=='/callback'||redirect.username||redirect.password||redirect.search||redirect.hash||/[?#]/.test(input.redirectUri)||redirect.href!==input.redirectUri)throw Error('Exact loopback callback required');
 }else if(input.redirectUri!=='app.polyloquy:/callback')throw Error('Exact iPhone callback required');
 const db=new DatabaseSync(databasePath,{readOnly:true});
 try{
  db.exec('PRAGMA query_only=ON; BEGIN;');
  if(Number(db.prepare('SELECT MAX(version) AS version FROM migrations').get()?.version)!==5)throw Error('Migrate through the normal operator path first');
  const row=db.prepare("SELECT data FROM settings WHERE id='agency-security-v1'").get();
  const identity=identitySchema.parse(row?JSON.parse(String(row.data)).identity:undefined);
  trustedUrl(identity.issuer,true,testLoopback);
  const device=db.prepare('SELECT client_id,data FROM security_devices WHERE id=?').get(input.deviceId);
  const grant=grantSchema.parse(device?JSON.parse(String(device.data)):undefined);
  if(grant.id!==input.deviceId||device.client_id!==grant.clientId||grant.epoch!==identity.epoch)throw Error('Active installation binding required');
  const setup={version:1,origin:origin.origin,issuer:identity.issuer,redirectUri:input.redirectUri,clientId:grant.clientId,ownerSubject:identity.subject,agencyId:identity.id,epoch:identity.epoch,accountId:identity.accountId,workspaceId:identity.workspaceId,platform:input.platform};
  if(Buffer.byteLength(JSON.stringify(setup))>4096)throw Error('Setup exceeds native import limit');
  return setup;
 }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  if(process.argv.length!==3||statSync(process.argv[2]).size>65536)throw Error('Bounded local JSON input required');
  const raw=JSON.parse(readFileSync(process.argv[2],'utf8'));
  process.stdout.write(JSON.stringify(exportNativeSetup(resolve(process.env.FORUM_DATA_DIR??'data','forum.sqlite'),raw))+'\n');
 }catch{process.stderr.write('Setup export failed. Check the input, current schema and active installation binding. No credentials or input contents were logged.\n');process.exitCode=1;}
}
