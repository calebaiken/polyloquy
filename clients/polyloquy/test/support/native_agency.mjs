// Isolated native interoperability fixture, never production startup.
import {createInterface} from 'node:readline';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exportNativeSetup} from '../../../../scripts/export-native-setup.mjs';
import {createApp} from '../../../../dist/server/app.js';
import {Store} from '../../../../dist/server/storage.js';
import {bootstrapOwner,enrollOperatorDevice} from '../../../../dist/server/security.js';
const [issuer,clientId,redirectUri]=process.argv.slice(2);
const url=new URL(issuer);
if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/realms/private'||url.search||url.hash||!/^polyloquy-device-[a-zA-Z0-9_-]{16,80}$/.test(clientId)||!/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirectUri))throw Error('Explicit synthetic native fixture only');
const fixtureRoot=mkdtempSync(join(tmpdir(),'polyloquy-native-auth-'));
const dbPath=join(fixtureRoot,'agency.sqlite');
const store=new Store(dbPath);
bootstrapOwner(store,{issuer,subject:'owner-fixture'});
const grant=enrollOperatorDevice(store,{clientId,label:'Synthetic native client'});
store.close();
const runtime=await createApp({dbPath,workspaceRoot:join(fixtureRoot,'tools'),startScheduler:false,oidc:{issuer,audience:'polyloquy-api',introspectionClientId:'polyloquy-api',introspectionSecret:'synthetic-introspection-only-32-bytes',testLoopback:true}});
runtime.app.addHook('onResponse',(request,reply,done)=>{process.stderr.write(JSON.stringify({route:request.routeOptions.url,statusCode:reply.statusCode})+'\n');done();});
const origin=await runtime.app.listen({host:'127.0.0.1',port:0});
process.stdout.write(JSON.stringify(exportNativeSetup(dbPath,{origin,deviceId:grant.id,platform:'windows',redirectUri},{testLoopback:true}))+'\n');
const input=createInterface({input:process.stdin});
let stopping=false;
async function stop(){if(stopping)return;stopping=true;input.close();process.stdin.destroy();await runtime.app.close();process.exitCode=0;}
input.on('line',line=>{if(line==='stop')void stop();});
process.once('SIGTERM',()=>{void stop();});
