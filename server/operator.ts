import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from './storage.js';
import { bindOperatorDeviceClient, bootstrapOwner, enrollOperatorDevice, resetSecurityEpoch, retryOperatorDeviceCleanup } from './security.js';

// Trusted local/SSH administration only. The exclusive DB lock requires the service stopped.
const [command,input,...extra]=process.argv.slice(2);
if(extra.length||!['bootstrap-owner','enroll-device','bind-device-client','retry-device-cleanup','reset-epoch'].includes(command??''))throw new Error('Usage: operator bootstrap-owner|enroll-device|bind-device-client|retry-device-cleanup INPUT.json; operator reset-epoch --confirm-revoke-all');
const parseInput=()=>{
  if(!input||statSync(input).size>65536)throw new Error('A bounded local JSON input file is required');
  return JSON.parse(readFileSync(input,'utf8')) as unknown;
};
const store=new Store(resolve(process.env.FORUM_DATA_DIR??'data','forum.sqlite'));
try{
  if(command==='bootstrap-owner'){
    const raw=parseInput() as {issuer?:unknown};const issuer=new URL(String(raw.issuer));
    if(issuer.protocol!=='https:'||issuer.username||issuer.password||issuer.search||issuer.hash||String(raw.issuer)!==issuer.href||issuer.href.endsWith('/'))throw new Error('Owner issuer must be a canonical trusted HTTPS realm URL');
    console.log(JSON.stringify(bootstrapOwner(store,raw)));
  }else if(command==='enroll-device')console.log(JSON.stringify(enrollOperatorDevice(store,parseInput())));
  else if(command==='bind-device-client')console.log(JSON.stringify(bindOperatorDeviceClient(store,parseInput())));
  else if(command==='retry-device-cleanup')console.log(JSON.stringify(retryOperatorDeviceCleanup(store,parseInput())));
  else{if(input!=='--confirm-revoke-all')throw new Error('Reset invalidates every device; pass --confirm-revoke-all deliberately');console.log(JSON.stringify(resetSecurityEpoch(store)));}
}catch{console.error('Operator action failed. Check the documented input, stopped-server ownership and existing binding; no credentials or input contents were logged.');process.exitCode=1;}finally{store.close();}
