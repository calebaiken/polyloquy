// Reference-input/observer-contract tests only. No SQL engine, credentials or
// provider is used; actual query syntax and row selection remain NOT_RUN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSessionSqlCatalog, sessionSqlObserverForReference, nativeSessionSql } from '../scripts/native-keycloak-sql.mjs';
const schema = () => ({
    columns: Object.entries({ realm: ['id', 'name'], client: ['id', 'client_id', 'realm_id'], offline_user_session: ['user_session_id', 'realm_id'], offline_client_session: ['user_session_id', 'client_id', 'realm_id'], root_auth_session: ['id', 'realm_id'], auth_session: ['root_auth_session_id', 'client_uuid'] }).flatMap(([table, names]) => names.map(column => ({ table, column, type: 'character varying', max: column === 'name' || column === 'client_id' || column === 'client_uuid' ? 255 : 36 }))),
    keys: Object.entries({ offline_user_session: ['user_session_id', 'offline_flag'], offline_client_session: ['user_session_id', 'client_id', 'client_storage_provider', 'external_client_id', 'offline_flag'], root_auth_session: ['id'], auth_session: ['root_auth_session_id', 'tab_id'] }).map(([table, columns]) => ({ table, kind: 'p', columns })),
    legacy: [], authRootCascade: true,
});
const scope = { quiescent: true, realmId: 'owned-realm-internal-id', realmName: 'polyloquy-e1-12345678-1234-1234-1234-123456789abc', clients: [{ internalId: 'internal-client-identifier', publicId: 'polyloquy-device-public-identifier' }] };
const zero = () => ({ realms: 0, clients: 0, userRoots: 0, clientSessions: 0, authRoots: 0, authChildren: 0 });
const capture = () => ({ realmMatch: 1, clientIds: ['internal-client-identifier'], clientIdCount: 1, userIds: ['user-root-private'], userIdCount: 1, authIds: ['auth-root-private'], authIdCount: 1, clientMappings: [{ internalId: 'internal-client-identifier', publicId: 'polyloquy-device-public-identifier', realmId: scope.realmId }], counts: { realms: 1, clients: 1, userRoots: 1, clientSessions: 2, authRoots: 1, authChildren: 1 } });
function reference({ catalog = schema(), before = capture(), after = zero(), meta = {} } = {}) {
    const queries = [], remembered = [];
    let backend = 5000;
    const observer = sessionSqlObserverForReference(async (sql) => {
        queries.push(sql);
        const data = sql.includes("'columns'") ? catalog : sql.includes("'realmMatch'") ? structuredClone(before) : structuredClone(after);
        return { meta: { version: '18.6', address: '127.0.0.1', port: 15432, database: 'polyloquy_identity_lab', user: 'polyloquy_identity', readOnly: 'on', isolation: 'repeatable read', backendPid: ++backend, ...meta }, data };
    }, value => remembered.push(value));
    return { observer, queries, remembered, before, after };
}
test('catalog guards reject missing links, wrong shapes, old tables and absent cascade', () => {
    assert.equal(validateSessionSqlCatalog(schema()).requiredColumns, 14);
    const missing = schema();
    missing.columns = missing.columns.filter(c => !(c.table === 'offline_client_session' && c.column === 'realm_id'));
    assert.throws(() => validateSessionSqlCatalog(missing));
    assert.throws(() => validateSessionSqlCatalog({ ...schema(), authRootCascade: false }));
    assert.throws(() => validateSessionSqlCatalog({ ...schema(), legacy: ['user_session'] }));
    const wrongKey = schema();
    wrongKey.keys.find(k => k.table === 'offline_client_session').columns = ['client_session_id'];
    assert.throws(() => validateSessionSqlCatalog(wrongKey));
});
test('reference results preserve explicit evidence class and disclose no captured IDs', async () => {
    const r = reference();
    await r.observer.discover();
    const before = await r.observer.capture(scope);
    const after = await r.observer.verifyAbsent();
    assert.equal(before.evidenceClass, 'REFERENCE_INPUTS_ONLY');
    assert.equal(after.absent, true);
    assert.equal(after.coverageComplete, true);
    const report = JSON.stringify({ before, after });
    for (const value of r.remembered)
        assert.equal(report.includes(value), false, 'private identifier appeared in a report');
    assert.equal(after.result, 'COUNTS_ZERO_WITH_POSITIVE_CONTROLS');
    r.observer.close();
});
test('child leftovers contradict cleanup even when every parent count is zero', async () => {
    const r = reference({ after: { ...zero(), clientSessions: 1, authChildren: 1 } });
    await r.observer.discover();
    await r.observer.capture(scope);
    const after = await r.observer.verifyAbsent();
    assert.equal(after.absent, false);
    assert.equal(after.result, 'NONZERO_ROWS');
    r.observer.close();
});
test('initially empty session relations cannot supply a positive deletion control', async () => {
    const before = capture();
    before.userIds = [];
    before.userIdCount = 0;
    before.authIds = [];
    before.authIdCount = 0;
    before.counts = { ...zero(), realms: 1, clients: 1 };
    const r = reference({ before });
    await r.observer.discover();
    await r.observer.capture(scope);
    const after = await r.observer.verifyAbsent();
    assert.equal(after.absent, true);
    assert.equal(after.coverageComplete, false);
    assert.equal(after.result, 'INCONCLUSIVE');
    r.observer.close();
});
test('missing, negative and nonfinite counts never become zero', async () => {
    for (const bad of [null, -1, Infinity, '0', undefined]) {
        const r = reference({ after: { ...zero(), authChildren: bad } });
        await r.observer.discover();
        await r.observer.capture(scope);
        await assert.rejects(r.observer.verifyAbsent());
        r.observer.close();
    }
});
test('capture cap plus one refuses without retaining a truncated scope', async () => {
    const before = capture();
    before.userIds = Array.from({ length: 65 }, (_, i) => `private-root-${i}`);
    before.userIdCount = 65;
    const r = reference({ before });
    await r.observer.discover();
    await assert.rejects(r.observer.capture(scope));
    assert.equal(r.remembered.length, 0);
    await assert.rejects(r.observer.verifyAbsent());
    r.observer.close();
});
test('empty recapture cannot erase private evidence needed by later counts', async () => {
    const r = reference();
    await r.observer.discover();
    await r.observer.capture(scope);
    Object.assign(r.before, { userIds: [], userIdCount: 0, authIds: [], authIdCount: 0, counts: { ...zero(), realms: 1, clients: 1 } });
    await assert.rejects(r.observer.capture(scope));
    assert.equal((await r.observer.verifyAbsent()).absent, true);
    assert.equal(r.queries.at(-1).includes("'user-root-private'"), true, 'previous private root was erased');
    r.observer.close();
});
test('actual internal/public client mismatch and cross-realm reuse refuse', async () => {
    const r = reference();
    await r.observer.discover();
    await assert.rejects(r.observer.capture({ ...scope, clients: [{ internalId: scope.clients[0].publicId, publicId: scope.clients[0].publicId }] }));
    await r.observer.capture(scope);
    const before = r.queries.length;
    await assert.rejects(r.observer.capture({ ...scope, realmId: 'different-realm' }));
    assert.equal(r.queries.length, before);
    r.observer.close();
});
test('wrong connection/read-only state fails and capture is required before verify', async () => {
    const r = reference({ meta: { readOnly: 'off' } });
    await assert.rejects(r.observer.discover());
    await assert.rejects(r.observer.verifyAbsent());
    r.observer.close();
    const unopened = reference();
    await assert.rejects(unopened.observer.verifyAbsent());
    assert.equal(unopened.queries.length, 0);
    unopened.observer.close();
});
test('real executor refuses absent fixture binding with fixed diagnostic only', () => {
    assert.throws(() => nativeSessionSql('deliberately-missing-private-fixture', { runId: 'bad', wrapperPid: 1 }), { message: 'Native SQL observer refused: fixture_binding' });
});
test('positive row counts require complete nonempty private root sets', async () => {
    const before = capture();
    before.userIds = [];
    before.userIdCount = 0;
    before.authIds = [];
    before.authIdCount = 0;
    const r = reference({ before });
    await r.observer.discover();
    await assert.rejects(r.observer.capture(scope));
    await assert.rejects(r.observer.verifyAbsent());
    assert.equal(r.remembered.length, 0);
    r.observer.close();
});
test('missing process quiescence prevents strong proof while absence remains observable', async () => {
    const r = reference();
    await r.observer.discover();
    const before = await r.observer.capture({ ...scope, quiescent: false });
    const after = await r.observer.verifyAbsent();
    assert.equal(before.scopeComplete, false);
    assert.equal(after.absent, true);
    assert.equal(after.coverageComplete, false);
    assert.equal(after.result, 'INCONCLUSIVE');
    r.observer.close();
});
