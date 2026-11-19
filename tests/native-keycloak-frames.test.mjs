import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNativeLabFrame, validateRefreshAckPhase } from '../scripts/native-keycloak-frames.mjs';
const frame = (event, fields = {}) => ({ nativeLab: 1, event, pid: 123, elapsedUs: 100, ...fields });
test('accepts only bounded nonsecret event fields from the owned PID', () => {
    const value = frame('protected_record', { phase: 'active', bytes: 2400, refreshPresent: true, fields: 4 });
    assert.equal(validateNativeLabFrame(value, 123), value);
    assert.throws(() => validateNativeLabFrame({ ...value, pid: 124 }, 123));
    assert.throws(() => validateNativeLabFrame({ ...value, elapsedUs: Infinity }, 123));
    assert.throws(() => validateNativeLabFrame({ ...value, bytes: 65537 }, 123));
});
test('opaque secrets, unknown fields and type substitutions cannot enter artifacts', () => {
    const value = frame('api_read', { rooms: 1 });
    for (const patch of [{ refreshToken: 'opaque-secret' }, { rooms: 'opaque-secret' }, { rooms: true }, { event: 'opaque-secret' }])
        assert.throws(() => validateNativeLabFrame({ ...value, ...patch }, 123));
    assert.throws(() => validateNativeLabFrame(frame('credential_absent', { role: 123 }), 123));
    assert.throws(() => validateNativeLabFrame(frame('credential_absent', { role: 'opaque-secret' }), 123));
    assert.throws(() => validateNativeLabFrame(frame('run_receipt', { runId: 'opaque-secret', state: 'completed' }), 123));
});
test('nested storage metrics are exact and cannot carry a credential', () => {
    const value = frame('end', { exitCode: 0, signedInAfterClose: false, store: { opens: 1, reads: 3, writes: 2, removes: 0, closes: 1, phases: ['signing_in', 'active'] }, driverCount: 1, loginEntries: 1, refreshEntries: 0, driverCloses: 1 });
    validateNativeLabFrame(value, 123);
    assert.throws(() => validateNativeLabFrame({ ...value, store: { ...value.store, refresh: 'opaque-secret' } }, 123));
    assert.throws(() => validateNativeLabFrame({ ...value, store: { ...value.store, phases: ['opaque-secret'] } }, 123));
    assert.throws(() => validateNativeLabFrame({ ...value, signedInAfterClose: true }, 123));
});
test('known-secret guard runs before a frame is returned to its caller', () => {
    let called = false;
    assert.throws(() => validateNativeLabFrame(frame('driver_constructed'), 123, () => { called = true; throw Error('known synthetic secret matched'); }));
    assert.equal(called, true);
});
test('inherited names and coerced array events cannot select an event schema',()=>{
    for(const event of ['toString','constructor','__proto__',['driver_constructed'],null,{},1]){
        assert.throws(()=>validateNativeLabFrame(frame(event),123));
    }
});

// Generated receipts contain only frame metadata, with no persisted record contents.
function refreshAckReceipts() {
    const scope = 'Actual SDK/Windows store, injected form bridge; no installed browser acceptance';
    const start = operation => ({ event: 'start', role: 'pending', operation, scope });
    const bytes = { active: 1501, rotating: 572, signing_in: 574 };
    const record = phase => ({ event: 'protected_record', phase, bytes: bytes[phase], refreshPresent: phase === 'active', fields: phase === 'active' ? 4 : 3 });
    const write = phase => [{ event: 'protected_write', phase, bytes: bytes[phase] }, record(phase), { event: 'protected_readback', phase, bytes: bytes[phase] }];
    const driver = operation => [
        { event: 'driver_constructed' }, { event: 'driver_entry', operation },
        { event: 'driver_validated', refreshBytes: 918, recordBytes: bytes.active, publicBindingBytes: 529,
            recordCapacity: 2560, fitsProtectedRecord: true, rotated: operation === 'refresh' ? true : null,
            ownerMatches: true, issuerMatches: true, installationMatches: true, achievedMfa: true },
    ];
    const refused = code => [{ event: 'auth_refused', code }, record('rotating'), { event: 'rotating_marker_confirmed', signedIn: false, bindingMatches: true }];
    function end(exitCode, reads, phases, loginEntries, refreshEntries) {
        return { event: 'end', exitCode, signedInAfterClose: false,
            store: { opens: 1, reads, writes: phases.length, removes: 0, closes: 1, phases },
            driverCount: loginEntries + refreshEntries, loginEntries, refreshEntries, driverCloses: loginEntries + refreshEntries };
    }
    function receipt(label, pid, startedMonotonic, events, providerTokenStatuses) {
        return { label, pid, startedMonotonic, closedAt: startedMonotonic + events.length + 1,
            result: 'CLOSED', code: events.at(-1).exitCode, timedOut: false, spawnError: false,
            providerTokenPosts: providerTokenStatuses.length, providerTokenStatuses,
            events: events.map((data, i) => ({ nativeLab: 1, pid, elapsedUs: (i + 1) * 1000, observedAt: startedMonotonic + i + 1, ...data })) };
    }
    return {
        loss: receipt('pending-ack-loss', 101, 100, [
            start('refresh_ack_loss'), record('active'), ...write('rotating'), ...driver('refresh'),
            ...refused('sdk_refresh_ack_lost'), end(1, 3, ['rotating'], 0, 1),
        ], [200]),
        restart: receipt('pending-ack-restart', 102, 200, [
            start('ack_restart'), record('rotating'), ...refused('auth_failure'), end(1, 2, [], 0, 0),
        ], []),
        login: receipt('pending-fresh-login', 103, 300, [
            start('login'), ...write('signing_in'), ...driver('login'), ...write('active'),
            { event: 'session_admitted' }, { event: 'api_read', rooms: 1 }, end(0, 2, ['signing_in', 'active'], 1, 0),
        ], [200]),
    };
}

test('SDK acknowledgment loss, cold restart and fresh login each have a complete owned receipt', () => {
    const { loss, restart, login } = refreshAckReceipts();
    assert.equal(validateRefreshAckPhase(loss, 'loss'), true);
    assert.equal(validateRefreshAckPhase(restart, 'restart', loss), true);
    assert.equal(validateRefreshAckPhase(login, 'login', restart), true);
    assert.equal(validateRefreshAckPhase(restart, 'restart'), false);
    assert.equal(validateRefreshAckPhase(login, 'login', loss), false);
    for (const invalid of [undefined, null, {}, []])
        assert.equal(validateRefreshAckPhase(invalid, 'loss'), false);
    assert.equal(validateRefreshAckPhase(loss, 'other'), false);
});

test('every stage is mandatory and must be observed in its original order', () => {
    const receipts = refreshAckReceipts();
    for (const [phase, previous] of [['loss', undefined], ['restart', receipts.loss], ['login', receipts.restart]]) {
        const original = receipts[phase];
        for (let i = 0; i < original.events.length; i++) {
            const changed = structuredClone(original);
            changed.events.splice(i, 1);
            assert.equal(validateRefreshAckPhase(changed, phase, previous), false, `${phase}: missing ${original.events[i].event}`);
        }
        const changed = structuredClone(original);
        [changed.events[1], changed.events[2]] = [changed.events[2], changed.events[1]];
        assert.equal(validateRefreshAckPhase(changed, phase, previous), false);
    }
});

test('inconsistent rotation, marker, store, driver or wire evidence cannot pass', () => {
    const cases = [
        ['loss', r => { r.events.find(e => e.event === 'driver_validated').rotated = false; }],
        ['loss', r => { r.events.find(e => e.event === 'driver_validated').achievedMfa = false; }],
        ['loss', r => { r.events.find(e => e.event === 'driver_validated').recordBytes = 2600; }],
        ['loss', r => { r.events.find(e => e.event === 'auth_refused').code = 'auth_failure'; }],
        ['loss', r => { r.events.find(e => e.phase === 'rotating' && e.event === 'protected_record').refreshPresent = true; }],
        ['loss', r => { r.events.find(e => e.event === 'protected_readback').bytes++; }],
        ['loss', r => { r.events.find(e => e.event === 'rotating_marker_confirmed').bindingMatches = false; }],
        ['loss', r => { r.providerTokenStatuses = [200, 200]; r.providerTokenPosts = 2; }],
        ['loss', r => { r.providerTokenStatuses = [400]; }],
        ['restart', r => { r.events.find(e => e.event === 'rotating_marker_confirmed').signedIn = true; }],
        ['restart', r => { r.events.find(e => e.event === 'auth_refused').code = 'sdk_refresh_ack_lost'; }],
        ['restart', r => { r.events.at(-1).store.writes = 1; }],
        ['restart', r => { r.events.at(-1).driverCount = 1; }],
        ['restart', r => { for (const e of r.events.filter(e => e.event === 'protected_record')) e.bytes++; }],
        ['restart', r => { r.providerTokenStatuses = [200]; r.providerTokenPosts = 1; }],
        ['login', r => { r.providerTokenStatuses = []; r.providerTokenPosts = 0; }],
        ['login', r => { r.events.find(e => e.event === 'driver_validated').rotated = true; }],
        ['login', r => { r.events.at(-1).store.phases.reverse(); }],
        ['login', r => { r.events.find(e => e.event === 'api_read').refreshToken = 'synthetic-field-sentinel'; }],
        ['login', r => { Object.assign(r.events.find(e => e.event === 'session_admitted'), {event: 'auth_refused', code: 'sdk_refresh_ack_lost'}); }],
    ];
    for (const [phase, change] of cases) {
        const receipts = refreshAckReceipts();
        change(receipts[phase]);
        const previous = phase === 'restart' ? receipts.loss : phase === 'login' ? receipts.restart : undefined;
        assert.equal(validateRefreshAckPhase(receipts[phase], phase, previous), false, `${phase}: ${change}`);
    }
});

test('parent observations are finite, ordered and inside the child lifetime', () => {
    for (const change of [
        r => { r.events[0].observedAt = 'synthetic-field-sentinel'; },
        r => { r.events[0].observedAt = Infinity; },
        r => { delete r.events[0].observedAt; },
        r => { r.events[0].observedAt = r.startedMonotonic - 1; },
        r => { r.events.at(-1).observedAt = r.closedAt + 1; },
        r => { r.events[2].observedAt = r.events[1].observedAt - 0.1; },
    ]) {
        const { loss } = refreshAckReceipts();
        change(loss);
        assert.equal(validateRefreshAckPhase(loss, 'loss'), false, String(change));
    }
    const { loss } = refreshAckReceipts();
    loss.events[0].observedAt = loss.startedMonotonic;
    loss.events[2].observedAt = loss.events[1].observedAt;
    loss.events.at(-1).observedAt = loss.closedAt;
    assert.equal(validateRefreshAckPhase(loss, 'loss'), true);
});

test('receipt ownership and process boundaries must hold for each later phase', () => {
    for (const [phase, prior] of [['restart', 'loss'], ['login', 'restart']]) {
        for (const change of [
            (r, p) => { r.pid = p.pid; for (const e of r.events) e.pid = p.pid; },
            (r, p) => { p.closedAt = r.startedMonotonic + 1; },
            r => { r.events[1].pid++; },
            r => { r.timedOut = true; },
            r => { r.spawnError = true; },
            r => { r.result = 'START_REQUESTED'; },
        ]) {
            const receipts = refreshAckReceipts();
            change(receipts[phase], receipts[prior]);
            assert.equal(validateRefreshAckPhase(receipts[phase], phase, receipts[prior]), false, `${phase}: ${change}`);
        }
    }
});
