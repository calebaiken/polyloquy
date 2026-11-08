// Local lab evidence admission. This grants no application/session authority.
import {readFileSync,statSync,realpathSync,readdirSync,createReadStream} from 'node:fs';
import {resolve,relative,dirname,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {validateBackendCorrespondenceV3} from './native-keycloak-backend-v3.mjs';
const ensure=(ok,code)=>{if(!ok)throw Error(code);};
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export async function fileDigest(path){const hash=createHash('sha256');for await(const part of createReadStream(path,{highWaterMark:65536}))hash.update(part);return hash.digest('hex');}
function contained(root,path){const delta=relative(root,realpathSync(path));ensure(delta!==''&&!delta.startsWith('..'+sep)&&delta!=='..'&&!isAbsolute(delta),'RECEIPT_PATH_ESCAPE');return realpathSync(path);}
function local(root,path){ensure(typeof path==='string'&&path.length<=512&&!isAbsolute(path)&&!/[\\:\x00]/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'),'RECEIPT_PATH');return contained(root,resolve(root,path));}
function json(path){ensure(statSync(path).size<=2*1024*1024,'RECEIPT_SIZE');return JSON.parse(readFileSync(path,'utf8'));}
const pathKey=path=>process.platform==='win32'?path.toLowerCase():path;
function list(value,label){ensure(Array.isArray(value)&&value.length>0&&value.length<=1024,label);const seen=new Set();for(const item of value){ensure(item&&typeof item.path==='string'&&hex(item.sha256)&&!seen.has(pathKey(item.path)),label);seen.add(pathKey(item.path));}return value;}
function sameSet(a,b,code){ensure(a.length===b.length&&new Set(a).size===a.length&&a.every(item=>b.includes(item)),code);}
function enumerate(root,folder,accept=()=>true){const files=[];for(const item of readdirSync(local(root,folder),{withFileTypes:true})){const path=folder+'/'+item.name;if(item.isDirectory())files.push(...enumerate(root,path,accept));else{local(root,path);if(accept(path))files.push(path);}}return files.sort();}
const runtimePath=path=>/^(server|shared|tests|web)\//.test(path)||['package.json','package-lock.json','tsconfig.json','tsconfig.server.json','vite.config.ts','scripts/export-native-setup.mjs'].includes(path);
const receiptRoles={
 'tests-v2':{heap:128,physical:256,commit:768,seconds:180},
 'typecheck-v2':{heap:384,physical:512,commit:1024,seconds:60,args:['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.json']},
 'web-v1':{heap:192,physical:256,commit:512,seconds:60,args:['node_modules/vite/bin/vite.js','build']},
 'server-v1':{heap:384,physical:512,commit:1024,seconds:60,args:['node_modules/typescript/bin/tsc','-p','tsconfig.server.json']},
};
/** Explicit schema2 currently records these named completed build phases. New
 * evidence formats need a reviewed schema change, not a test-count fallback. */
export async function validateBackendCorrespondence({root,receiptPath,expectedSha256,nodeExecutable=process.execPath}){
 root=realpathSync(root);ensure(hex(expectedSha256),'BACKEND_EXPECTED_SHA');
 const receipt=contained(root,receiptPath);ensure(relative(root,receipt).split(sep).join('/').startsWith('docs/local/'),'BACKEND_RECEIPT_LOCATION');
 ensure(await fileDigest(receipt)===expectedSha256,'BACKEND_RECEIPT_HASH');const data=json(receipt),folder=dirname(receipt);
 if(data.schemaVersion===3)return validateBackendCorrespondenceV3({root,receiptPath,expectedSha256,nodeExecutable});
 ensure(data.schemaVersion===2&&data.schema===6&&data.status==='PUBLISHED_LOCAL_COMPONENT_CORRESPONDENCE_NOT_NATIVE_ACCEPTANCE'&&/^[a-f0-9]{40}$/.test(data.head),'BACKEND_RECEIPT_STATE');
 const inputs=list(data.inputs,'BACKEND_INPUTS'),outputs=list(data.outputs,'BACKEND_OUTPUTS');
 ensure(data.inputCount===inputs.length&&data.outputCount===outputs.length,'BACKEND_COUNTS');
 ensure(inputs.every(item=>runtimePath(item.path)||item.path.startsWith('docs/')),'BACKEND_INPUT_SCOPE');
 for(const item of [...inputs,...outputs])ensure(await fileDigest(local(root,item.path))===item.sha256,'BACKEND_FILE_DRIFT');
 const runtime=inputs.filter(item=>runtimePath(item.path)),recordedRuntime=list(data.runtimeInputs,'BACKEND_RUNTIME_INPUTS');
 sameSet(recordedRuntime.map(item=>item.path),runtime.map(item=>item.path),'BACKEND_RUNTIME_SET');
 ensure(recordedRuntime.every(item=>runtime.some(other=>other.path===item.path&&other.sha256===item.sha256)),'BACKEND_RUNTIME_HASHES');
 const metaInputs=list(data.metadataAndControlInputs,'BACKEND_CONTROL_INPUTS');sameSet(metaInputs.map(item=>item.path),inputs.filter(item=>!runtimePath(item.path)).map(item=>item.path),'BACKEND_CONTROL_SET');ensure(metaInputs.every(item=>inputs.some(other=>other.path===item.path&&other.sha256===item.sha256)),'BACKEND_CONTROL_HASHES');
 const required=['package.json','package-lock.json','tsconfig.json','tsconfig.server.json','vite.config.ts','scripts/export-native-setup.mjs',...['server','shared','tests','web'].flatMap(dir=>enumerate(root,dir,path=>/\.(ts|tsx|json|html|css)$/.test(path)))];
 sameSet(runtime.map(item=>item.path),required,'BACKEND_SOURCE_SET');
 const compiled=outputs.filter(item=>/^dist\/(server|shared)\//.test(item.path));
 sameSet(outputs.map(item=>item.path),enumerate(root,'dist'),'BACKEND_COMPILED_SET');
 ensure(outputs.every(item=>item.path.startsWith('dist/'))&&hex(data.nodeExeSha256)&&await fileDigest(nodeExecutable)===data.nodeExeSha256,'BACKEND_NODE_OR_OUTPUT_SCOPE');
 const freeze=contained(root,resolve(folder,data.currentMetadataFreeze));ensure(await fileDigest(freeze)===data.currentMetadataFreezeSha256,'BACKEND_METADATA_FREEZE_HASH');
 const frozen=list(json(freeze).inputs,'BACKEND_METADATA_INPUTS');sameSet(frozen.map(item=>item.path),inputs.map(item=>item.path),'BACKEND_METADATA_SET');ensure(frozen.every(item=>inputs.some(other=>other.path===item.path&&other.sha256===item.sha256)),'BACKEND_METADATA_HASHES');
 const metadataPath=local(root,data.metadataReview?.path);ensure(await fileDigest(metadataPath)===data.metadataReview.sha256,'BACKEND_METADATA_REVIEW_HASH');
 const metadata=json(metadataPath);ensure(metadata.verdict==='PASS_DOCUMENTATION_ONLY_METADATA'&&metadata.sourceRevision?.inputMismatches===0&&metadata.sourceRevision.compiledOutputMismatches===0&&metadata.sourceRevision.sutTestDependencyBuildByteChanges===false,'BACKEND_METADATA_REVIEW');
 ensure(metadata.sourceRevision.inputs===inputs.length&&metadata.sourceRevision.compiledOutputs===outputs.length&&metadata.sourceRevision.finalMetadataFreezeSha256===data.currentMetadataFreezeSha256,'BACKEND_METADATA_CORRESPONDENCE');
 const runtimeFreeze=contained(root,resolve(folder,data.runtimeFreeze));ensure(await fileDigest(runtimeFreeze)===data.runtimeFreezeSha256,'BACKEND_RUNTIME_FREEZE_HASH');
 const executionSnapshot=json(runtimeFreeze),executedInputs=list(executionSnapshot.inputs,'BACKEND_EXECUTED_INPUTS').filter(item=>runtimePath(item.path));sameSet(executedInputs.map(item=>item.path),runtime.map(item=>item.path),'BACKEND_EXECUTED_SET');ensure(executedInputs.every(item=>runtime.some(other=>other.path===item.path&&other.sha256===item.sha256)),'BACKEND_EXECUTED_HASHES');
 const evidenceFiles=[{path:receipt,sha256:expectedSha256},{path:freeze,sha256:data.currentMetadataFreezeSha256},{path:runtimeFreeze,sha256:data.runtimeFreezeSha256},{path:metadataPath,sha256:data.metadataReview.sha256}];
 ensure(Array.isArray(data.checks)&&data.checks.length===4,'BACKEND_CHECKS');sameSet(data.checks.map(item=>item.name),Object.keys(receiptRoles),'BACKEND_CHECK_ROLE_SET');
 let testReceipt,testOutput;
 for(const check of data.checks){
  const role=receiptRoles[check.name];const receiptFile=contained(root,resolve(folder,check.name+'.json')),stdout=contained(root,resolve(folder,check.name+'.stdout.log')),stderr=contained(root,resolve(folder,check.name+'.stderr.log'));
  ensure(hex(check.receiptSha256)&&hex(check.stdoutSha256)&&hex(check.stderrSha256)&&await fileDigest(receiptFile)===check.receiptSha256&&await fileDigest(stdout)===check.stdoutSha256&&await fileDigest(stderr)===check.stderrSha256,'BACKEND_RAW_HASH');
  const row=json(receiptFile);ensure(row.result==='PASS'&&row.exitCode===0&&row.heapMiB===role.heap&&row.minimumPhysicalMiB>=role.physical&&row.minimumCommitMiB>=role.commit&&row.physicalMiB>=row.minimumPhysicalMiB&&row.commitMiB>=row.minimumCommitMiB&&row.seconds>0&&row.seconds<=role.seconds&&Number.isSafeInteger(row.pid)&&row.pid>0&&Number.isFinite(Date.parse(row.createdAtUtc)),'BACKEND_RAW_RESULT_OR_GUARD');
  ensure(Number.isFinite(Date.parse(executionSnapshot.atUtc))&&Date.parse(executionSnapshot.atUtc)<=Date.parse(row.createdAtUtc),'BACKEND_PRE_RUN_FREEZE_TIME');
  evidenceFiles.push({path:receiptFile,sha256:check.receiptSha256},{path:stdout,sha256:check.stdoutSha256},{path:stderr,sha256:check.stderrSha256});
  if(role.args)ensure(JSON.stringify(row.arguments)===JSON.stringify(role.args),'BACKEND_RAW_COMMAND');
  const rowInputs=list(row.inputs??row.inputsBefore,'BACKEND_CHECK_INPUTS');for(const item of rowInputs)ensure(await fileDigest(local(root,item.path))===item.sha256,'BACKEND_CHECK_INPUT_DRIFT');
  // Original tests/full compiler receipts captured TS/JSON and the fixed configs;
  // Vite config and HTML/CSS are additionally bound by the pre-run runtime freeze
  // and the two build receipts. Do not rewrite old receipts to claim otherwise.
  const phaseRequired=role.args&&check.name!=='typecheck-v2'?required:required.filter(path=>path!=='vite.config.ts'&&!/\.(html|css)$/.test(path));
  ensure(phaseRequired.every(path=>rowInputs.some(item=>item.path===path)),'BACKEND_CHECK_SOURCE_COVERAGE');
  if(check.name==='tests-v2'){testReceipt=row;ensure(statSync(stdout).size<=2*1024*1024,'BACKEND_TEST_LOG_SIZE');testOutput=readFileSync(stdout,'utf8');}
 }
 const testFiles=readdirSync(local(root,'tests'),{withFileTypes:true}).filter(item=>item.isFile()&&item.name.endsWith('.test.ts')).map(item=>'tests/'+item.name).sort();
 ensure(testFiles.length>0&&JSON.stringify(testReceipt.arguments.slice(0,4))===JSON.stringify(['--import','tsx','--test','--test-concurrency=1']),'BACKEND_TEST_COMMAND');
 sameSet(testReceipt.arguments.slice(4),testFiles,'BACKEND_TEST_FILE_SET');
 const metrics={};for(const key of ['tests','pass','fail','cancelled','skipped','todo']){const matches=[...testOutput.matchAll(new RegExp('^ℹ '+key+' (\\d+)\\r?$','gm'))];ensure(matches.length===1,'BACKEND_RAW_TEST_METRIC');metrics[key]=Number(matches[0][1]);}
 // This schema is the Node spec reporter's completed all-pass run. Bind the
 // summary to its individual result rows, not an arbitrary minimum count.
 const passedRows=[...testOutput.matchAll(/^\s*✔ .+ \(\d+(?:\.\d+)?ms\)\r?$/gm)].length;
 ensure(Number.isSafeInteger(metrics.tests)&&metrics.tests>=testFiles.length&&metrics.tests===metrics.pass&&passedRows===metrics.pass&&metrics.fail===0&&metrics.cancelled===0&&metrics.skipped===0&&metrics.todo===0&&['tests','pass','fail','cancelled','skipped'].every(key=>data.tests?.[key]===metrics[key]),'BACKEND_RAW_TEST_FAILURE');
 const auditPath=contained(root,resolve(folder,data.audit?.receipt));ensure(await fileDigest(auditPath)===data.audit.receiptSha256,'BACKEND_AUDIT_HASH');const audit=json(auditPath);
 ensure(audit.result==='PASS'&&audit.exitCode===0&&audit.vulnerabilities?.total===0&&audit.packageSha256===inputs.find(item=>item.path==='package.json')?.sha256&&audit.lockSha256===inputs.find(item=>item.path==='package-lock.json')?.sha256,'BACKEND_AUDIT_RESULT');
 const auditStdout=contained(root,resolve(folder,'audit-direct-v1.stdout.json'));ensure(await fileDigest(auditStdout)===data.audit.stdoutSha256&&json(auditStdout).metadata?.vulnerabilities?.total===0,'BACKEND_AUDIT_RAW');
 evidenceFiles.push({path:auditPath,sha256:data.audit.receiptSha256},{path:auditStdout,sha256:data.audit.stdoutSha256});
 return Object.freeze({receiptPath:receipt,receiptSha256:expectedSha256,backendRevision:data.head,sourceFiles:runtime.length,metadataFiles:inputs.length-runtime.length,compiledFiles:compiled.length,allOutputs:outputs.length,tests:metrics.tests,frozenInputs:inputs,frozenOutputs:outputs,evidenceFiles,result:'EXACT_CURRENT_RAW_EVIDENCE_AND_INPUT_OUTPUT_SETS'});
}

export function validateCompiledProbeReceipt({prior,currentInputs,compiler,compilerSha256,compileArgs,kernelSha256,packageConfigSha256,snapshotSha256,runId}){
 // The original compile-only format predates fixtureSetupAttempted. Admit
 // absence only with its complete, untouched compile-only evidence shape.
 const ledgerKeys=Array.from({length:14},(_,i)=>'NK'+String(i+1).padStart(2,'0'));
 const legacyCompileOnly=prior&&!Object.hasOwn(prior,'fixtureSetupAttempted')&&Array.isArray(prior.cases)&&prior.cases.length===0&&prior.requiredLedger&&Object.keys(prior.requiredLedger).length===14&&ledgerKeys.every(key=>prior.requiredLedger[key]?.result==='NOT_RUN'&&Array.isArray(prior.requiredLedger[key].observations)&&prior.requiredLedger[key].observations.length===0)&&Array.isArray(prior.resources)&&prior.resources.length===1&&prior.resources[0].stage==='compile'&&prior.resources[0].limits?.heapMiB===768&&prior.resources[0].limits.physicalMiB===1024&&prior.resources[0].limits.commitMiB===2048&&prior.resources[0].limits.diskGiB===4&&prior.resources[0].limits.seconds===120&&prior.resources[0].physicalMiB>=1024&&prior.resources[0].commitMiB>=2048&&prior.resources[0].diskGiB>=4&&['runtimeRoot','fixtureSql','credentialCleanup','archives','startup','reusedKernel'].every(key=>!Object.hasOwn(prior,key));
 ensure(prior&&prior.runId===runId&&/^[a-f0-9]{40}$/.test(prior.baseRevision)&&prior.status==='COMPILED_NOT_EXECUTED'&&prior.cleanup==='NO_PROVIDER_SPAWNED'&&(prior.fixtureSetupAttempted===false||legacyCompileOnly)&&['sourceDrift','compiledDrift','binaryDrift'].every(key=>Array.isArray(prior[key])&&prior[key].length===0)&&Array.isArray(prior.spawns)&&prior.spawns.length===1,'COMPILED_RECEIPT_STATE');
 const child=prior.spawns[0];ensure(child.label==='compile'&&child.result==='CLOSED'&&child.code===0&&!child.timedOut&&!child.spawnError&&child.executable===compiler&&child.executableSha256===compilerSha256&&JSON.stringify(child.args)===JSON.stringify(compileArgs),'COMPILED_TOOLCHAIN_ARGUMENTS');
 ensure(hex(kernelSha256)&&prior.dillSha256===kernelSha256&&prior.packageConfigSha256===packageConfigSha256&&prior.snapshotSha256===snapshotSha256,'COMPILED_KERNEL_OR_PACKAGES');
 const current=Object.entries(currentInputs).filter(([path])=>path.startsWith('clients/polyloquy/')),old=Object.entries(prior.inputs??{}).filter(([path])=>path.startsWith('clients/polyloquy/'));
 ensure(current.length>=2&&current.every(([,digest])=>hex(digest)),'COMPILED_CLIENT_INPUTS');sameSet(current.map(([path])=>path),old.map(([path])=>path),'COMPILED_CLIENT_PATH_SET');ensure(current.every(([path,digest])=>prior.inputs[path]===digest),'COMPILED_CLIENT_INPUT_DRIFT');
 return Object.freeze({priorCompileRevision:prior.baseRevision,matchedClientInputs:current.length,scope:'Exact client/toolchain/arguments/kernel only; current backend is independently bound, whole HEAD equality is not inferred'});
}

// Finalization must retain a terminal report even if a frozen file disappears
// or becomes unreadable. Each entry is inspected independently.
export async function inspectFrozenFiles(entries,digest=fileDigest){
 const drift=[],unavailable=[];
 for(const [path,expected] of entries){try{if(await digest(path)!==expected)drift.push(path);}catch{unavailable.push(path);}}
 return {drift,unavailable};
}
