import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { installationSlots } from './enrollment-state.js';
import { agencyIdentitySchema, resetSecurityEpoch } from './security.js';
import { CURRENT_SCHEMA_VERSION, DomainError, Store } from './storage.js';

const eventType = 'security.owner_mfa_recovery';
const intentSchema = z.strictObject({
  expectedAgencyId: z.uuid(), expectedAccountId: z.uuid(), expectedEpoch: z.uuid(), confirmRevokeAll: z.literal(true),
});
const receiptSchema = z.strictObject({
  actor: z.literal('local_operator'), agencyId: z.uuid(), accountId: z.uuid(), workspaceId: z.uuid(),
  previousEpoch: z.uuid(), epoch: z.uuid(), bindingSha256: z.string().regex(/^[0-9a-f]{64}$/),
  revokedDevices: z.number().int().nonnegative(), retiredEnrollments: z.number().int().nonnegative(),
  activeDevices: z.literal(0), pendingEnrollments: z.literal(0),
});
type RecoveryIntent = z.infer<typeof intentSchema>;

export function readOwnerRecoveryIntent(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const max = 64 * 1024;
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('Expected a bounded regular intent file');
    const bytes = Buffer.alloc(max + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(fd, bytes, length, bytes.length - length, null);
      if (n === 0) break;
      length += n;
    }
    if (length > max) throw new Error('Oversized recovery intent');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    const intent = intentSchema.parse(JSON.parse(text));
    // This flat schema accepts exactly four scalar fields. JSON.parse otherwise discards duplicate keys.
    if (text.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '').match(/:/g)?.length !== 4) throw new Error('Ambiguous recovery intent');
    return intent;
  } finally { closeSync(fd); }
}

function refused(): never { throw new DomainError(409, 'The recovery intent does not match the current owner or agency state'); }

export function inspectOwnerRecovery(db: DatabaseSync, raw: RecoveryIntent) {
  const intent = intentSchema.parse(raw);
  const migrations = db.prepare(`SELECT version FROM migrations ORDER BY version LIMIT ${CURRENT_SCHEMA_VERSION + 1}`).all();
  if (migrations.length !== CURRENT_SCHEMA_VERSION || migrations.some((r, i) => r.version !== i + 1)) refused();
  const key = 'agency-security-v1';
  const row = db.prepare('SELECT data FROM settings WHERE id=?').get(key);
  if (typeof row?.data !== 'string') refused();
  const record = JSON.parse(row.data);
  const identity = agencyIdentitySchema.parse(record.identity);
  if (record.id !== key || identity.id !== intent.expectedAgencyId || identity.accountId !== intent.expectedAccountId) refused();
  const bindingSha256 = createHash('sha256').update(JSON.stringify([identity.issuer, identity.subject]), 'utf8').digest('hex');
  if (identity.epoch === intent.expectedEpoch) return { identity, bindingSha256 };
  const audit = db.prepare("SELECT id,data FROM events WHERE type=? AND json_extract(data,'$.previousEpoch')=? AND json_extract(data,'$.epoch')=? ORDER BY id DESC LIMIT 1")
    .get(eventType, intent.expectedEpoch, identity.epoch);
  if (typeof audit?.data !== 'string') refused();
  const prior = receiptSchema.parse(JSON.parse(audit.data));
  if (prior.agencyId !== identity.id || prior.accountId !== identity.accountId || prior.workspaceId !== identity.workspaceId || prior.bindingSha256 !== bindingSha256) refused();
  return { identity, bindingSha256, prior: { ...prior, auditEventId: Number(audit.id) } };
}

// Install persistent guards in the same transaction as the first recovery event. They also cover
// SQLite REPLACE, which can otherwise delete a conflicting row without running DELETE triggers.
function sealRecoveryEvents(db: DatabaseSync) {
  const existing = "EXISTS (SELECT 1 FROM events WHERE id=NEW.id AND type='security.owner_mfa_recovery')";
  const guards = [
    ['insert', 'INSERT', existing],
    ['update', 'UPDATE', `OLD.type='security.owner_mfa_recovery' OR NEW.type='security.owner_mfa_recovery' OR ${existing}`],
    ['delete', 'DELETE', "OLD.type='security.owner_mfa_recovery'"],
  ];
  for (const [name, operation, condition] of guards) {
    const trigger = 'owner_mfa_recovery_' + name;
    const sql = `CREATE TRIGGER ${trigger} BEFORE ${operation} ON events WHEN ${condition} BEGIN SELECT RAISE(ABORT,'Owner recovery audit is append-only'); END`;
    const row = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(trigger);
    if (!row) db.exec(sql);
    else if (row.sql !== sql) throw new DomainError(409, 'Recovery audit guard differs from its definition');
  }
}

/** Run inside the stopped-service operator's exclusive store. Provider logout and MFA
 * replacement are separate operations. This receipt attests only local agency state. */
export function recoverOwnerMfa(store: Store, raw: RecoveryIntent) {
  return store.tx(() => {
    const { identity, bindingSha256, prior } = inspectOwnerRecovery(store.db, raw);
    const before = installationSlots(store);
    sealRecoveryEvents(store.db);
    if (prior) {
      if (before.active || before.pending) refused();
      return prior;
    }
    const next = resetSecurityEpoch(store);
    const after = installationSlots(store);
    if (after.active || after.pending) refused();
    const receipt = receiptSchema.parse({
      actor: 'local_operator', agencyId: identity.id, workspaceId: identity.workspaceId, accountId: identity.accountId,
      previousEpoch: identity.epoch, epoch: next.epoch, bindingSha256,
      revokedDevices: before.active, retiredEnrollments: before.pending, activeDevices: after.active, pendingEnrollments: after.pending,
    });
    return { ...receipt, auditEventId: store.event(eventType, receipt).id };
  });
}
