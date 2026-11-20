// Opt-in, read-only observer for a fresh disposable native Keycloak fixture.
// Actual session identifiers never leave this closure as report fields.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import {warmPgEnvironment} from './native-warm-environment.mjs';
const ensure = (value, code) => {
    if (!value)
        throw Error(`Native SQL observer refused: ${code}`);
};
const count = value => Number.isSafeInteger(value) && value >= 0;
const id = (value, max = 255) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x20\x7f\uD800-\uDFFF]/u.test(value);
const text = value => { ensure(id(value), 'identifier'); return `'${value.replaceAll("'", "''")}'`; };
const array = values => `ARRAY[${[...values].map(text).join(',')}]::text[]`;
const columns = { realm: ['id', 'name'], client: ['id', 'client_id', 'realm_id'], offline_user_session: ['user_session_id', 'realm_id'], offline_client_session: ['user_session_id', 'client_id', 'realm_id'], root_auth_session: ['id', 'realm_id'], auth_session: ['root_auth_session_id', 'client_uuid'] };
const limits = { clients: 32, userIds: 64, authIds: 64, userRows: 64, clientRows: 128, authRows: 64, authChildren: 128 };
const countKeys = ['realms', 'clients', 'userRoots', 'clientSessions', 'authRoots', 'authChildren'];
const meta = `json_build_object('version',current_setting('server_version'),'address',inet_server_addr(),'port',inet_server_port(),'database',current_database(),'user',current_user,'readOnly',current_setting('transaction_read_only'),'isolation',current_setting('transaction_isolation'),'backendPid',pg_backend_pid())`;
const transaction = sql => `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\n${sql}\nCOMMIT;`;
export function validateSessionSqlCatalog(value) {
    ensure(value && Array.isArray(value.columns) && Array.isArray(value.keys) && Array.isArray(value.legacy), 'catalog_shape');
    ensure(value.legacy.length === 0, 'legacy_session_tables');
    for (const [table, names] of Object.entries(columns))
        for (const name of names) {
            const rows = value.columns.filter(row => row.table === table && row.column === name);
            ensure(rows.length === 1 && ['character varying', 'text'].includes(rows[0].type), 'required_catalog_column');
            ensure(rows[0].max === null || count(rows[0].max) && rows[0].max >= 36 && rows[0].max <= 4096, 'catalog_identifier_bound');
        }
    const expected = { offline_user_session: ['user_session_id', 'offline_flag'], offline_client_session: ['user_session_id', 'client_id', 'client_storage_provider', 'external_client_id', 'offline_flag'], root_auth_session: ['id'], auth_session: ['root_auth_session_id', 'tab_id'] };
    for (const [table, names] of Object.entries(expected))
        ensure(value.keys.some(key => key.table === table && key.kind === 'p' && JSON.stringify(key.columns) === JSON.stringify(names)), 'session_primary_key');
    ensure(value.authRootCascade === true, 'auth_root_cascade');
    return { relations: Object.keys(columns).length, requiredColumns: Object.values(columns).reduce((n, v) => n + v.length, 0), primaryKeys: 4, authRootCascade: true, legacyTables: 0 };
}
function observer(query, remember, evidenceClass) {
    let scope, catalog, busy = false, closed = false, captured = false;
    const C = new Set(), U = new Set(), A = new Set();
    let persistedPositive = false, authPositive = false, observations = 0, lastBackend, capturesQuiescent = true;
    function checkMeta(result) {
        const m = result?.meta;
        ensure(m && /^18\.6(?:\s|$)/.test(m.version) && m.address === '127.0.0.1' && m.port === 15432 && m.database === 'polyloquy_identity_lab' && m.user === 'polyloquy_identity' && m.readOnly === 'on' && m.isolation === 'repeatable read' && count(m.backendPid) && m.backendPid > 0, 'database_or_readonly_binding');
        ensure(m.backendPid !== lastBackend, 'observer_connection_reused');
        lastBackend = m.backendPid;
        return result.data;
    }
    async function run(sql) {
        ensure(!closed && !busy, 'closed_or_concurrent');
        busy = true;
        try {
            return checkMeta(await query(transaction(sql)));
        }
        finally {
            busy = false;
        }
    }
    const select = body => `SELECT json_build_object('meta',${meta},'data',${body});`;
    function checkCounts(value) { ensure(value && Object.keys(value).sort().join(',') === [...countKeys].sort().join(',') && Object.values(value).every(count), 'missing_or_invalid_count'); return value; }
    function safeCounts(data) { return checkCounts(data.counts); }
    function fields() { const r = text(scope.realmId), n = text(scope.realmName), c = array(C), u = array(U), a = array(A); return { r, n, c, u, a }; }
    async function discover() {
        const names = Object.keys(columns).map(text).join(',');
        const data = await run(select(`json_build_object(
   'columns',(SELECT json_agg(json_build_object('table',table_name,'column',column_name,'type',data_type,'max',character_maximum_length)) FROM information_schema.columns WHERE table_schema='public' AND table_name IN (${names})),
   'keys',(SELECT json_agg(json_build_object('table',t.relname,'kind',k.contype,'columns',(SELECT json_agg(a.attname ORDER BY q.ordinality) FROM unnest(k.conkey) WITH ORDINALITY q(number,ordinality) JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=q.number))) FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class t ON t.oid=k.conrelid JOIN pg_catalog.pg_namespace s ON s.oid=t.relnamespace WHERE s.nspname='public' AND t.relname IN (${names}) AND k.contype='p'),
   'legacy',COALESCE((SELECT json_agg(table_name) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('user_session','client_session')),'[]'::json),
   'authRootCascade',EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.contype='f' AND k.conrelid='public.auth_session'::regclass AND k.confrelid='public.root_auth_session'::regclass AND k.confdeltype='c' AND k.conkey=ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid='public.auth_session'::regclass AND attname='root_auth_session_id')]::smallint[] AND k.confkey=ARRAY[(SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid='public.root_auth_session'::regclass AND attname='id')]::smallint[])
  )`));
        const summary = validateSessionSqlCatalog(data);
        catalog = data;
        return { ...summary, evidenceClass };
    }
    function max(table, column) { const row = catalog.columns.find(row => row.table === table && row.column === column); return Math.min(row.max ?? 255, 255); }
    function readIds(values, total, cap, table, column) {
        ensure(Array.isArray(values) && count(total) && total <= cap && values.length === total && new Set(values).size === total, 'capture_overflow_or_incomplete');
        ensure(values.every(value => id(value, max(table, column))), 'captured_identifier');
        return values;
    }
    return {
        discover,
        async capture({ realmId, realmName, clients = [], quiescent = false }) {
            ensure(catalog && id(realmId, 36) && /^polyloquy-e1-[a-f0-9-]{36}$/.test(realmName) && Array.isArray(clients) && clients.length <= 32, 'scope_contract');
            ensure(clients.every(v => v && id(v.internalId, 36) && id(v.publicId)) && new Set(clients.map(v => v.internalId)).size === clients.length, 'client_mapping_input');
            if (scope)
                ensure(scope.realmId === realmId && scope.realmName === realmName, 'cross_realm_capture');
            else
                scope = { realmId, realmName };
            const { r, n, c, u, a } = fields();
            const data = await run(`WITH
    c(id) AS (SELECT id::text FROM public.client WHERE realm_id=${r} UNION SELECT unnest(${c})),
    u(id) AS (SELECT user_session_id::text FROM public.offline_user_session WHERE realm_id=${r} OR user_session_id=ANY(${u}) UNION SELECT user_session_id::text FROM public.offline_client_session WHERE realm_id=${r} OR client_id IN (SELECT id FROM c) OR user_session_id=ANY(${u}) UNION SELECT unnest(${u})),
    a(id) AS (SELECT id::text FROM public.root_auth_session WHERE realm_id=${r} OR id=ANY(${a}) UNION SELECT root_auth_session_id::text FROM public.auth_session WHERE client_uuid IN (SELECT id FROM c) OR root_auth_session_id=ANY(${a}) UNION SELECT unnest(${a}))
    SELECT json_build_object('meta',${meta},'data',json_build_object(
     'realmMatch',(SELECT count(*) FROM public.realm WHERE id=${r} AND name=${n}),
     'clientIds',COALESCE((SELECT json_agg(id) FROM (SELECT id FROM c ORDER BY id LIMIT 33) s),'[]'::json),'clientIdCount',(SELECT count(*) FROM c),
     'userIds',COALESCE((SELECT json_agg(id) FROM (SELECT id FROM u ORDER BY id LIMIT 65) s),'[]'::json),'userIdCount',(SELECT count(*) FROM u),
     'authIds',COALESCE((SELECT json_agg(id) FROM (SELECT id FROM a ORDER BY id LIMIT 65) s),'[]'::json),'authIdCount',(SELECT count(*) FROM a),
     'clientMappings',COALESCE((SELECT json_agg(json_build_object('internalId',id,'publicId',client_id,'realmId',realm_id)) FROM (SELECT id,client_id,realm_id FROM public.client WHERE id IN (SELECT id FROM c) LIMIT 33) s),'[]'::json),
     'counts',json_build_object('realms',(SELECT count(*) FROM public.realm WHERE id=${r} OR name=${n}),'clients',(SELECT count(*) FROM public.client WHERE realm_id=${r} OR id IN (SELECT id FROM c)),'userRoots',(SELECT count(*) FROM public.offline_user_session WHERE realm_id=${r} OR user_session_id IN (SELECT id FROM u)),'clientSessions',(SELECT count(*) FROM public.offline_client_session WHERE realm_id=${r} OR user_session_id IN (SELECT id FROM u) OR client_id IN (SELECT id FROM c)),'authRoots',(SELECT count(*) FROM public.root_auth_session WHERE realm_id=${r} OR id IN (SELECT id FROM a)),'authChildren',(SELECT count(*) FROM public.auth_session WHERE root_auth_session_id IN (SELECT id FROM a) OR client_uuid IN (SELECT id FROM c)))));`);
            ensure(data.realmMatch === 1, 'actual_realm_pair_not_found');
            const counts = safeCounts(data);
            ensure(counts.realms === 1 && counts.clients <= limits.clients && counts.userRoots <= limits.userRows && counts.clientSessions <= limits.clientRows && counts.authRoots <= limits.authRows && counts.authChildren <= limits.authChildren, 'row_capture_overflow');
            const nextC = readIds(data.clientIds, data.clientIdCount, limits.clients, 'client', 'id'), nextU = readIds(data.userIds, data.userIdCount, limits.userIds, 'offline_user_session', 'user_session_id'), nextA = readIds(data.authIds, data.authIdCount, limits.authIds, 'root_auth_session', 'id');
            ensure(nextC.length >= counts.clients && nextC.filter(v => !C.has(v)).length <= counts.clients, 'client_capture_count_consistency');
            ensure((counts.userRoots + counts.clientSessions === 0 || nextU.length > 0) && nextU.filter(v => !U.has(v)).length <= counts.userRoots + counts.clientSessions, 'user_capture_count_consistency');
            ensure((counts.authRoots + counts.authChildren === 0 || nextA.length > 0) && nextA.filter(v => !A.has(v)).length <= counts.authRoots + counts.authChildren, 'auth_capture_count_consistency');
            ensure(Array.isArray(data.clientMappings) && data.clientMappings.length === counts.clients && clients.every(expected => data.clientMappings.some(actual => actual.internalId === expected.internalId && actual.publicId === expected.publicId && actual.realmId === realmId)), 'actual_client_mapping');
            ensure([...C].every(v => nextC.includes(v)) && [...U].every(v => nextU.includes(v)) && [...A].every(v => nextA.includes(v)), 'capture_evidence_erased');
            for (const [set, values] of [[C, nextC], [U, nextU], [A, nextA]])
                for (const value of values) {
                    set.add(value);
                    remember(value);
                }
            captured = true;
            capturesQuiescent &&= quiescent === true;
            observations++;
            persistedPositive ||= counts.userRoots > 0 && counts.clientSessions > 0;
            authPositive ||= counts.authRoots > 0 && counts.authChildren > 0;
            return { phase: 'CAPTURED_READ_ONLY', evidenceClass, counts, scopeComplete: capturesQuiescent, quiescent: capturesQuiescent, clientMappingsMatch: true, allFlags: true, privateIdCounts: { clients: C.size, userRoots: U.size, authRoots: A.size }, persistedPositive, authPositive, observations };
        },
        async verifyAbsent() {
            ensure(captured && scope, 'capture_required');
            const { r, n, c, u, a } = fields();
            const counts = checkCounts(await run(select(`json_build_object(
    'realms',(SELECT count(*) FROM public.realm WHERE id=${r} OR name=${n}),
    'clients',(SELECT count(*) FROM public.client WHERE realm_id=${r} OR id=ANY(${c})),
    'userRoots',(SELECT count(*) FROM public.offline_user_session WHERE realm_id=${r} OR user_session_id=ANY(${u})),
    'clientSessions',(SELECT count(*) FROM public.offline_client_session WHERE realm_id=${r} OR user_session_id=ANY(${u}) OR client_id=ANY(${c})),
    'authRoots',(SELECT count(*) FROM public.root_auth_session WHERE realm_id=${r} OR id=ANY(${a})),
    'authChildren',(SELECT count(*) FROM public.auth_session WHERE root_auth_session_id=ANY(${a}) OR client_uuid=ANY(${c}))
   )`)));
            const absent = Object.values(counts).every(v => v === 0);
            return { phase: 'NEW_READ_ONLY_SNAPSHOT', evidenceClass, counts, absent, persistedPositive, authPositive, quiescent: capturesQuiescent, coverageComplete: persistedPositive && authPositive && capturesQuiescent, result: !absent ? 'NONZERO_ROWS' : persistedPositive && authPositive && capturesQuiescent ? 'COUNTS_ZERO_WITH_POSITIVE_CONTROLS' : 'INCONCLUSIVE' };
        },
        close() { ensure(!busy, 'observer_busy'); closed = true; C.clear(); U.clear(); A.clear(); scope = undefined; catalog = undefined; },
    };
}
// Component/reference seam only. A supplied relation model is not PostgreSQL
// evidence; the real fixture always uses the bound psql executor below.
export function sessionSqlObserverForReference(query, remember = () => { }) { return observer(query, remember, 'REFERENCE_INPUTS_ONLY'); }
function openNativeSessionSql(bootstrapFile, { runId, wrapperPid, remember = () => { } }) {
    ensure(process.platform === 'win32' && /^[a-f0-9-]{36}$/.test(runId) && Number.isSafeInteger(wrapperPid) && wrapperPid > 0, 'windows_owned_run');
    const root = realpathSync(dirname(bootstrapFile));
    ensure(/^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(root.split(/[\\/]/).at(-1)), 'fresh_root');
    function file(path) { const actual = realpathSync(path), tail = relative(root, actual); ensure(tail && !tail.startsWith('..') && !isAbsolute(tail), 'root_escape'); return actual; }
    const binding = JSON.parse(readFileSync(file(join(root, 'native-parent-binding.json')), 'utf8')), owner = JSON.parse(readFileSync(file(join(root, 'native-launcher-owner.json')), 'utf8'));
    ensure(binding.runId === runId && binding.wrapperPid === wrapperPid && owner.nativeRunId === runId && owner.wrapperPid === wrapperPid, 'owner_binding');
    const record = JSON.parse(readFileSync(file(join(root, 'process.json')), 'utf8'));
    ensure(record.wrapperPid === wrapperPid && record.postgresStarted === true && record.version === '26.8.2', 'live_runtime_binding');
    const bootstrap = JSON.parse(readFileSync(file(bootstrapFile), 'utf8')), db = bootstrap.database;
    ensure(bootstrap.scope === 'Disposable loopback lab only; never a real owner credential' && db?.mode === 'postgresql' && db.version === '18.6' && db.host === '127.0.0.1' && db.port === 15432 && db.name === 'polyloquy_identity_lab' && db.username === 'polyloquy_identity', 'database_config');
    const credential = JSON.parse(readFileSync(file(join(root, 'postgres-credential.json')), 'utf8'));
    ensure(credential.scope === 'Synthetic isolated PostgreSQL fixture only' && /^[a-f0-9]{64}$/.test(credential.password), 'synthetic_database_credential');
    remember(credential.password);
    const executable = file(join(root, 'database/pgsql/bin/psql.exe'));
    const env = warmPgEnvironment(root,Object.fromEntries(Object.entries(process.env).filter(([key]) => ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'COMSPEC', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE'].includes(key.toUpperCase()))));
    Object.assign(env, { PGPASSWORD: credential.password, PGCONNECT_TIMEOUT: '5', PGSSLMODE: 'disable', PGAPPNAME: 'polyloquy-native-sql-observer', PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000 -c standard_conforming_strings=on -c search_path=pg_catalog' });
    const args = ['-X', '-q', '-w', '-h', db.host, '-p', String(db.port), '-U', db.username, '-d', db.name, '-At', '-v', 'ON_ERROR_STOP=1'];
    const query = sql => new Promise((resolve, reject) => {
        ensure(Buffer.byteLength(sql) <= 262144, 'private_query_bound');
        const child = execFile(executable, args, { env, windowsHide: true, timeout: 15000, maxBuffer: 131072 }, (error, stdout) => {
            if (error) {
                reject(Error('Native SQL observer phase failed; raw diagnostics suppressed'));
                return;
            }
            try {
                resolve(JSON.parse(stdout.trim()));
            }
            catch {
                reject(Error('Native SQL observer output malformed'));
            }
        });
        child.stdin.on('error', () => { });
        child.stdin.end(sql + '\n');
    });
    const result = observer(query, remember, 'ACTUAL_PSQL_READBACK'), close = result.close;
    result.close = () => { close(); env.PGPASSWORD = ''; };
    return result;
}
export function nativeSessionSql(bootstrapFile, options) {
    try {
        return openNativeSessionSql(bootstrapFile, options);
    }
    catch {
        throw Error('Native SQL observer refused: fixture_binding');
    }
}
