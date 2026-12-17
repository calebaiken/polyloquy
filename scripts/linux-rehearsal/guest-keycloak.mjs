// Run only on a fresh networkless Linux lab. No imported realm or owner credentials.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { identityForms } from '../support/identity-forms.mjs';
import { verifyIdentityRestore } from '../support/identity-restore.mjs';
import { apiClientId } from '../keycloak-profile.mjs';

const root = '/run/pqlive', control = root + '/operator';
const folder = '/var/lib/pqlive';
const source = 'pqoriginal', target = 'pqrecovery';
const config = { version: 1, bin: '/usr/lib/postgresql/18/bin', port: 15432,
  user: 'pqidentity', passfile: control + '/pgpass' };
const base = 'https://127.0.0.1:18181';
const realm = 'polyloquy-e1-' + randomUUID(), clientId = 'polyloquy-device-' + randomUUID();
const issuer = base + '/realms/' + realm, redirect = 'http://127.0.0.1:18282/callback';
const report = { checks: [] };
function check(ok, reason) {
  if (!ok) { const error = new Error(reason); error.safe = reason; throw error; }
}
function permissionGuard() {
  check(process.platform === 'linux' && process.cwd() === '/opt/pqlive' &&
    userInfo().username === 'polyloquy' && process.env.NODE_EXTRA_CA_CERTS === root + '/issuer.crt' &&
    !process.env.NODE_TLS_REJECT_UNAUTHORIZED && readdirSync('/sys/class/net').join() === 'lo',
  'Wrong local test context');
  const file = root + '/guest', stat = lstatSync(file);
  check(stat.uid === 0 && stat.isFile() && (stat.mode & 0o777) === 0o444 &&
    readFileSync(file, 'utf8').trim() === 'PQ-DISPOSABLE-1215', 'Missing guest attestation');
}
function sql(database, input) {
  check([source, target].includes(database), 'Unexpected PostgreSQL database');
  return execFileSync(config.bin + '/psql', ['-X', '-w', '-Atq', '-v', 'ON_ERROR_STOP=1', database],
    { env: { PGHOST: '127.0.0.1', PGPORT: '15432', PGUSER: config.user, PGPASSFILE: config.passfile,
      PGCONNECT_TIMEOUT: '5', PGSSLMODE: 'disable', PGGSSENCMODE: 'disable' }, input: input + '\n',
      stdio: ['pipe', 'pipe', 'pipe'], timeout: 90000, encoding: 'utf8' }).trim();
}
async function waitFor(marker, limit) {
  const start = performance.now();
  while (!existsSync(root + '/' + marker)) {
    check(performance.now() - start < limit, 'Provider state timed out');
    await delay(1000);
  }
}
let stage = 0;
async function caseOf(name, exercise) {
  const sequence = ++stage;
  console.log('PQ-LIVE-CHECK', sequence);
  const details = await exercise();
  report.checks.push({ name, details });
  console.log('PQ-LIVE-PASS', sequence);
}
async function run() {
  permissionGuard();
  const credentials = JSON.parse(readFileSync(control + '/bootstrap.json', 'utf8'));
  const driver = identityForms({ base, issuer, realm, redirect, clientId, credentials, report, check, requestMs: 90000 });
  const ready = async database => {
    await waitFor(database, 1800000);
    const discovery = await driver.request(base + '/realms/master/.well-known/openid-configuration');
    check(discovery.status === 200 && discovery.json().issuer === base + '/realms/master', 'Issuer discovery failed');
    check(sql(database, "SELECT current_setting('server_version_num')='180007' AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=current_user;") === 't',
      'Wrong PostgreSQL version or role privileges');
  };
  const cluster = { folder, config, source, target, sql, emulated: true, secrets: control,
    async stopIdentity() {
      writeFileSync(control + '/stop', '', { flag: 'wx' });
      await waitFor('stopped', 180000);
      check(sql(source, "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid();") === '0',
        'Original issuer connection still present');
    },
    async startIdentity(database) {
      check(database === target && existsSync(root + '/stopped'), 'Out of order issuer restart');
      writeFileSync(control + '/restore', '', { flag: 'wx' });
      await ready(target);
    } };
  await ready(source);
  await caseOf('Keycloak version and owner realm policy', driver.provision);
  const { ownerId, clientInternalId, apiSecret, admin, renewAdmin, authorization, exchange, request, formPost } = driver;
  const recoveryWork = existsSync('/run/pqmedia/recovery-work.mjs') ? await import('../support/recovery-work.mjs') : undefined;
  if (recoveryWork) report.recoveryScenario = 'interrupted-inbox';
  const service = existsSync('/run/pqmedia/recovery-service.mjs')
    ? (await import('./recovery-service.mjs')).recoveryService({ control, waitFor, issuer, realm, ownerId,
        admin, apiSecret, check, report }) : undefined;
  check(sql(source, "SELECT count(*) FROM public.realm WHERE name='" + realm + "';") === '1' &&
    sql(target, "SELECT count(*) FROM pg_tables WHERE schemaname='public';") === '0', 'Wrong original database');
  await verifyIdentityRestore({ cluster, issuer, realm, ownerId, clientId, clientInternalId, apiSecret, apiClientId,
    redirect, check, caseOf, admin, renewAdmin, authorization, exchange, request, formPost, recoveryWork, service });
  check(stage === 6, 'Incomplete recovery sequence');
  const receipt = JSON.stringify(report);
  writeFileSync(folder + '/receipt.json', receipt, { flag: 'wx', mode: 0o600 });
  console.log('PQ-LIVE-VERIFIED', createHash('sha256').update(receipt).digest('hex'));
}

run().catch(error => {
  // Never log exception bodies, launch arguments or provider replies.
  console.error('PQ-LIVE-FAILED', stage, error.safe ?? 'Operation failed');
  process.exitCode = 1;
});
