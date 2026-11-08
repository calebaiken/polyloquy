// Artifact boundary for untrusted child output. Never accepts arbitrary text.
const integer = (value, max = 65536) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const count = value => integer(value);
const bool = value => typeof value === 'boolean';
const choice = (...values) => value => values.includes(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const role = choice('A', 'B', 'state', 'nonce', 'owner', 'pending');
const phase = choice('signing_in', 'rotating', 'active', 'signed_out');
const operation = choice('login', 'login_control', 'refresh', 'restore', 'hold', 'compete', 'pending_cut', 'logout', 'admit', 'reconnect', 'cleanup', 'outage');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === keys.sort().join(',');
const store = value => value === null || exact(value, ['opens', 'reads', 'writes', 'removes', 'closes', 'phases']) && Object.entries(value).every(([key, item]) => key === 'phases' ? Array.isArray(item) && item.length <= 32 && item.every(phase) : integer(item, 1024));
const code = value => choice('auth_failure', 'identity_configuration', 'browser_authorization', 'signed_token_validation', 'agency_binding_changed', 'session_operation', 'fixture_or_runtime_failure')(value) || typeof value === 'string' && /^agency_status_[1-5][0-9]{2}$/.test(value);
const schema = {
    start: { role, operation, scope: choice('Actual SDK/Windows store, injected form bridge; no installed browser acceptance') },
    barrier: { role, name: choice('lease_held', 'cold_start', 'pending_before_refresh', 'clients_closed', 'idp_unavailable') },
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
