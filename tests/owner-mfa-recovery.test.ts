import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readOwnerRecoveryIntent, recoverOwnerMfa } from '../server/owner-recovery.js';
import { agencyIdentity, bootstrapOwner, enrollOperatorDevice, type AgencyIdentity } from '../server/security.js';
import { installationSlots } from '../server/enrollment-state.js';
import { Store } from '../server/storage.js';
import { activationFixture } from './enrollment-activation.fixture.js';

const eventType = 'security.owner_mfa_recovery';
const intentFor = (identity: AgencyIdentity) => ({
  expectedAgencyId: identity.id, expectedAccountId: identity.accountId, expectedEpoch: identity.epoch, confirmRevokeAll: true as const,
});
const rows = (store:Store) => store.db.prepare('SELECT id,data FROM events WHERE type=? ORDER BY id').all(eventType);
function scratch(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function operator(dataDir:string,inputFile:string) {
  return spawnSync(process.execPath, ['--max-old-space-size=96','--import','tsx','server/operator.ts','recover-owner-mfa',inputFile], {
    cwd:fileURLToPath(new URL('../',import.meta.url)), env:{...process.env,FORUM_DATA_DIR:dataDir,GOMAXPROCS:'2'},
    encoding:'utf8', windowsHide:true, timeout:30_000, maxBuffer:65536,
  });
}

test('recovery fences signed sessions and outstanding invitations without rebinding the owner', async t => {
  const f=await activationFixture(t),other=enrollOperatorDevice(f.store,{clientId:'polyloquy-device-'+randomUUID(),label:'Second installation'});
  const invitation=await f.invite(),otherBearer='Bearer '+await f.token({azp:other.clientId});
  const oldPrincipal=await f.security.authenticate(otherBearer);
  assert.ok(f.security.canDeliver(oldPrincipal));
  const intent=intentFor(f.identity);
  const receipt=recoverOwnerMfa(f.store,intent);
  assert.equal(receipt.previousEpoch,f.identity.epoch);
  assert.notEqual(receipt.epoch,f.identity.epoch);
  assert.deepEqual(agencyIdentity(f.store),{...f.identity,epoch:receipt.epoch});
  assert.equal(receipt.bindingSha256,createHash('sha256').update(JSON.stringify([f.identity.issuer,f.identity.subject])).digest('hex'));
  assert.equal(receipt.revokedDevices,2); assert.equal(receipt.retiredEnrollments,1);
  assert.deepEqual(installationSlots(f.store),{active:0,pending:0});
  assert.equal(f.record(invitation.ready.id).state,'retired');
  assert.equal(f.record(invitation.ready.id).secretHash,undefined);
  assert.equal(f.security.canDeliver(oldPrincipal),false);
  await assert.rejects(f.security.authenticate(otherBearer));
  await assert.rejects(f.security.authenticate(invitation.owner));
  await assert.rejects(f.claimer.claim(invitation.authorization,f.headers,invitation.claim));
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM security_cleanup').get()?.n,2);
  const {auditEventId,...data}=receipt;
  const audit=rows(f.store); assert.equal(audit.length,1); assert.equal(audit[0]?.id,auditEventId);
  assert.deepEqual(JSON.parse(String(audit[0]?.data)),data);
  for(const secret of [invitation.claim.ticket,otherBearer,f.identity.issuer,f.identity.subject]) assert.ok(!String(audit[0]?.data).includes(secret));
  assert.deepEqual(recoverOwnerMfa(f.store,intent),receipt);
  enrollOperatorDevice(f.store,{clientId:'polyloquy-device-'+randomUUID(),label:'Replacement installation'});
  assert.throws(()=>recoverOwnerMfa(f.store,intent));
  assert.equal(rows(f.store).length,1); assert.equal(installationSlots(f.store).active,1);
});

test('failed audit append rolls back epoch, invitations, grants and cleanup together',async t=>{
  const f=await activationFixture(t),invitation=await f.invite();
  f.store.db.exec("CREATE TRIGGER fail_test_recovery BEFORE INSERT ON events WHEN NEW.type='security.owner_mfa_recovery' BEGIN SELECT RAISE(ABORT,'simulated write failure'); END");
  assert.throws(()=>recoverOwnerMfa(f.store,intentFor(f.identity)));
  assert.deepEqual(agencyIdentity(f.store),f.identity); assert.deepEqual(installationSlots(f.store),{active:1,pending:1});
  assert.equal(f.record(invitation.ready.id).state,'ready'); assert.equal(rows(f.store).length,0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM security_cleanup').get()?.n,0);
  assert.equal((await f.security.authenticate(invitation.owner)).deviceId,f.device.id);
});

test('stopped-server operator checks target and lock, preserves audit against SQL changes, and safely replays',t=>{
  const root=scratch(t),path=join(root,'forum.sqlite'),intentFile=join(root,'intent.json');
  const db=new Store(path),identity=bootstrapOwner(db,{issuer:'https://isolated.invalid/realms/test',subject:'fixture-owner'});
  const intent=intentFor(identity); writeFileSync(intentFile,JSON.stringify(intent));
  assert.equal(operator(root,intentFile).status,1);
  assert.deepEqual(agencyIdentity(db),identity); assert.deepEqual(rows(db),[]);db.close();
  const before=readFileSync(path);
  for(const field of ['expectedAgencyId','expectedAccountId','expectedEpoch']) {
    writeFileSync(intentFile,JSON.stringify({...intent,[field]:randomUUID()}));
    assert.equal(operator(root,intentFile).status,1);assert.deepEqual(readFileSync(path),before);
  }
  const missing=join(root,'absent');
  assert.equal(operator(missing,intentFile).status,1); assert.ok(!existsSync(missing));
  writeFileSync(intentFile,JSON.stringify(intent));
  const done=operator(root,intentFile);assert.equal(done.status,0,done.stderr);
  const receipt=JSON.parse(done.stdout); assert.ok(Number.isSafeInteger(receipt.auditEventId));
  const repeated=operator(root,intentFile);assert.equal(repeated.status,0,repeated.stderr);assert.deepEqual(JSON.parse(repeated.stdout),receipt);
  const reopened=new Store(path);
  try {
    const id=receipt.auditEventId;
    const ordinary=reopened.event('test.ordinary',{}).id;
    const mutations=[
      ()=>reopened.db.prepare('DELETE FROM events WHERE id=?').run(id),
      ()=>reopened.db.prepare("UPDATE events SET data='{}' WHERE id=?").run(id),
      ()=>reopened.db.prepare("INSERT OR REPLACE INTO events(id,type,data,created_at) VALUES(?,'test.ordinary','{}','now')").run(id),
      ()=>reopened.db.prepare('UPDATE OR REPLACE events SET id=? WHERE id=?').run(id,ordinary),
    ];
    for(const mutate of mutations) assert.throws(mutate,/append-only/);
    assert.equal(rows(reopened)[0]?.id,id);
    assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM events WHERE id=?').get(ordinary)?.n,1);
  } finally {reopened.close();}
  assert.ok(!readdirSync(root).some(n=>n.endsWith('.lock')));
});

test('operator rejects ambiguous and oversized recovery intent',t=>{
  const file=join(scratch(t),'intent.json');
  const id=randomUUID(),fields={expectedAgencyId:id,expectedAccountId:id,expectedEpoch:id,confirmRevokeAll:true};
  for(const text of [JSON.stringify({...fields,additional:true}),JSON.stringify({...fields,confirmRevokeAll:false}),
    JSON.stringify(fields).replace('{','{"expectedEpoch":"'+id+'",'),
    JSON.stringify(fields).replace('{','{"expected\\u0045poch":"'+id+'",'),' '.repeat(65537)]) {
    writeFileSync(file,text); assert.throws(()=>readOwnerRecoveryIntent(file));
  }
});
