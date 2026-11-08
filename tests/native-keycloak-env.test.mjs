import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeLabEnvironment} from '../scripts/native-keycloak-env.mjs';
test('sanitized Windows child environment selects the batch launcher Windows branch',()=>{
 assert.equal(nativeLabEnvironment({}).OS,'Windows_NT');
 assert.equal(nativeLabEnvironment({OS:'foreign'}).OS,'Windows_NT');
});
test('child environment retains required paths and excludes credential and execution overrides',()=>{
 const value=nativeLabEnvironment({SystemRoot:'C:\\Windows',Path:'unit-path',TEMP:'unit-temp',KC_DB_PASSWORD:'synthetic-private',NODE_OPTIONS:'--require untrusted',JAVA_OPTS:'untrusted',KC_BOOTSTRAP_ADMIN_PASSWORD:'synthetic-private',DEBUG:'true'});
 assert.deepEqual(value,{SystemRoot:'C:\\Windows',Path:'unit-path',TEMP:'unit-temp',OS:'Windows_NT'});
});
