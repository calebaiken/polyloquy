// Faults in a new, private Keycloak fixture only. The agency workers never see
// the bootstrap credentials and the parent does not use a provider admin to
// repair missing registration credentials.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Store } from '../../dist/server/storage.js';
import { bootstrapOwner, enrollOperatorDevice } from '../../dist/server/security.js';
import { prepareTestCreator, requireLab } from './enrollment-lab.mjs';
import { cases } from './registration-worker.mjs';

const created = [['token', 200], ['create', 201]];
const updated = [...created, ['read', 200], ['enforce', 200]];
const expected = {
  issue: [[503, 503, 503], [...created, ...updated, ...updated]],
  recover: [cases.flatMap(() => [200, 409, 200]), [['read', 200], ['remove', 204]]],
  control: [[200, 200, 409, 200], [...updated, ['read', 200]]],
};
export function verifyWorker(phase, result, check) {
  check(Object.hasOwn(expected, phase) && result.phase === phase &&
    Number.isSafeInteger(result.pid) && result.pid > 0 &&
    isDeepStrictEqual(Object.keys(result).sort(), ['codes', 'phase', 'pid', 'provider']) &&
    isDeepStrictEqual([result.codes, result.provider], expected[phase]), 'Unexpected registration operation trace');
}

function launch(phase, folder, input, check) {
  const worker = fileURLToPath(new URL('./registration-worker.mjs', import.meta.url));
  const { SystemRoot } = process.env;
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--v8-pool-size=1', worker], {
    cwd: folder, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 60000,
    env: { SystemRoot, WINDIR: SystemRoot, TEMP: folder, TMP: folder, PATH: join(SystemRoot, 'System32') },
    input: JSON.stringify({ ...input, phase }), encoding: 'utf8', maxBuffer: 16384,
  });
  const receipt = JSON.parse(result.stdout || '{}');
  const error = ['binding', 'open', 'session', ...cases, 'orphan', 'control', 'closed'].find(s => s === receipt.failed);
  check(result.status === 0 && result.pid === receipt.pid, 'Registration worker failed: ' + phase + '/' + (error ?? 'process'));
  verifyWorker(phase, receipt, check);
  return receipt;
}

function records(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT data FROM security_enrollments ORDER BY rowid').all().map(row => JSON.parse(row.data));
  } finally { db.close(); }
}

// Use independent PostgreSQL reads before and after recovery. Check exact
// provider IDs too, so replacing a client with the same name cannot pass.
function providerRows(cluster, realm, grants, check) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const rows = cluster.sql(cluster.source,
    "SELECT c.client_id,c.id,c.enabled FROM public.client c JOIN public.realm r ON c.realm_id=r.id " +
    "WHERE r.name='" + realm + "' AND c.client_id LIKE 'polyloquy-device-%' ORDER BY c.client_id;");
  const found = new Map();
  for (const line of rows.split('\n')) {
    const [client, id, enabled] = line.trim().split('|');
    check(client.startsWith('polyloquy-device-') && uuid.test(client.slice('polyloquy-device-'.length)) &&
      uuid.test(id) && enabled === 't' && !found.has(client), 'Unexpected registration identity');
    found.set(client, id);
  }
  const ids = grants.map(({ clientId }) => found.get(clientId) ?? null);
  check(found.size === ids.filter(Boolean).length && new Set(found.values()).size === found.size,
    'Extra provider registration');
  return ids;
}

export async function verifyRegistrationFaults(config) {
  requireLab(config);
  const { cluster, issuer, realm, ownerId, clientId, clientInternalId, redirect, check, apiClientId, apiSecret } = config;
  const { credentials: creator, evidence } = await prepareTestCreator(config);
  const auth = await config.authorization();
  const token = await config.exchange(auth);
  check(token.status === 200, 'Owner authentication failed');
  const dbPath = join(cluster.folder, 'agency', 'agency.sqlite');
  mkdirSync(join(cluster.folder, 'agency'));
  const store = new Store(dbPath);
  let identity;
  try {
    identity = bootstrapOwner(store, { issuer, subject: ownerId });
    enrollOperatorDevice(store, { clientId, idpClientId: clientInternalId, label: 'Registration fault fixture' });
  } finally { store.close(); }
  const intents = [...cases, 'control'].map(label =>
    ({ requestKey: randomUUID(), platform: 'windows', redirectUri: redirect, label }));
  const input = { issuer, realm, ownerId, clientInternalId, redirect, creator, intents,
    oidc: { issuer, audience: apiClientId, introspectionClientId: apiClientId, introspectionSecret: apiSecret },
    session: { authorization: 'Bearer ' + token.json().access_token, 'x-polyloquy-agency': identity.id,
      'x-polyloquy-epoch': identity.epoch, 'x-polyloquy-workspace': identity.workspaceId } };
  const owner = { clientId };
  const issue = launch('issue', cluster.folder, input, check);
  const uncertain = records(dbPath);
  check(isDeepStrictEqual(uncertain.map(r => r.label), cases) && uncertain.every((row, i) =>
    row.state === 'uncertain' && row.createOutstanding === false && !row.idpClientId &&
    row.requestKey === intents[i].requestKey), 'Ambiguous registration was published or lost');
  const before = providerRows(cluster, realm, [owner, ...uncertain], check);
  check(before[0] === clientInternalId && before.every(Boolean), 'Missing committed provider write');
  // Profile state is read independently of the discarded HTTP responses.
  await config.renewAdmin();
  const flags = [];
  for (const id of before.slice(1)) {
    const profile = await config.admin('realms/' + realm + '/clients/' + id);
    flags.push(profile.attributes['backchannel.logout.revoke.offline.tokens']);
  }
  check(isDeepStrictEqual(flags, ['false', 'true', 'true']), 'Provider updates did not commit as expected');
  const recover = launch('recover', cluster.folder, input, check);
  const retired = records(dbPath);
  check(retired.length === cases.length && retired.every((row, i) =>
    row.id === uncertain[i].id && row.state === 'retired' && !Object.hasOwn(row, 'secretHash')),
  'Restart did not preserve and retire the original reservations');
  const after = providerRows(cluster, realm, [owner, ...retired], check);
  check(isDeepStrictEqual(after, [...before.slice(0, 3), null]), 'Orphan removal not independently confirmed');
  const control = launch('control', cluster.folder, input, check);
  const final = records(dbPath);
  const ids = providerRows(cluster, realm, [owner, ...final], check);
  check(final.length === 4 && final[3].state === 'retired' && final[3].idpClientId &&
    isDeepStrictEqual(ids, [...after, final[3].idpClientId]), 'Fresh invitation failed');
  check(new Set([issue.pid, recover.pid, control.pid]).size === 3, 'Agency process identity repeated');
  return { evidence, workers: [issue, recover, control], before, flags, after, ids };
}
