// Validator component only: no IdP, Flutter engine or protected credentials.
// Mutation files are private fresh copies; published source/receipts stay intact.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join,basename,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {validateBackendCorrespondence,validateCompiledProbeReceipt,inspectFrozenFiles} from '../scripts/native-keycloak-correspondence.mjs';
const root=resolve(import.meta.dirname,'..'),original=join(root,'docs/local/e1-http-build-7bd8118e-973e-4b7a-8547-4fb3bbfbe230/backend-correspondence-v2.json');
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const load=path=>JSON.parse(readFileSync(path,'utf8'));
function fixture(t){
 const folder=mkdtempSync(join(root,'docs/local/native-bridge-receipt-fixture-')),data=load(original),path=join(folder,'backend.json');
 const files=['source-freeze-v3.json','source-freeze-v5.json','audit-direct-v1.json','audit-direct-v1.stdout.json',...data.checks.flatMap(check=>[check.name+'.json',check.name+'.stdout.log',check.name+'.stderr.log'])];
 for(const name of files)copyFileSync(join(resolve(original,'..'),name),join(folder,name));
 t.after(()=>{assert(folder.startsWith(join(root,'docs/local')+sep)&&basename(folder).startsWith('native-bridge-receipt-fixture-'));rmSync(folder,{recursive:true,force:true});});
 const save=()=>{writeFileSync(path,JSON.stringify(data));return {root,receiptPath:path,expectedSha256:digest(path)};};
 return {data,folder,path,save,async raw(name,change){const file=join(folder,name+'.json'),value=load(file);change(value);writeFileSync(file,JSON.stringify(value));data.checks.find(check=>check.name===name).receiptSha256=digest(file);}};
}
test('current203 evidence admits exact current backend without executing it',async()=>{
 const result=await validateBackendCorrespondence({root,receiptPath:original,expectedSha256:'69741b390c80bdc2e2e5a31f2abaf5c2a41b794c910bf79ecc48e5199c3cbd44'});
 assert.equal(result.tests,203);assert.equal(result.allOutputs,57);assert.equal(result.result,'EXACT_CURRENT_RAW_EVIDENCE_AND_INPUT_OUTPUT_SETS');assert(result.compiledFiles>0);
});
test('backend hash/schema, path, duplicate, source and output mutations refuse',async t=>{
 const variants=[
  ['old-schema',data=>{data.schemaVersion=1;}],['wrong-runtime-schema',data=>{data.schema=5;}],
  ['duplicate-input',data=>{data.inputs.push(data.inputs[0]);data.inputCount++;}],
  ['web-case-alias',data=>{const other=data.outputs.find(item=>item.path.startsWith('dist/server/'));data.outputs[data.outputs.findIndex(item=>item.path.startsWith('dist/web/'))]={...other,path:other.path.toUpperCase()};}],
  ['path-escape',data=>{data.inputs[0].path='../outside.json';}],
  ['source-hash',data=>{data.inputs.find(item=>item.path==='server/security.ts').sha256='0'.repeat(64);}],
  ['missing-server',data=>{data.inputs=data.inputs.filter(item=>item.path!=='server/security.ts');data.inputCount--;}],
  ['missing-output',data=>{data.outputs=data.outputs.filter(item=>item.path!=='dist/server/security.js');data.outputCount--;}],
  ['output-hash',data=>{data.outputs[0].sha256='0'.repeat(64);}],
  ['runtime-set',data=>{data.runtimeInputs.pop();}],['metadata-hash',data=>{data.currentMetadataFreezeSha256='0'.repeat(64);}],
  ['executed-freeze',data=>{data.runtimeFreezeSha256='0'.repeat(64);}],['node-binary',data=>{data.nodeExeSha256='0'.repeat(64);}],
 ];
 for(const [name,change] of variants)await t.test(name,async child=>{const f=fixture(child);change(f.data);await assert.rejects(validateBackendCorrespondence(f.save()));});
 const f=fixture(t),args=f.save();args.expectedSha256='0'.repeat(64);await assert.rejects(validateBackendCorrespondence(args),/BACKEND_RECEIPT_HASH/);
});
test('raw successful-state, floors, test selection, and compiler command cannot be forged by updating outer hashes',async t=>{
 const variants=[
  ['failed-result','tests-v2',row=>{row.result='FAIL';}],['zero-pid','tests-v2',row=>{row.pid=0;}],
  ['lowered-floor','tests-v2',row=>{row.minimumCommitMiB=0;}],['below-floor','tests-v2',row=>{row.commitMiB=0;}],
  ['unbounded-deadline','tests-v2',row=>{row.seconds=0;}],['wrong-heap','tests-v2',row=>{row.heapMiB=4096;}],
  ['omitted-test','tests-v2',row=>{row.arguments.pop();}],['duplicate-test','tests-v2',row=>{row.arguments.push(row.arguments.at(-1));}],
  ['parallel-suite','tests-v2',row=>{row.arguments[3]='--test-concurrency=99';}],
  ['compiler-command','typecheck-v2',row=>{row.arguments=['--version'];}],
 ];
 for(const [name,role,change] of variants)await t.test(name,async child=>{const f=fixture(child);await f.raw(role,change);await assert.rejects(validateBackendCorrespondence(f.save()));});
});
test('raw metrics fail closed for zero, failed, skipped, cancelled or summary-only invented pass',async t=>{
 for(const key of ['tests','fail','skipped','cancelled','todo'])await t.test(key,async child=>{
  const f=fixture(child),file=join(f.folder,'tests-v2.stdout.log'),value=key==='tests'?0:1;
  const text=readFileSync(file,'utf8').replace(new RegExp('^ℹ '+key+' \\d+','m'),'ℹ '+key+' '+value);writeFileSync(file,text);f.data.checks.find(row=>row.name==='tests-v2').stdoutSha256=digest(file);
  f.data.tests[key]=value;await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_RAW_TEST_FAILURE/);
 });
 const f=fixture(t);f.data.tests.pass=9999;await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_RAW_TEST_FAILURE/);
 for(const name of ['downgrade','duplicate-summary'])await t.test(name,async child=>{
  const f=fixture(child),file=join(f.folder,'tests-v2.stdout.log');let text=readFileSync(file,'utf8');
  if(name==='downgrade'){text=text.replace(/^ℹ tests 203/m,'ℹ tests 114').replace(/^ℹ pass 203/m,'ℹ pass 114');f.data.tests.tests=114;f.data.tests.pass=114;}else{text+='\nℹ tests 203\n';}
  writeFileSync(file,text);f.data.checks.find(row=>row.name==='tests-v2').stdoutSha256=digest(file);
  await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_RAW_TEST_(FAILURE|METRIC)/);
 });
});
test('same client kernel may cross a backend-only revision, with exact successful provenance',()=>{
 const sample=compileFixture(),result=validateCompiledProbeReceipt(sample);
 assert.equal(result.priorCompileRevision,'a'.repeat(40));assert.equal(result.matchedClientInputs,2);
 assert.match(result.scope,/whole HEAD equality is not inferred/);
});
test('actual immutable historical compile-only receipt remains admissible without inventing a missing field',()=>{
 const priorPath=join(root,'docs/local/native-keycloak-run-d4e84ce8-1bc0-45d3-9f60-1ccbb747e2f2/report.json'),prior=load(priorPath),child=prior.spawns[0];
 assert.equal(digest(priorPath),'12dba2c54ad88d1fff4622613bffd64325dba32c085a651bce53217b17a95a87');assert.equal(Object.hasOwn(prior,'fixtureSetupAttempted'),false);
 const result=validateCompiledProbeReceipt({prior,currentInputs:prior.inputs,compiler:child.executable,compilerSha256:child.executableSha256,compileArgs:child.args,kernelSha256:prior.dillSha256,packageConfigSha256:prior.packageConfigSha256,snapshotSha256:prior.snapshotSha256,runId:prior.runId});
 assert(result.matchedClientInputs>=12);
 const bad=structuredClone(prior);bad.cases.push({result:'PASS'});
 assert.throws(()=>validateCompiledProbeReceipt({prior:bad,currentInputs:prior.inputs,compiler:child.executable,compilerSha256:child.executableSha256,compileArgs:child.args,kernelSha256:prior.dillSha256,packageConfigSha256:prior.packageConfigSha256,snapshotSha256:prior.snapshotSha256,runId:prior.runId}),/COMPILED_RECEIPT_STATE/);
});
test('final frozen-file checks continue across missing and unreadable entries',async()=>{
 const visited=[];const result=await inspectFrozenFiles([['ok','a'],['missing','b'],['changed','c'],['unreadable','d']],async path=>{visited.push(path);if(['missing','unreadable'].includes(path))throw Error('synthetic unavailable');return path==='ok'?'a':'wrong';});
 assert.deepEqual(visited,['ok','missing','changed','unreadable']);assert.deepEqual(result,{drift:['changed'],unavailable:['missing','unreadable']});
});
function compileFixture(){
 const input={'clients/polyloquy/lib/native_auth.dart':'1'.repeat(64),'clients/polyloquy/lab/native_keycloak_lab.dart':'2'.repeat(64)},compileArgs=['--old_gen_heap_size=768','compiler.snapshot','--output-dill','main.dill'];
 const prior={runId:'synthetic-compile-run',baseRevision:'a'.repeat(40),status:'COMPILED_NOT_EXECUTED',cleanup:'NO_PROVIDER_SPAWNED',fixtureSetupAttempted:false,sourceDrift:[],compiledDrift:[],binaryDrift:[],spawns:[{label:'compile',result:'CLOSED',code:0,timedOut:false,spawnError:false,executable:'compiler.exe',executableSha256:'c'.repeat(64),args:compileArgs}],inputs:{...input,'server/security.ts':'3'.repeat(64)},dillSha256:'d'.repeat(64),packageConfigSha256:'e'.repeat(64),snapshotSha256:'f'.repeat(64)};
 return {prior,currentInputs:{...input,'server/security.ts':'4'.repeat(64)},compiler:'compiler.exe',compilerSha256:'c'.repeat(64),compileArgs,kernelSha256:'d'.repeat(64),packageConfigSha256:'e'.repeat(64),snapshotSha256:'f'.repeat(64),runId:prior.runId};
}
test('compile reuse denies added/deleted/changed client sources, toolchain, argument, state and kernel drift',async t=>{
 const variants=[
  ['new-client',f=>{f.currentInputs['clients/polyloquy/lib/new.dart']='5'.repeat(64);}],
  ['deleted-client',f=>{delete f.currentInputs['clients/polyloquy/lib/native_auth.dart'];}],
  ['changed-client',f=>{f.currentInputs['clients/polyloquy/lib/native_auth.dart']='5'.repeat(64);}],
  ['compiler',f=>{f.compilerSha256='0'.repeat(64);}],['args',f=>{f.compileArgs=[...f.compileArgs,'--other'];}],
  ['kernel',f=>{f.kernelSha256='0'.repeat(64);}],['packages',f=>{f.packageConfigSha256='0'.repeat(64);}],
  ['snapshot',f=>{f.snapshotSha256='0'.repeat(64);}],['run-binding',f=>{f.runId='foreign-run';}],
  ['prior-failed',f=>{f.prior.spawns[0].code=1;}],['prior-timeout',f=>{f.prior.spawns[0].timedOut=true;}],
  ['prior-provider',f=>{f.prior.fixtureSetupAttempted=true;}],['prior-drift',f=>{f.prior.sourceDrift=['changed'];}],
 ];
 for(const [name,change] of variants)await t.test(name,()=>{const f=compileFixture();change(f);assert.throws(()=>validateCompiledProbeReceipt(f));});
});
