import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {Store} from '../server/storage.js';
import {bootstrapOwner,enrollOperatorDevice} from '../server/security.js';

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'polyloquy-setup-')),dbPath=join(root,'forum.sqlite'),store=new Store(dbPath);
 const identity=bootstrapOwner(store,{issuer:'https://identity.example/realms/private',subject:'owner-fixture'}),grant=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Windows fixture'});
 const input={origin:'https://agency.example',deviceId:grant.id,platform:'windows',redirectUri:'http://127.0.0.1:18282/callback'};
 const run=(raw:unknown=input)=>{writeFileSync(join(root,'input.json'),JSON.stringify(raw));return spawnSync(process.execPath,['--max-old-space-size=64',resolve('scripts/export-native-setup.mjs'),join(root,'input.json')],{encoding:'utf8',timeout:15000,windowsHide:true,env:{...process.env,FORUM_DATA_DIR:root}});};
 const digest=()=>createHash('sha256').update(readFileSync(dbPath)).digest('hex');
 return {root,dbPath,store,identity,grant,input,run,digest};
}
test('trusted setup CLI exports the exact existing active identity in a read-only snapshot',()=>{
 const f=fixture();f.store.close();const before=f.digest(),result=f.run();assert.equal(result.status,0,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),{version:1,origin:f.input.origin,issuer:f.identity.issuer,redirectUri:f.input.redirectUri,clientId:f.grant.clientId,ownerSubject:f.identity.subject,agencyId:f.identity.id,epoch:f.identity.epoch,accountId:f.identity.accountId,workspaceId:f.identity.workspaceId,platform:'windows'});
 assert.equal(f.digest(),before);assert(!/access_token|refresh_token|client_secret/.test(result.stdout));
});
test('setup CLI refuses revoked stale missing and inconsistent grants without changing the database',()=>{
 for(const state of ['revoked','stale','missing','inconsistent']){
  const f=fixture();
  if(state==='missing')f.store.db.prepare('DELETE FROM security_devices WHERE id=?').run(f.grant.id);
  else f.store.db.prepare('UPDATE security_devices SET data=? WHERE id=?').run(JSON.stringify({...f.grant,...(state==='revoked'?{state:'revoked'}:state==='stale'?{epoch:randomUUID()}:{clientId:`polyloquy-device-${randomUUID()}`})}),f.grant.id);
  f.store.close();const before=f.digest(),result=f.run();assert.equal(result.status,1,state);assert.equal(result.stdout,'');assert.match(result.stderr,/Setup export failed/);assert.equal(f.digest(),before);
 }
});
test('setup CLI refuses malformed origins callbacks unknown fields and older schemas without migration or input leaks',()=>{
 const f=fixture();f.store.close();const before=f.digest();
 for(const patch of [{origin:'http://agency.example'},{origin:'https://user:canary@agency.example'},{redirectUri:'http://127.0.0.1:18282/callback?'},{redirectUri:'http://localhost:18282/callback'},{clientSecret:'PRIVATE_INPUT_CANARY'}]){
  const result=f.run({...f.input,...patch});assert.equal(result.status,1);assert.equal(result.stdout,'');assert(!result.stderr.includes('PRIVATE_INPUT_CANARY'));assert(!result.stderr.includes('canary'));assert.equal(f.digest(),before);
 }
 const legacy=new Store(f.dbPath);legacy.db.prepare('DELETE FROM migrations WHERE version=6').run();legacy.close();const legacyBefore=f.digest(),result=f.run();assert.equal(result.status,1);assert.equal(f.digest(),legacyBefore);
});
