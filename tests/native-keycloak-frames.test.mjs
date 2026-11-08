import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNativeLabFrame } from '../scripts/native-keycloak-frames.mjs';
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
