import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { inspectOwnerRecovery, readOwnerRecoveryIntent, recoverOwnerMfa } from './owner-recovery.js';
import { Store } from './storage.js';
import { bindOperatorDeviceClient, bootstrapOwner, enrollOperatorDevice, epochResetGuardSchema, inspectEpochResetTarget, resetSecurityEpoch, retryOperatorDeviceCleanup } from './security.js';

// Trusted local/SSH administration only. The exclusive DB lock requires the service stopped.
const [command,input,...extra]=process.argv.slice(2);
if(extra.length||!['bootstrap-owner','enroll-device','bind-device-client','retry-device-cleanup','recover-owner-mfa','reset-epoch'].includes(command??''))throw new Error('Usage: operator bootstrap-owner|enroll-device|bind-device-client|retry-device-cleanup|recover-owner-mfa INPUT.json; operator reset-epoch INPUT.json|--confirm-revoke-all');
const parseInput=()=>{
  if(!input||statSync(input).size>65536)throw new Error('A bounded local JSON input file is required');
  return JSON.parse(readFileSync(input,'utf8')) as unknown;
};
function readEpochResetGuard(path: string | undefined) {
  if (!path || !process.env.FORUM_DATA_DIR?.trim()) throw new Error('Staged directory and recovery intent required');
  const maxBytes = 65536;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > maxBytes) throw new Error('Invalid recovery intent file');
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > maxBytes) throw new Error('Recovery intent exceeds size limit');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    const guard = epochResetGuardSchema.parse(JSON.parse(text));
    // JSON.parse keeps the last duplicate. This flat schema has exactly
    // three fields, so check the number of separators outside JSON strings.
    const separators = text.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '').match(/:/g);
    if (separators?.length !== 3) throw new Error('Ambiguous recovery intent');
    return guard;
  } finally { closeSync(fd); }
}

let store: Store | undefined;
try{
  const guard = command === 'reset-epoch' && input !== '--confirm-revoke-all' ? readEpochResetGuard(input) : undefined;
  if (command === 'recover-owner-mfa' && (!input || !process.env.FORUM_DATA_DIR?.trim()))
    throw new Error('Explicit stopped agency and recovery intent required');
  const recovery = command === 'recover-owner-mfa' ? readOwnerRecoveryIntent(input!) : undefined;
  let inspectExisting: ((db: DatabaseSync) => void) | undefined;
  if (guard) inspectExisting = db => { inspectEpochResetTarget(db, guard); };
  if (recovery) inspectExisting = db => { inspectOwnerRecovery(db, recovery); };
  store = new Store(resolve(process.env.FORUM_DATA_DIR ?? 'data', 'forum.sqlite'), true, inspectExisting);
  if (recovery) console.log(JSON.stringify(recoverOwnerMfa(store, recovery)));
  else if(command==='bootstrap-owner'){
    const raw=parseInput() as {issuer?:unknown};const issuer=new URL(String(raw.issuer));
    if(issuer.protocol!=='https:'||issuer.username||issuer.password||issuer.search||issuer.hash||String(raw.issuer)!==issuer.href||issuer.href.endsWith('/'))throw new Error('Owner issuer must be a canonical trusted HTTPS realm URL');
    console.log(JSON.stringify(bootstrapOwner(store,raw)));
  }else if(command==='enroll-device')console.log(JSON.stringify(enrollOperatorDevice(store,parseInput())));
  else if(command==='bind-device-client')console.log(JSON.stringify(bindOperatorDeviceClient(store,parseInput())));
  else if(command==='retry-device-cleanup')console.log(JSON.stringify(retryOperatorDeviceCleanup(store,parseInput())));
  else console.log(JSON.stringify(resetSecurityEpoch(store, guard)));
}catch{console.error('Operator action failed. Check the documented input, stopped-server ownership and existing binding; no credentials or input contents were logged.');process.exitCode=1;}finally{store?.close();}
