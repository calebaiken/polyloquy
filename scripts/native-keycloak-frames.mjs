// Artifact boundary for untrusted child output. Never accepts arbitrary text.
import {isDeepStrictEqual} from 'node:util';
const integer = (value, max = 65536) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const count = value => integer(value);
const bool = value => typeof value === 'boolean';
const choice = (...values) => value => values.includes(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const role = choice('A', 'B', 'state', 'nonce', 'owner', 'pending');
const phase = choice('signing_in', 'rotating', 'active', 'signed_out');
const operation = choice('login', 'login_control', 'refresh', 'restore', 'hold', 'compete', 'pending_cut', 'refresh_ack_loss', 'ack_restart', 'logout', 'admit', 'reconnect', 'cleanup', 'outage');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === keys.sort().join(',');
const store = value => value === null || exact(value, ['opens', 'reads', 'writes', 'removes', 'closes', 'phases']) && Object.entries(value).every(([key, item]) => key === 'phases' ? Array.isArray(item) && item.length <= 32 && item.every(phase) : integer(item, 1024));
const code = value => choice('auth_failure', 'identity_configuration', 'browser_authorization', 'signed_token_validation', 'agency_binding_changed', 'session_operation', 'sdk_refresh_ack_lost', 'fixture_or_runtime_failure')(value) || typeof value === 'string' && /^agency_status_[1-5][0-9]{2}$/.test(value);
const schema = {
    start: { role, operation, scope: choice('Actual SDK/Windows store, injected form bridge; no installed browser acceptance') },
    barrier: { role, name: choice('lease_held', 'cold_start', 'pending_before_refresh', 'clients_closed', 'idp_unavailable') },
    rotating_marker_confirmed: { signedIn: choice(false), bindingMatches: choice(true) },
    unexpected_driver_request: {}, unexpected_agency_probe: {},
    driver_constructed: {}, driver_entry: { operation: choice('login', 'refresh') },
    driver_validated: { refreshBytes: count, recordBytes: count, publicBindingBytes: count, recordCapacity: choice(2560), fitsProtectedRecord: bool, rotated: value => value === null || bool(value), ownerMatches: bool, issuerMatches: bool, installationMatches: bool, achievedMfa: bool },
    protected_write: { phase, bytes: count }, protected_readback: { phase, bytes: count }, protected_record: { phase, bytes: count, refreshPresent: bool, fields: count }, protected_record_absent: {},
    session_admitted: {}, api_read: { rooms: count },
    lease_owner_record_preserved: { unchanged: choice(true) },
    api_write: { roomId: uuid, threadId: uuid, anonymousStatus: choice(401), wrongEpochStatus: choice(409) },
    run_receipt: { runId: uuid, state: choice('queued', 'running', 'completed', 'paused', 'blocked', 'failed', 'interrupted', 'cancelled') },
    auth_refused: { code }, probe_refused: { code: choice('fixture_or_runtime_failure') },
    raw_server_stream_open: {}, raw_server_stream_closed_after_logout: {},
    introspection_unavailable: { status: choice(401), fault: choice('Actual confidential provider client disabled; not a process crash') },
    logout: { localRecordAbsent: bool, remoteLocalGrantRevoked: bool, oldAccessStatus: choice(401), idpRetirementExecuted: choice(false) },
    credential_absent: { role }, cleanup_unconfirmed: {},
    end: { exitCode: choice(0, 1), signedInAfterClose: choice(false), store, driverCount: count, loginEntries: count, refreshEntries: count, driverCloses: count },
};
export function validateNativeLabFrame(value, childPid, guard = () => { }) {
    if(typeof value?.event!=='string'||!Object.hasOwn(schema,value.event))throw Error('CHILD_FRAME_REFUSED');
    const fields = schema[value?.event];
    if (!fields || !exact(value, ['nativeLab', 'event', 'pid', 'elapsedUs', ...Object.keys(fields)]) || value.nativeLab !== 1 || value.pid !== childPid || !integer(value.pid, 0x7fffffff) || value.pid === 0 || !integer(value.elapsedUs, 250000000) || !Object.entries(fields).every(([key, validate]) => validate(value[key])))
        throw Error('CHILD_FRAME_REFUSED');
    guard(value);
    return value;
}

// Each list is the complete path through the real session and audited store.
// Matching the whole list also excludes unexpected API requests, driver calls and writes.
const record = (phase, refreshPresent = false) => ['protected_record', {
    phase, refreshPresent, fields: refreshPresent ? 4 : 3,
}];
const write = phase => [
    ['protected_write', {phase}], record(phase, phase === 'active'), ['protected_readback', {phase}],
];
const validated = rotated => ['driver_validated', {
    rotated, ownerMatches: true, issuerMatches: true, installationMatches: true,
    achievedMfa: true, fitsProtectedRecord: true,
}];
const refusedMarker = code => [
    ['auth_refused', {code}], record('rotating'), ['rotating_marker_confirmed', {signedIn: false, bindingMatches: true}],
];
function ending(exitCode, reads, phases, loginEntries, refreshEntries) {
    const drivers = loginEntries + refreshEntries;
    return ['end', {
        exitCode, signedInAfterClose: false, driverCount: drivers, driverCloses: drivers, loginEntries, refreshEntries,
        store: {opens: 1, reads, writes: phases.length, removes: 0, closes: 1, phases},
    }];
}
const ackPhases = {
    loss: {
        label: 'pending-ack-loss', operation: 'refresh_ack_loss', statuses: [200], code: 1,
        events: [
            record('active', true), ...write('rotating'), ['driver_constructed'], ['driver_entry', {operation: 'refresh'}],
            validated(true), ...refusedMarker('sdk_refresh_ack_lost'), ending(1, 3, ['rotating'], 0, 1),
        ],
    },
    restart: {
        label: 'pending-ack-restart', operation: 'ack_restart', statuses: [], code: 1,
        events: [record('rotating'), ...refusedMarker('auth_failure'), ending(1, 2, [], 0, 0)],
    },
    login: {
        label: 'pending-fresh-login', operation: 'login', statuses: [200], code: 0,
        events: [
            ...write('signing_in'), ['driver_constructed'], ['driver_entry', {operation: 'login'}], validated(null),
            ...write('active'), ['session_admitted'], ['api_read'], ending(0, 2, ['signing_in', 'active'], 1, 0),
        ],
    },
};
function matchesAckReceipt(receipt, contract) {
    if (!receipt || receipt.label !== contract.label || receipt.code !== contract.code ||
        receipt.result !== 'CLOSED' || receipt.timedOut !== false || receipt.spawnError !== false ||
        !Number.isFinite(receipt.startedMonotonic) || !Number.isFinite(receipt.closedAt) ||
        receipt.startedMonotonic < 0 || receipt.closedAt < receipt.startedMonotonic ||
        receipt.providerTokenPosts !== contract.statuses.length || !isDeepStrictEqual(receipt.providerTokenStatuses, contract.statuses)) return false;
    const expected = [['start', {role: 'pending', operation: contract.operation}], ...contract.events];
    if (!Array.isArray(receipt.events) || receipt.events.length !== expected.length) return false;
    let elapsed = -1;
    let observed = receipt.startedMonotonic;
    const bytesByPhase = new Map();
    return receipt.events.every(({observedAt, ...frame}, index) => {
        const [name, fields = {}] = expected[index];
        validateNativeLabFrame(frame, receipt.pid);
        if (!Number.isFinite(observedAt) || observedAt < observed || observedAt > receipt.closedAt ||
            frame.event !== name || frame.elapsedUs < elapsed ||
            !Object.entries(fields).every(([key, value]) => isDeepStrictEqual(frame[key], value))) return false;
        elapsed = frame.elapsedUs;
        observed = observedAt;
        if (['protected_write', 'protected_record', 'protected_readback'].includes(name)) {
            if (frame.bytes <= 0 || frame.bytes > 2560 ||
                (bytesByPhase.has(frame.phase) && bytesByPhase.get(frame.phase) !== frame.bytes)) return false;
            bytesByPhase.set(frame.phase, frame.bytes);
        }
        return name !== 'driver_validated' || (frame.refreshBytes > 0 && frame.publicBindingBytes > 0 &&
            frame.recordBytes > frame.refreshBytes && frame.recordBytes <= frame.recordCapacity);
    });
}
export function validateRefreshAckPhase(receipt, phase, previous) {
    try {
        if (!Object.hasOwn(ackPhases, phase) || !matchesAckReceipt(receipt, ackPhases[phase])) return false;
        if (phase === 'loss') return previous === undefined;
        const prior = phase === 'restart' ? ackPhases.loss : ackPhases.restart;
        if (!matchesAckReceipt(previous, prior) || receipt.pid === previous.pid ||
            receipt.startedMonotonic < previous.closedAt) return false;
        if (phase === 'restart') {
            const priorMarker = previous.events.findLast(event => event.event === 'protected_record');
            return priorMarker.bytes === receipt.events[1].bytes;
        }
        return true;
    } catch {
        return false;
    }
}
