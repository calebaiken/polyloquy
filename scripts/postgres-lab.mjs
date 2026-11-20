// Read-only PostgreSQL evidence and refused-authority probes for the disposable Windows lab.
// Credentials are child environment values, never process arguments or report fields.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {warmPgEnvironment} from './native-warm-environment.mjs';

const ensure = (condition, message) => { if (!condition) throw Error(message); };
export function postgresLab(bootstrapPath) {
  ensure(process.platform === 'win32', 'This fixture requires Windows');
  const root = realpathSync(dirname(bootstrapPath));
  ensure(/^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(root.split(/[\\/]/).at(-1)), 'Not a disposable PostgreSQL fixture');
  const within = path => {
    const actual = realpathSync(path), tail = relative(root, actual);
    ensure(tail && !tail.startsWith('..') && !isAbsolute(tail), 'Fixture path escaped its private root');
    return actual;
  };
  const config = JSON.parse(readFileSync(within(bootstrapPath), 'utf8')).database;
  ensure(config?.mode === 'postgresql' && config.version === '18.6' && config.host === '127.0.0.1' && config.port === 15432 &&
    config.name === 'polyloquy_identity_lab' && config.username === 'polyloquy_identity' && config.applicationName === 'polyloquy-keycloak-lab', 'Unexpected PostgreSQL fixture binding');
  const executable = within(join(root, 'database/pgsql/bin/psql.exe'));
  const { password } = JSON.parse(readFileSync(within(join(root, 'postgres-credential.json')), 'utf8'));
  ensure(typeof password === 'string' && /^[a-f0-9]{64}$/.test(password), 'Malformed synthetic database credential');
  const env = warmPgEnvironment(root,Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('PG'))));
  Object.assign(env, { PGPASSWORD: password, PGCONNECT_TIMEOUT: '5', PGSSLMODE: 'disable', PGAPPNAME: 'polyloquy-postgres-verifier' });
  const args = ['-X', '-w', '-h', config.host, '-p', String(config.port), '-U', config.username, '-d', config.name, '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'];
  function execute(sql, overrides = {}) {
    return new Promise(resolve => {
      const child = execFile(executable, args, { env: { ...env, ...overrides }, timeout: 15000, maxBuffer: 131072, windowsHide: true }, (error, stdout, stderr) => {
        resolve({ ok: !error, code: error?.code, stdout: stdout.trim(), stderr });
      });
      child.stdin.on('error', () => {}); child.stdin.end(sql + '\n');
    });
  }
  async function query(sql, overrides) {
    const result = await execute(sql, overrides);
    ensure(result.ok, 'PostgreSQL readback failed; raw credential-bearing diagnostics suppressed');
    try { return JSON.parse(result.stdout); } catch { throw Error('Malformed PostgreSQL readback'); }
  }
  return {
    async ownerFactorMetadata(realm,ownerId,originalOtpId) {
      const id=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
      ensure([ownerId,originalOtpId].every(v=>typeof v==='string'&&id.test(v))&&typeof realm==='string'&&
        realm.startsWith('polyloquy-e1-')&&id.test(realm.slice('polyloquy-e1-'.length)),'Unbound owner factor observer');
      return query(`WITH r AS(SELECT id FROM public.realm WHERE name='${realm}'),o AS(
        SELECT id FROM public.user_entity WHERE realm_id IN(SELECT id FROM r) AND username='owner' AND enabled AND id='${ownerId}')
        SELECT json_build_object('realms',(SELECT count(*) FROM r),'owners',(SELECT count(*) FROM o),
          'originalOtp',(SELECT count(*) FROM public.credential WHERE user_id IN(SELECT id FROM o) AND type='otp' AND id='${originalOtpId}'),
          'otherOtp',(SELECT count(*) FROM public.credential WHERE user_id IN(SELECT id FROM o) AND type='otp' AND id<>'${originalOtpId}'),
          'passwords',(SELECT count(*) FROM public.credential WHERE user_id IN(SELECT id FROM o) AND type='password'))
        WHERE current_setting('transaction_read_only')='on' AND current_database()='polyloquy_identity_lab'
        AND current_user='polyloquy_identity' AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=15432;`,
        {PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000'});
    },
    async recoveryOfflineControls(recoveryId) {
      ensure(typeof recoveryId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(recoveryId),'Invalid recovery authority');
      return query(`WITH m AS(SELECT id FROM public.realm WHERE name='master'),
        u AS(SELECT id,username FROM public.user_entity WHERE realm_id IN(SELECT id FROM m))
        SELECT json_build_object('masterRealms',(SELECT count(*) FROM m),'masterUsers',(SELECT count(*) FROM u),
          'recoveryTemporary',(SELECT count(*) FROM u JOIN public.user_attribute a ON a.user_id=u.id
            WHERE u.username='polyloquy-bootstrap-${recoveryId}' AND a.name='is_temporary_admin' AND a.value='true'),
          'masterUserSessions',(SELECT count(*) FROM public.offline_user_session WHERE realm_id IN(SELECT id FROM m)),
          'masterClientSessions',(SELECT count(*) FROM public.offline_client_session WHERE realm_id IN(SELECT id FROM m)),
          'otherConnections',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()))
        WHERE current_setting('transaction_read_only')='on' AND current_database()='polyloquy_identity_lab'
        AND current_user='polyloquy_identity' AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=15432;`,
        {PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000'});
    },
    async ownerRecoverySessionCounts(realm,ownerId) {
      const id=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
      const prefix='polyloquy-e1-';
      ensure(typeof realm==='string'&&realm.startsWith(prefix)&&id.test(realm.slice(prefix.length))&&
        typeof ownerId==='string'&&id.test(ownerId),'Unbound recovery owner or realm');
      // The isolated realm must contain exactly the single canonical owner.
      // Count the entire realm, including client rows whose parent is gone.
      return query(`WITH r AS(SELECT id FROM public.realm WHERE name='${realm}'),
        o AS(SELECT id FROM public.user_entity WHERE realm_id IN(SELECT id FROM r)),
        c AS(SELECT id FROM public.client WHERE realm_id IN(SELECT id FROM r))
        SELECT json_build_object('realms',(SELECT count(*) FROM r),'realmUsers',(SELECT count(*) FROM o),
          'owner',(SELECT count(*) FROM o WHERE id='${ownerId}'),
          'ownerOtp',(SELECT count(*) FROM public.credential WHERE user_id='${ownerId}' AND type='otp'),
          'ownerPasswords',(SELECT count(*) FROM public.credential WHERE user_id='${ownerId}' AND type='password'),
          'userSessions',(SELECT count(*) FROM public.offline_user_session WHERE realm_id IN(SELECT id FROM r) OR user_id='${ownerId}'),
          'clientSessions',(SELECT count(*) FROM public.offline_client_session WHERE realm_id IN(SELECT id FROM r) OR client_id IN(SELECT id FROM c)))
        WHERE current_setting('transaction_read_only')='on' AND current_database()='polyloquy_identity_lab'
        AND current_user='polyloquy_identity' AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=15432;`,
        {PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000'});
    },
    async bootstrapCounts({runId, realm, ownerId, adminId}) {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      ensure([runId, ownerId, adminId].every(v => typeof v === 'string' && uuid.test(v)) &&
        ownerId !== adminId && typeof realm === 'string' && realm.startsWith('polyloquy-e1-') &&
        uuid.test(realm.slice('polyloquy-e1-'.length)), 'Refuse unbound bootstrap SQL identifiers');
      // Master is a fresh per-run control, so global master row counts catch orphan
      // client sessions even if the parent or user record was already removed.
      return query(`WITH m AS (SELECT id FROM public.realm WHERE name='master'),
     r AS (SELECT id FROM public.realm WHERE name='${realm}'),
     a AS (SELECT id FROM public.user_entity WHERE realm_id IN(SELECT id FROM m)
       AND id='${adminId}' AND username='polyloquy-bootstrap-${runId}' AND enabled),
     o AS (SELECT id FROM public.user_entity WHERE realm_id IN(SELECT id FROM r)
       AND id='${ownerId}' AND username='owner' AND enabled)
SELECT json_build_object(
  'masterRealms',(SELECT count(*) FROM m),
  'masterUsers',(SELECT count(*) FROM public.user_entity WHERE realm_id IN(SELECT id FROM m)),
  'temporaryUsers',(SELECT count(*) FROM a),
  'markedTemporary',(SELECT count(*) FROM public.user_attribute WHERE user_id IN(SELECT id FROM a) AND name='is_temporary_admin' AND value='true'),
  'adminSessions',(SELECT count(*) FROM public.offline_user_session WHERE realm_id IN(SELECT id FROM m) OR user_id='${adminId}'),
  'masterClientSessions',(SELECT count(*) FROM public.offline_client_session WHERE realm_id IN(SELECT id FROM m) OR client_id IN(SELECT id FROM public.client WHERE realm_id IN(SELECT id FROM m))),
  'ownerRealms',(SELECT count(*) FROM r),'owners',(SELECT count(*) FROM o),
  'ownerOtp',(SELECT count(*) FROM public.credential WHERE user_id IN(SELECT id FROM o) AND type='otp'),
  'ownerPasswords',(SELECT count(*) FROM public.credential WHERE user_id IN(SELECT id FROM o) AND type='password'))
WHERE current_setting('transaction_read_only')='on' AND current_database()='polyloquy_identity_lab'
AND current_user='polyloquy_identity' AND inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=15432;`,
        { PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' });
    },
    async clientSessionCounts(clientIds) {
      ensure(Array.isArray(clientIds)&&clientIds.length>=1&&clientIds.length<=16&&clientIds.every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)), 'Refuse unbounded or malformed client-session readback');
      const rows=clientIds.map(id=>`('${id}')`).join(',');
      return query(`SELECT json_agg(json_build_object('clientId', requested.id, 'sessions', (SELECT count(*) FROM public.offline_client_session s WHERE s.client_id=requested.id))) FROM (VALUES ${rows}) AS requested(id);`);
    },
    async inspect(realm, expectedRows) {
      ensure(/^polyloquy-e1-[a-f0-9-]{36}$/.test(realm) && [0, 1].includes(expectedRows), 'Refuse nonfixture realm readback');
      const result = await query(`SELECT json_build_object(
        'version', current_setting('server_version'), 'serverAddress', inet_server_addr(), 'serverPort', inet_server_port(),
        'database', current_database(), 'user', current_user, 'listen', current_setting('listen_addresses'),
        'passwordEncryption', current_setting('password_encryption'), 'maxConnections', current_setting('max_connections'),
        'fsync', current_setting('fsync'), 'synchronousCommit', current_setting('synchronous_commit'), 'fullPageWrites', current_setting('full_page_writes'), 'readOnly', current_setting('transaction_read_only'),
        'superuser', r.rolsuper, 'createDb', r.rolcreatedb, 'createRole', r.rolcreaterole, 'replication', r.rolreplication, 'bypassRls', r.rolbypassrls,
        'databaseOwner', (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()),
        'realmRows', (SELECT count(*) FROM public.realm WHERE name = '${realm}'),
        'schemaTables', (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'),
        'keycloakConnections', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND application_name = 'polyloquy-keycloak-lab'),
        'tls', (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()))
        FROM pg_roles r WHERE r.rolname = current_user;`);
      ensure(/^18\.6(?:\s|$)/.test(result.version) && result.serverAddress === config.host && result.serverPort === config.port &&
        result.database === config.name && result.user === config.username && result.databaseOwner === config.username, 'PostgreSQL server or database binding mismatch');
      ensure(result.listen === config.host && result.passwordEncryption === 'scram-sha-256' && result.maxConnections === '12' &&
        result.fsync === 'on' && result.synchronousCommit === 'on' && result.fullPageWrites === 'on' && result.readOnly === 'off', 'Unexpected PostgreSQL durability or listener settings');
      ensure(['superuser', 'createDb', 'createRole', 'replication', 'bypassRls'].every(key => result[key] === false), 'Keycloak database role has excessive cluster authority');
      ensure(result.realmRows === expectedRows && result.schemaTables > 50 && result.keycloakConnections >= 1 && result.keycloakConnections <= 3 && result.tls === false, 'Keycloak data/pool not observed in the bound loopback PostgreSQL database');
      return result;
    },
    async refusedAuthority() {
      const wrong = await execute('SELECT 1;', { PGPASSWORD: 'deliberately-wrong-fixture-password' });
      ensure(!wrong.ok && /password authentication failed/i.test(wrong.stderr), 'Wrong PostgreSQL password was not explicitly refused');
      const role = `polyloquy_forbidden_${randomUUID().replaceAll('-', '')}`;
      const before = await query(`SELECT json_build_object('roles', count(*)) FROM pg_roles WHERE rolname = '${role}';`);
      ensure(before.roles === 0, 'Random forbidden-role fixture already exists');
      const privilege = await execute(`BEGIN; CREATE ROLE ${role} NOSUPERUSER; ROLLBACK;`);
      const after = await query(`SELECT json_build_object('roles', count(*)) FROM pg_roles WHERE rolname = '${role}';`);
      ensure(after.roles === 0, 'Forbidden-role probe left a cluster role');
      ensure(!privilege.ok && /42501/.test(privilege.stderr) && /permission denied to create role/i.test(privilege.stderr), 'Keycloak role creation was not explicitly refused for insufficient privilege');
      return { wrongPassword: 'rejected by password authentication', createRole: 'permission denied, SQLSTATE42501', probeRoleRowsBefore: 0, probeRoleRowsAfter: 0, rollbackProtected: true, passwordFallback: false };
    },
  };
}
