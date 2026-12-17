// Actual separate SQLite and host filesystem access-control component tests.
// All credentials below are synthetic; no Keycloak/native-session acceptance.
import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {rmSync,mkdirSync,readFileSync,existsSync,unlinkSync} from 'node:fs';
import {enrollmentTemp} from './enrollment-temp.fixture.js';
import {spawn} from 'node:child_process';
import {join,resolve,dirname,basename} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {RegistrationCredentialVault,privatePosixCustody,type PosixCustodyMetadata,type RegistrationTarget} from '../server/enrollment-vault.js';
const issuer='https://idp.invalid/realms/vault-component',token='synthetic-registration-token-'+randomUUID();
async function fixture(t:TestContext){
 const parent=enrollmentTemp('enrollment-vault-fixture-'),directory=join(parent,'private');
 const opened:RegistrationCredentialVault[]=[];
 t.after(()=>{for(const vault of opened)vault.close();assert.equal(dirname(parent),resolve('docs/local'));assert(basename(parent).startsWith('enrollment-vault-fixture-'));rmSync(parent,{recursive:true,force:true});});
 const open=async(value=issuer)=>{const vault=await RegistrationCredentialVault.open({directory,issuer:value});opened.push(vault);return vault;};
 return {parent,directory,open};
}
function target():RegistrationTarget{return {issuer,enrollmentId:randomUUID(),deviceId:randomUUID(),clientId:'polyloquy-device-'+randomUUID(),platform:'windows',redirectUri:'http://127.0.0.1:49301/callback'};}
test('server custody survives close/reopen and keeps exact target and provider credential',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target(),id=randomUUID();vault.begin(binding);vault.capture(binding,{id,clientId:binding.clientId,registrationAccessToken:token});vault.close();
 const reopened=await f.open(),entry=reopened.read(binding.enrollmentId);assert.deepEqual(entry.target,binding);assert.equal(entry.registrationToken,token);assert.equal(entry.observedId,id);
 assert.equal(JSON.stringify(reopened).includes(token),false);
});
test('exclusive ownership rejects a second connection and wrong issuer without altering custody',async t=>{
 const f=await fixture(t),first=await f.open(),binding=target();first.begin(binding);
 await assert.rejects(f.open());assert.equal(first.read(binding.enrollmentId).phase,'creating');first.close();
 await assert.rejects(f.open('https://idp.invalid/realms/other'));const reopened=await f.open();assert.deepEqual(reopened.read(binding.enrollmentId).target,binding);
});
test('reused enrollment/client IDs and invalid credential syntax fail closed',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target();vault.begin(binding);assert.throws(()=>vault.begin(binding));assert.throws(()=>vault.begin({...target(),clientId:binding.clientId}));
 for(const credential of ['short','x'.repeat(32)+',','x'.repeat(32)+'\n','x'.repeat(16385)])assert.throws(()=>vault.capture(binding,{id:randomUUID(),clientId:binding.clientId,registrationAccessToken:credential}));
 assert.equal(vault.read(binding.enrollmentId).registrationToken,undefined);
});
test('durable create reservation and private mismatched response cannot be silently reset',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target();vault.begin(binding);vault.capture(binding,{id:'malformed-provider-id',clientId:'unexpected-client',registrationAccessToken:token});vault.uncertain(binding);
 const entry=vault.read(binding.enrollmentId);assert.equal(entry.phase,'uncertain');assert.equal(entry.registrationToken,token);assert.equal(entry.observedClientId,'unexpected-client');assert.throws(()=>vault.begin(binding));assert.throws(()=>vault.capture({...binding,deviceId:randomUUID()},{registrationAccessToken:token}));
});
test('credential signature replacement uses compare-and-swap and refuses stale overwrite',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target(),next='synthetic-new-signature-'+randomUUID();vault.begin(binding);vault.capture(binding,{id:randomUUID(),clientId:binding.clientId,registrationAccessToken:token});
 vault.replaceSignature(binding.enrollmentId,token,next);vault.replaceSignature(binding.enrollmentId,token,next);assert.throws(()=>vault.replaceSignature(binding.enrollmentId,token,'synthetic-stale-signature-'+randomUUID()));assert.equal(vault.read(binding.enrollmentId).registrationToken,next);
});
test('custody lease prevents close while an ignored-abort response may still need capture',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target(),release=vault.acquire();vault.begin(binding);assert.throws(()=>vault.close());vault.capture(binding,{id:randomUUID(),clientId:binding.clientId,registrationAccessToken:token});release();release();vault.close();
 const reopened=await f.open();assert.equal(reopened.read(binding.enrollmentId).registrationToken,token);
});
test('pending cleanup intent is bounded and acknowledgement retains its private credential',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target();vault.begin(binding);vault.capture(binding,{id:randomUUID(),clientId:binding.clientId,registrationAccessToken:token});
 for(let count=0;count<3;count++)vault.requestCleanup(binding.enrollmentId,token);assert.throws(()=>vault.requestCleanup(binding.enrollmentId,token));vault.acknowledgeDelete(binding.enrollmentId);assert.equal(vault.read(binding.enrollmentId).phase,'delete_acknowledged');assert.equal(vault.read(binding.enrollmentId).registrationToken,token);
});
test('unknown schema is preserved after refusal and failed open releases the database handle',async t=>{
 const f=await fixture(t),vault=await f.open();vault.close();const path=join(f.directory,'credentials.sqlite'),db=new DatabaseSync(path);db.exec('PRAGMA user_version=99');db.close();const before=readFileSync(path);await assert.rejects(f.open());assert.deepEqual(readFileSync(path),before);const inspection=new DatabaseSync(path);assert.equal(inspection.prepare('PRAGMA user_version').get()?.user_version,99);inspection.close();
});
test('an existing unprotected directory is refused without changing its ownership or permissions',async t=>{
 const f=await fixture(t);mkdirSync(f.directory,{mode:0o755});await assert.rejects(f.open());
});
test('custody retains a finite history quota instead of silently evicting unresolved credentials',async t=>{
 const f=await fixture(t),vault=await f.open();for(let count=0;count<128;count++)vault.begin(target());assert.throws(()=>vault.begin(target()));
});
test('POSIX metadata reference cases cover root, journal, alias and ownership decisions on this host',()=>{
 const root:PosixCustodyMetadata={name:'',kind:'directory',uid:1000,mode:0o40700},file:PosixCustodyMetadata={name:'credentials.sqlite',kind:'file',uid:1000,mode:0o100600},journal={...file,name:'credentials.sqlite-journal'};
 assert.equal(privatePosixCustody(1000,root,[file,journal]),true);
 for(const entry of [{...journal,kind:'link' as const},{...journal,kind:'directory' as const},{...journal,uid:1001},{...journal,mode:0o100644},{...journal,name:'credentials.sqlite-wal'},{...journal,name:'unexpected'}])assert.equal(privatePosixCustody(1000,root,[file,entry]),false);
 assert.equal(privatePosixCustody(1000,{...root,mode:0o40750},[file]),false);assert.equal(privatePosixCustody(1000,root,[file,file]),false);assert.equal(privatePosixCustody(1000,root,[file,journal,{...file,name:'third'}]),false);
});
test('foreign WAL-mode database is refused before writable mode changes or schema adoption',async t=>{
 const f=await fixture(t),vault=await f.open();vault.close();const path=join(f.directory,'credentials.sqlite');unlinkSync(path);if(existsSync(path+'-journal'))unlinkSync(path+'-journal');
 const foreign=new DatabaseSync(path);foreign.exec("PRAGMA journal_mode=WAL; CREATE TABLE foreign_data(value TEXT); INSERT INTO foreign_data VALUES('retain-fixture'); PRAGMA user_version=1");foreign.close();
 const before=readFileSync(path);await assert.rejects(f.open());assert.deepEqual(readFileSync(path),before);
});
test('unexpected trigger, view and manual index are rejected without changing the credential database',async t=>{
 const f=await fixture(t),vault=await f.open();vault.close();const path=join(f.directory,'credentials.sqlite');
 for(const [name,sql] of [['TRIGGER','CREATE TRIGGER unexpected BEFORE UPDATE ON registration_credentials BEGIN SELECT RAISE(IGNORE); END'],['VIEW','CREATE VIEW unexpected AS SELECT data FROM registration_credentials'],['INDEX','CREATE INDEX unexpected ON registration_credentials(data)']] as const){
  const writer=new DatabaseSync(path);writer.exec(sql);writer.close();const before=readFileSync(path);await assert.rejects(f.open());assert.deepEqual(readFileSync(path),before);const cleanup=new DatabaseSync(path);cleanup.exec('DROP '+name+' unexpected');cleanup.close();
 }
 const reopened=await f.open();reopened.close();
});
test('owned process interruption retains a private hot journal for explicit stopped recovery',async t=>{
 const f=await fixture(t),vault=await f.open(),binding=target();vault.begin(binding);vault.capture(binding,{id:randomUUID(),clientId:binding.clientId,registrationAccessToken:token});vault.close();const path=join(f.directory,'credentials.sqlite');
 const script="import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA cache_size=4; PRAGMA cache_spill=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');const put=db.prepare('INSERT INTO registration_credentials(enrollment_id,client_id,data) VALUES(?,?,?)');for(let i=0;i<48;i++)put.run('owned-crash-'+i,'owned-crash-client-'+i,'synthetic-journal-fixture'.repeat(300));process.stdout.write('TRANSACTION_OPEN\\n');setInterval(()=>{},1000);";
 const child=spawn(process.execPath,['--max-old-space-size=64','--input-type=module','-e',script,path],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 const closed=new Promise<void>(resolve=>{child.once('close',()=>resolve());});let output='';child.stderr.resume();
 try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Owned crash fixture readiness deadline')),10000);child.once('error',()=>{clearTimeout(timer);reject(Error('Owned crash fixture spawn failed'));});child.stdout.on('data',part=>{output+=String(part);if(output.includes('TRANSACTION_OPEN')){clearTimeout(timer);resolve();}});});}
 finally{child.kill();await closed;}
 const journal=path+'-journal';assert.equal(existsSync(journal),true);assert.notEqual(readFileSync(journal).subarray(0,8).toString('hex'),'0000000000000000');
 const beforeDb=readFileSync(path),beforeJournal=readFileSync(journal);await assert.rejects(f.open());assert.deepEqual(readFileSync(path),beforeDb);assert.deepEqual(readFileSync(journal),beforeJournal);
 // Explicit stopped-fixture recovery uses ordinary SQLite after preserving the
 // interruption evidence. This is not automatic or Linux/power-loss acceptance.
 const recovered=new DatabaseSync(path);assert.equal(recovered.prepare('SELECT COUNT(*) AS n FROM registration_credentials').get()?.n,1);recovered.close();
 const reopened=await f.open();assert.equal(reopened.read(binding.enrollmentId).registrationToken,token);
 t.diagnostic(JSON.stringify({scope:'Owned synthetic process interruption and stopped SQLite recovery',childHeapMiB:64,childExited:true,databasePreserved:true,journalPreserved:true,journalSha256:createHash('sha256').update(beforeJournal).digest('hex'),recoveredRows:1}));
});
