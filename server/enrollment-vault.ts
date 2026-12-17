// Server administration credentials live in a separate protected database.
// This database grants no application authority and is never part of Store/API
// snapshots. OS access control, not application-made encryption, protects it.
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {mkdirSync,lstatSync,realpathSync,chmodSync,existsSync,opendirSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve,join,isAbsolute} from 'node:path';
import {z} from 'zod';
import {DomainError} from './storage.js';
import {enrollmentClientProfile} from './enrollment-profile.js';

const unavailable=()=>new DomainError(503,'Enrollment credential custody unavailable');
const applicationId=0x50514c56;
const tables={vault_binding:'CREATE TABLE vault_binding(id INTEGER PRIMARY KEY CHECK(id=1),issuer TEXT NOT NULL)',registration_credentials:'CREATE TABLE registration_credentials(enrollment_id TEXT PRIMARY KEY,client_id TEXT NOT NULL UNIQUE,data TEXT NOT NULL)'};
export interface PosixCustodyMetadata {name:string;kind:'file'|'directory'|'link'|'other';uid:number;mode:number}
/** Pure metadata decision only; open always obtains facts from the filesystem. */
export function privatePosixCustody(owner:number,root:PosixCustodyMetadata,entries:readonly PosixCustodyMetadata[]){
 return Number.isSafeInteger(owner)&&owner>=0&&root.kind==='directory'&&root.uid===owner&&(root.mode&0o7777)===0o700&&entries.length<=2&&new Set(entries.map(entry=>entry.name)).size===entries.length&&entries.every(entry=>['credentials.sqlite','credentials.sqlite-journal'].includes(entry.name)&&entry.kind==='file'&&entry.uid===owner&&(entry.mode&0o7777)===0o600);
}
export const registrationTargetSchema=z.object({issuer:z.string().min(1).max(512),enrollmentId:z.uuid(),deviceId:z.uuid(),clientId:z.string().regex(/^polyloquy-device-[A-Za-z0-9_-]{16,80}$/),platform:z.enum(['windows','ios']),redirectUri:z.string().max(512)}).strict();
export type RegistrationTarget=z.infer<typeof registrationTargetSchema>;
const tokenSchema=z.string().min(32).max(16384).regex(/^[A-Za-z0-9._~+/-]+=*$/);
const recordSchema=z.object({version:z.literal(1),target:registrationTargetSchema,phase:z.enum(['creating','captured','uncertain','cleanup_requested','delete_acknowledged']),registrationToken:tokenSchema.optional(),observedClientId:z.string().max(256).optional(),observedId:z.string().max(256).optional(),cleanupAttempts:z.number().int().min(0).max(3)}).strict();
export type RegistrationCredentialRecord=z.infer<typeof recordSchema>;
export interface RegistrationCustody {
 acquire():()=>void;
 begin(target:RegistrationTarget):void;
 capture(target:RegistrationTarget,raw:unknown):void;
 uncertain(target:RegistrationTarget):void;
 read(enrollmentId:string):RegistrationCredentialRecord;
 replaceSignature(enrollmentId:string,expected:string,replacement:string):void;
 requestCleanup(enrollmentId:string,expected:string):void;
 acknowledgeDelete(enrollmentId:string):void;
}
export function checkedRegistrationTarget(raw:unknown):RegistrationTarget {
 const target=registrationTargetSchema.parse(raw);enrollmentClientProfile(target);return Object.freeze(target);
}
export function registrationToken(raw:unknown):string{return tokenSchema.parse(raw);}
export function sameRegistrationTarget(a:RegistrationTarget,b:RegistrationTarget){return (Object.keys(a) as (keyof RegistrationTarget)[]).every(key=>a[key]===b[key]);}

// Input is a JSON path/created flag on stdin. No secret or path is interpolated
// into executable text. Only a newly created, empty directory can be changed.
const windowsPermissionScript=String.raw`
$ErrorActionPreference='Stop'
$spec=[Console]::In.ReadToEnd() | ConvertFrom-Json
$path=[IO.Path]::GetFullPath([string]$spec.path)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$item=Get-Item -LiteralPath $path -Force
if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid root'}
if($spec.created -eq $true){
 if(@(Get-ChildItem -LiteralPath $path -Force).Count -ne 0){throw 'Not empty'}
 $acl=Get-Acl -LiteralPath $path
 $acl.SetAccessRuleProtection($true,$false)
 foreach($rule in @($acl.Access)){$acl.RemoveAccessRuleSpecific($rule)}
 $acl.SetOwner($sid)
 foreach($identity in @($sid,$system)){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
 Set-Acl -LiteralPath $path -AclObject $acl
}
$files=@(Get-ChildItem -LiteralPath $path -Force | Select-Object -First 3)
if($files.Count -gt 2 -or @($files | Where-Object {$_.PSIsContainer -or $_.Name -notin @('credentials.sqlite','credentials.sqlite-journal') -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}).Count){throw 'Unexpected entry'}
foreach($entry in @($item)+$files){
 $acl=Get-Acl -LiteralPath $entry.FullName
 if($acl.Owner -is [Security.Principal.SecurityIdentifier]){$owner=$acl.Owner.Value}else{$owner=([Security.Principal.NTAccount]::new($acl.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value}
 if($owner -cne $sid.Value -or ($entry.PSIsContainer -and -not $acl.AreAccessRulesProtected)){throw 'Unprotected owner'}
 $ownerFull=$false
 foreach($rule in $acl.Access){
  $value=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
  if($rule.AccessControlType -ne 'Allow' -or $value -notin @($sid.Value,$system.Value)){throw 'Unexpected access'}
  if($value -eq $sid.Value -and ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl){$ownerFull=$true}
 }
 if(-not $ownerFull){throw 'Owner access missing'}
}
[Console]::Out.Write('PRIVATE_CREDENTIAL_DIRECTORY_VERIFIED')
`;
async function assertPrivateDirectory(directory:string,created:boolean){
 const root=lstatSync(directory),canonical=realpathSync(directory);if(!root.isDirectory()||root.isSymbolicLink()||(process.platform==='win32'?canonical.toLowerCase()!==directory.toLowerCase():canonical!==directory))throw unavailable();
 if(process.platform!=='win32'){
  const facts=(path:string,name:string):PosixCustodyMetadata=>{const value=lstatSync(path);return {name,kind:value.isSymbolicLink()?'link':value.isDirectory()?'directory':value.isFile()?'file':'other',uid:value.uid,mode:value.mode};};
  if(typeof process.geteuid!=='function'||!privatePosixCustody(process.geteuid(),facts(directory,''),custodyNames(directory).map(name=>facts(join(directory,name),name))))throw unavailable();
  return;
 }
 const systemRoot=process.env.SystemRoot;if(!systemRoot||!isAbsolute(systemRoot))throw unavailable();
 const executable=join(systemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 await new Promise<void>((accept,reject)=>{
  const child=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(windowsPermissionScript,'utf16le').toString('base64')],{windowsHide:true,env:{SystemRoot:systemRoot,WINDIR:systemRoot},stdio:['pipe','pipe','pipe']});
  let output='',size=0,failed=false;
  const timer=setTimeout(()=>{failed=true;child.kill();},5000);
  child.stdout.on('data',part=>{size+=part.length;if(size>4096){failed=true;child.kill();}else output+=part;});
  child.stderr.on('data',part=>{size+=part.length;if(size>4096){failed=true;child.kill();}});
  child.once('error',()=>{failed=true;});child.stdin.on('error',()=>{failed=true;});
  child.once('close',code=>{clearTimeout(timer);if(code===0&&!failed&&output==='PRIVATE_CREDENTIAL_DIRECTORY_VERIFIED')accept();else reject(unavailable());});
  child.stdin.end(JSON.stringify({path:directory,created}));
 });
}
/** Protect an operator-created empty directory before it receives private data. */
export async function protectNewOperatorDirectory(directory:string) {
 if (custodyNames(directory).length) throw unavailable();
 await assertPrivateDirectory(directory,true);
}
function custodyNames(directory:string){
 const handle=opendirSync(directory),names:string[]=[];
 try{for(let entry=handle.readSync();entry&&names.length<3;entry=handle.readSync())names.push(entry.name);}finally{handle.closeSync();}
 if(names.length>2||names.some(name=>!['credentials.sqlite','credentials.sqlite-journal'].includes(name)))throw unavailable();return names;
}

function inspectFiles(directory:string){
 for(const name of custodyNames(directory)){
  const entry=lstatSync(join(directory,name));
  if(!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>(name.endsWith('-journal')?5:4)*1024*1024)throw unavailable();
 }
 const path=join(directory,'credentials.sqlite'),existing=existsSync(path);
 if(existing){
  const file=lstatSync(path);if(!file.isFile()||file.isSymbolicLink())throw unavailable();
  const fd=openSync(path,'r'),header=Buffer.alloc(100);let bytes:number;try{bytes=readSync(fd,header,0,100,0);}finally{closeSync(fd);}
  if(bytes!==100||header.subarray(0,16).toString('binary')!=='SQLite format 3\0'||header.readUInt32BE(60)!==1||header.readUInt32BE(68)!==applicationId||header.readUInt16BE(16)!==4096||header[18]!==1||header[19]!==1)throw unavailable();
 }
 return {path,existing};
}

export class RegistrationCredentialVault implements RegistrationCustody {
 #db:DatabaseSync;#issuer:string;#closed=false;#leases=0;
 private constructor(db:DatabaseSync,issuer:string){this.#db=db;this.#issuer=issuer;Object.freeze(this);}
 static async open(options:{directory:string;issuer:string}){
  if(!isAbsolute(options.directory)||process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(options.directory)||options.issuer.length>512||!options.issuer)throw unavailable();
  const directory=resolve(options.directory);let created=false,db:DatabaseSync|undefined;
  try{
   try{mkdirSync(directory,{mode:0o700});created=true;}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   await assertPrivateDirectory(directory,created);
   const {path,existing}=inspectFiles(directory);
   if(existing){
    // Normal readonly preflight can report SQLITE_READONLY_ROLLBACK for a hot
    // journal. Refuse and retain it for stopped recovery; do not switch mode,
    // replay/remove the journal, or open immutable/query_only to bypass it.
    const inspection=new DatabaseSync(path,{readOnly:true});try{inspection.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF');RegistrationCredentialVault.#schema(inspection,options.issuer);}finally{inspection.close();}
   }else if(existsSync(path+'-journal'))throw unavailable();
   db=new DatabaseSync(path);if(!existing&&process.platform!=='win32')chmodSync(path,0o600);
   db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; BEGIN EXCLUSIVE');
   const version=Number(db.prepare('PRAGMA user_version').get()?.user_version);
   if(!existing&&version===0){
    if(Number(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table'").get()?.n)!==0)throw unavailable();
    db.exec(tables.vault_binding+'; '+tables.registration_credentials+'; PRAGMA user_version=1; PRAGMA application_id='+applicationId);
    db.prepare('INSERT INTO vault_binding(id,issuer) VALUES(1,?)').run(options.issuer);
   }else if(version!==1)throw unavailable();
   RegistrationCredentialVault.#schema(db,options.issuer);
   db.exec('COMMIT');
   db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA max_page_count=1024');
   if(Number(db.prepare('PRAGMA page_size').get()?.page_size)!==4096||Number(db.prepare('PRAGMA max_page_count').get()?.max_page_count)!==1024)throw unavailable();
   await assertPrivateDirectory(directory,false);
   return new RegistrationCredentialVault(db,options.issuer);
  }catch{try{db?.close();}catch{}throw unavailable();}
 }
 /** Offline diagnostics. Never create the directory, open writable, replay a hot
  * journal or return a credential, even when upstream identifiers are malformed. */
 static async inspect(directory: string, issuer: string) {
  let db: DatabaseSync | undefined;
  try {
   if (!isAbsolute(directory) || resolve(directory) !== directory ||
       (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(directory))) throw unavailable();
   await assertPrivateDirectory(directory, false);
   const {path, existing} = inspectFiles(directory);
   if (!existing) throw unavailable();
   db = new DatabaseSync(path, {readOnly: true});
   db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
   RegistrationCredentialVault.#schema(db, issuer);
   const vault = new RegistrationCredentialVault(db, issuer);
   const keys = db.prepare('SELECT enrollment_id FROM registration_credentials ORDER BY rowid LIMIT 129').all();
   if (keys.length > 128) throw unavailable();
   return keys.map(key => {
    const record = vault.read(String(key.enrollment_id));
    const {target, phase, observedId, observedClientId} = record;
    const matches = observedClientId === target.clientId && z.uuid().safeParse(observedId).success;
    const credential = !record.registrationToken ? 'not-captured' :
      matches ? 'present-unverified' : 'identity-mismatch';
    return {target, phase, credential, observedId: matches ? observedId : undefined};
   });
  } catch { throw unavailable(); }
  finally { db?.close(); }
 }
 static #schema(db:DatabaseSync,issuer:string){
  if(Number(db.prepare('PRAGMA user_version').get()?.user_version)!==1||Number(db.prepare('PRAGMA application_id').get()?.application_id)!==applicationId)throw unavailable();
  const rows=db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name LIMIT 5').all();
  if(rows.length!==4||rows.some(row=>{
   if(row.type==='table')return !Object.hasOwn(tables,String(row.name))||row.tbl_name!==row.name||row.sql!==tables[row.name as keyof typeof tables];
   return row.type!=='index'||!['sqlite_autoindex_registration_credentials_1','sqlite_autoindex_registration_credentials_2'].includes(String(row.name))||row.tbl_name!=='registration_credentials'||row.sql!==null;
  }))throw unavailable();
  if(db.prepare('SELECT issuer FROM vault_binding WHERE id=1').get()?.issuer!==issuer)throw unavailable();
 }
 #open(){if(this.#closed)throw unavailable();}
 acquire(){this.#open();if(this.#leases>=8)throw unavailable();this.#leases++;let released=false;return ()=>{if(!released){released=true;this.#leases--;}};}
 #put(record:RegistrationCredentialRecord){
  this.#open();recordSchema.parse(record);const data=JSON.stringify(record);if(Buffer.byteLength(data)>20000)throw unavailable();
  const changed=this.#db.prepare('UPDATE registration_credentials SET data=? WHERE enrollment_id=? AND client_id=?').run(data,record.target.enrollmentId,record.target.clientId);
  if(Number(changed.changes)!==1||this.#db.prepare('SELECT data FROM registration_credentials WHERE enrollment_id=?').get(record.target.enrollmentId)?.data!==data)throw unavailable();
 }
 begin(raw:RegistrationTarget){
  this.#open();const target=checkedRegistrationTarget(raw);if(target.issuer!==this.#issuer)throw unavailable();
  try{
   if(Number(this.#db.prepare('SELECT COUNT(*) AS n FROM registration_credentials').get()?.n)>=128)throw unavailable();
   const record:RegistrationCredentialRecord={version:1,target,phase:'creating',cleanupAttempts:0};
   this.#db.prepare('INSERT INTO registration_credentials(enrollment_id,client_id,data) VALUES(?,?,?)').run(target.enrollmentId,target.clientId,JSON.stringify(record));
  }catch{throw unavailable();}
 }
 read(enrollmentId:string):RegistrationCredentialRecord{
  this.#open();z.uuid().parse(enrollmentId);
  const row=this.#db.prepare('SELECT enrollment_id,client_id,data FROM registration_credentials WHERE enrollment_id=?').get(enrollmentId);if(!row)throw unavailable();
  const record=recordSchema.parse(JSON.parse(String(row.data)));
  if(record.target.enrollmentId!==row.enrollment_id||record.target.clientId!==row.client_id||record.target.issuer!==this.#issuer)throw unavailable();return record;
 }
 capture(target:RegistrationTarget,raw:unknown){
  const record=this.read(target.enrollmentId);if(!sameRegistrationTarget(record.target,target)||record.registrationToken||!['creating','uncertain'].includes(record.phase)||typeof raw!=='object'||raw===null||Array.isArray(raw))throw unavailable();
  const value=raw as Record<string,unknown>;
  record.registrationToken=registrationToken(value.registrationAccessToken);
  // Retain malformed/mismatched identifiers in private custody for operator
  // recovery; their presence never authorizes a profile or deletion.
  if(typeof value.id==='string'&&value.id.length<=256)record.observedId=value.id;
  if(typeof value.clientId==='string'&&value.clientId.length<=256)record.observedClientId=value.clientId;
  record.phase='captured';this.#put(record);
 }
 uncertain(target:RegistrationTarget){const record=this.read(target.enrollmentId);if(!sameRegistrationTarget(record.target,target))throw unavailable();if(record.phase!=='delete_acknowledged'){record.phase='uncertain';this.#put(record);}}
 replaceSignature(enrollmentId:string,expected:string,replacement:string){
  const record=this.read(enrollmentId),next=registrationToken(replacement);if(record.registrationToken!==expected&&record.registrationToken!==next)throw unavailable();record.registrationToken=next;this.#put(record);
 }
 requestCleanup(enrollmentId:string,expected:string){const record=this.read(enrollmentId);if(record.registrationToken!==expected||record.cleanupAttempts>=3||record.phase==='delete_acknowledged')throw unavailable();record.phase='cleanup_requested';record.cleanupAttempts++;this.#put(record);}
 acknowledgeDelete(enrollmentId:string){const record=this.read(enrollmentId);if(record.phase!=='cleanup_requested')throw unavailable();record.phase='delete_acknowledged';this.#put(record);}
 close(){if(this.#leases)throw unavailable();if(!this.#closed){this.#closed=true;this.#db.close();}}
}
