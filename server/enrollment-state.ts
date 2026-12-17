// Durable local enrollment state shared by normal and stopped-operator paths.
// No IdP calls, token proof, credential loading or API authority lives here.
import {z} from 'zod';
import {DomainError,Store} from './storage.js';
import type {DeviceGrant} from './security.js';

export const enrollmentLifetimeMs=600000;
export const enrollmentRecordSchema=z.object({
 id:z.uuid(),requestKey:z.string().min(8).max(100),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),
 clientId:z.string().regex(/^polyloquy-device-[A-Za-z0-9_-]{16,80}$/),deviceId:z.uuid(),actorDeviceId:z.uuid(),label:z.string().min(1).max(80),
 platform:z.enum(['windows','ios']),redirectUri:z.string().max(512),
 agencyId:z.uuid(),epoch:z.uuid(),accountId:z.uuid(),workspaceId:z.uuid(),issuer:z.string(),ownerSubject:z.string().min(1).max(256),
 state:z.enum(['reserved','provisioning','ready','uncertain','retired','consumed']),
 createOutstanding:z.boolean().optional(),
 claimAttempts:z.number().int().min(0).max(8).optional(),consumedAt:z.number().int().nonnegative().optional(),
 createdAt:z.number().int().nonnegative(),expiresAt:z.number().int().nonnegative(),
 secretHash:z.string().regex(/^[a-f0-9]{64}$/).optional(),idpClientId:z.uuid().optional(),profileHash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
 reason:z.enum(['operator_retired','actor_revoked','provision_outcome_uncertain','secret_lost','expired','epoch_changed']).optional(),
}).strict();
export type EnrollmentRecord=z.infer<typeof enrollmentRecordSchema>;

export function validateEnrollmentRedirect(platform:'windows'|'ios',raw:string){
 if(platform!=='windows'&&platform!=='ios')throw new DomainError(400,'Unsupported installation platform');
 if(platform==='ios'){
  if(raw!=='app.polyloquy:/callback')throw new DomainError(400,'Invalid installation callback');
  return raw;
 }
 let url:URL;try{url=new URL(raw);}catch{throw new DomainError(400,'Invalid installation callback');}
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||Number(url.port)<1024||Number(url.port)>65535||url.pathname!=='/callback'||url.username||url.password||url.search||url.hash||raw!==url.href||/[?#]/.test(raw))throw new DomainError(400,'Invalid installation callback');
 return raw;
}
// The offline report and live admission check must include the same legacy rows.
export const outstandingCreatePredicate = "json_extract(data,'$.createOutstanding')=1 OR (json_type(data,'$.createOutstanding') IS NULL AND json_extract(data,'$.state') IN ('provisioning','uncertain'))";

export function readEnrollment(store:Pick<Store,'db'>,id:string):EnrollmentRecord{
 const row=store.db.prepare('SELECT id,request_key,client_id,data FROM security_enrollments WHERE id=?').get(id);
 if(!row)throw new DomainError(404,'Enrollment not found');
 const record=enrollmentRecordSchema.parse(JSON.parse(String(row.data)));
 if(record.id!==row.id||record.clientId!==row.client_id||record.requestKey!==row.request_key||record.expiresAt-record.createdAt!==enrollmentLifetimeMs)throw new DomainError(409,'Enrollment record is inconsistent');
 validateEnrollmentRedirect(record.platform,record.redirectUri);return record;
}
export function installationSlots(store:Store){
 const active=Number(store.db.prepare("SELECT COUNT(*) AS n FROM security_devices WHERE json_extract(data,'$.state')='active'").get()?.n);
 const pending=Number(store.db.prepare("SELECT COUNT(*) AS n FROM security_enrollments WHERE json_extract(data,'$.state') IN ('reserved','provisioning','ready','uncertain')").get()?.n);
 return {active,pending};
}
/** A consumed row and its own admitted grant deliberately share an identity.
 * Every other row is an immutable tombstone, even after retirement/cleanup. */
export function assertEnrollmentIdentityUnused(store:Store,clientId:string,idpClientId?:string,grant?:DeviceGrant){
 const rows=store.db.prepare("SELECT id FROM security_enrollments WHERE client_id=? OR json_extract(data,'$.idpClientId')=?").all(clientId,idpClientId??null);
 for(const row of rows){
  const record=readEnrollment(store,String(row.id));
  if(!grant||record.state!=='consumed'||record.deviceId!==grant.id||record.clientId!==grant.clientId||!record.idpClientId||record.idpClientId!==idpClientId||grant.idpClientId!==idpClientId||record.epoch!==grant.epoch)throw new DomainError(409,'Installation identity has already been reserved or used');
 }
}
/** Caller includes this in the same transaction as revocation/recovery. Keep
 * target IDs and unresolved create facts; retirement does not prove IdP cleanup.
 * Store delivers events only after commit, when delivery caches may be erased. */
export function retireUnconsumedEnrollments(store:Store,reason:'actor_revoked'|'epoch_changed',actorDeviceId?:string){
 return store.tx(()=>{
  const rows=actorDeviceId===undefined
   ?store.db.prepare("SELECT id FROM security_enrollments WHERE json_extract(data,'$.state') IN ('reserved','provisioning','ready','uncertain')").all()
   :store.db.prepare("SELECT id FROM security_enrollments WHERE json_extract(data,'$.state') IN ('reserved','provisioning','ready','uncertain') AND json_extract(data,'$.actorDeviceId')=?").all(actorDeviceId);
  for(const row of rows){
   const record=readEnrollment(store,String(row.id));record.state='retired';record.reason=reason;delete record.secretHash;
   store.db.prepare('UPDATE security_enrollments SET data=? WHERE id=?').run(JSON.stringify(record),record.id);
   store.event('security.enrollment_retired',{enrollmentId:record.id,reason,actorDeviceId:record.actorDeviceId});
  }
  return rows.length;
 });
}
