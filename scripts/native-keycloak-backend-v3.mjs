// Local lab evidence admission only. It grants no application/session authority.
// Schema2 remains in native-keycloak-correspondence.mjs without relaxed rules.
import {readFileSync,statSync,lstatSync,realpathSync,readdirSync,createReadStream} from 'node:fs';
import {resolve,relative,dirname,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';

const demand=(value,code)=>{if(!value)throw Error('BACKEND_V3_'+code);};
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const key=value=>process.platform==='win32'?value.toLowerCase():value;
const integer=value=>Number.isSafeInteger(value)&&value>0;
const timestamp=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z$/.test(value)&&Number.isFinite(Date.parse(value));
const requiredConfigs=['package.json','package-lock.json','tsconfig.json','tsconfig.server.json','vite.config.ts','scripts/export-native-setup.mjs'];
const runtimePath=path=>/^(server|shared|tests|web)\//.test(path)||requiredConfigs.includes(path);
const roles={
  tests:{phase:'full',heap:128,physical:512,commit:2048,seconds:240},
  typecheck:{phase:'typecheck',heap:384,physical:512,commit:1024,seconds:60,args:['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.json']},
  web:{phase:'web',heap:192,physical:256,commit:512,seconds:60,args:['node_modules/vite/bin/vite.js','build']},
  server:{phase:'server',heap:384,physical:512,commit:1024,seconds:60,args:['node_modules/typescript/bin/tsc','-p','tsconfig.server.json']},
};

async function digest(path){const hash=createHash('sha256');for await(const part of createReadStream(path,{highWaterMark:65536}))hash.update(part);return hash.digest('hex');}
function spelling(path){return typeof path==='string'&&path.length>0&&path.length<=512&&!isAbsolute(path)&&!/[\\:\x00]/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..');}
function inside(root,path){const delta=relative(root,path);return delta!==''&&delta!=='..'&&!delta.startsWith('..'+sep)&&!isAbsolute(delta);}
function local(root,path,directory=false){
  demand(spelling(path),'PATH');
  let cursor=root;
  for(const component of path.split('/')){
    cursor=resolve(cursor,component);
    demand(!lstatSync(cursor).isSymbolicLink(),'LINK');
  }
  const canonical=realpathSync(cursor),stat=statSync(canonical);
  demand(inside(root,canonical)&&(directory?stat.isDirectory():stat.isFile()&&stat.nlink===1),'PATH_OR_TYPE');
  return canonical;
}
function json(path){demand(statSync(path).size<=2*1024*1024,'JSON_SIZE');return JSON.parse(readFileSync(path,'utf8'));}
function list(value,label){
  demand(Array.isArray(value)&&value.length>0&&value.length<=1024,label);
  const seen=new Set();
  for(const row of value){demand(row&&spelling(row.path)&&hex(row.sha256)&&!seen.has(key(row.path)),label);seen.add(key(row.path));}
  return value;
}
function sameSet(left,right,label){demand(left.length===right.length&&new Set(left).size===left.length&&left.every(item=>right.includes(item)),label);}
function samePairs(left,right,label){sameSet(left.map(row=>row.path),right.map(row=>row.path),label);demand(left.every(row=>right.some(other=>other.path===row.path&&other.sha256===row.sha256)),label);}
function enumerate(root,folder,accept=()=>true){
  const files=[];
  for(const item of readdirSync(local(root,folder,true),{withFileTypes:true})){
    const path=folder+'/'+item.name;
    if(item.isDirectory())files.push(...enumerate(root,path,accept));
    else {local(root,path);if(accept(path))files.push(path);}
  }
  return files.sort();
}
function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(name=>JSON.stringify(name)+':'+canonical(value[name])).join(',')+'}';
  return JSON.stringify(value);
}
export function backendV3EvidencePayloadSha256(data){
  const {metadataReview:omitted,...payload}=data;void omitted;
  return createHash('sha256').update(canonical(payload)).digest('hex');
}
function metadataDifference(before,after){
  const old=new Map(before.filter(row=>!runtimePath(row.path)).map(row=>[row.path,row.sha256]));
  const current=new Map(after.filter(row=>!runtimePath(row.path)).map(row=>[row.path,row.sha256]));
  const changes=[];
  for(const path of [...new Set([...old.keys(),...current.keys()])].sort()){
    const beforeSha256=old.get(path)??null,afterSha256=current.get(path)??null;
    if(beforeSha256!==afterSha256){demand(/^docs\/.+\.md$/.test(path),'NON_DOCUMENTATION_CHANGE');changes.push({path,beforeSha256,afterSha256});}
  }
  return changes;
}

export async function validateBackendCorrespondenceV3({root,receiptPath,expectedSha256,nodeExecutable=process.execPath}){
  root=realpathSync(root);
  demand(hex(expectedSha256),'EXPECTED_SHA');
  demand(typeof receiptPath==='string'&&isAbsolute(receiptPath)&&!receiptPath.split(/[\\/]/).some(part=>part==='.'||part==='..'),'RECEIPT_ARGUMENT');
  const relativeReceipt=relative(root,resolve(receiptPath)).split(sep).join('/');
  demand(relativeReceipt.startsWith('docs/local/'),'LOCATION');
  const receipt=local(root,relativeReceipt),folder=dirname(receipt);
  demand(await digest(receipt)===expectedSha256,'MANIFEST_HASH');
  const data=json(receipt);
  demand(data.schemaVersion===3&&data.schema===7&&data.status==='VERIFIED_LOCAL_COMPONENT_CORRESPONDENCE_NOT_NATIVE_ACCEPTANCE'&&/^[a-f0-9]{40}$/.test(data.head),'STATE');
  const evidence=new Map();
  async function bound(base,path,sha256){
    demand(hex(sha256),'EVIDENCE_SHA');
    const file=local(base,path);
    demand(await digest(file)===sha256,'EVIDENCE_HASH');
    const prior=evidence.get(key(file));demand(!prior||prior.sha256===sha256,'EVIDENCE_ALIAS');
    evidence.set(key(file),{path:file,sha256});return file;
  }
  evidence.set(key(receipt),{path:receipt,sha256:expectedSha256});
  const inputs=list(data.inputs,'INPUTS'),outputs=list(data.outputs,'OUTPUTS');
  demand(data.inputCount===inputs.length&&data.outputCount===outputs.length,'COUNTS');
  demand(inputs.every(row=>runtimePath(row.path)||row.path.startsWith('docs/')),'INPUT_SCOPE');
  for(const row of [...inputs,...outputs])demand(await digest(local(root,row.path))===row.sha256,'CURRENT_FILE_DRIFT');
  const runtime=inputs.filter(row=>runtimePath(row.path));
  samePairs(list(data.runtimeInputs,'RUNTIME_INPUTS'),runtime,'RUNTIME_PAIRS');
  samePairs(list(data.metadataAndControlInputs,'METADATA_INPUTS'),inputs.filter(row=>!runtimePath(row.path)),'METADATA_PAIRS');
  const required=[...requiredConfigs,...['server','shared','tests','web'].flatMap(dir=>enumerate(root,dir,path=>/\.(ts|tsx|json|html|css)$/.test(path)))];
  sameSet(runtime.map(row=>row.path),required,'SOURCE_SET');
  demand(outputs.every(row=>row.path.startsWith('dist/')),'OUTPUT_SCOPE');
  sameSet(outputs.map(row=>row.path),enumerate(root,'dist'),'OUTPUT_SET');
  const compiled=outputs.filter(row=>/^dist\/(server|shared)\//.test(row.path));demand(compiled.length>0,'COMPILED');
  const node=realpathSync(nodeExecutable);
  demand(hex(data.nodeExeSha256)&&await digest(node)===data.nodeExeSha256,'NODE_HASH');
  const finalFreezeFile=await bound(folder,data.currentMetadataFreeze,data.currentMetadataFreezeSha256);
  const finalFreeze=json(finalFreezeFile);samePairs(list(finalFreeze.inputs,'FINAL_INPUTS'),inputs,'FINAL_PAIRS');
  const baselineFile=await bound(folder,data.runtimeFreeze,data.runtimeFreezeSha256),baseline=json(baselineFile);
  const historical=new Map();
  function acceptFreeze(freeze,sha256){
    const rows=list(freeze.inputs,'HISTORICAL_INPUTS');
    demand(timestamp(freeze.atUtc),'FREEZE_TIME');
    demand(rows.every(row=>runtimePath(row.path)||row.path.startsWith('docs/')),'HISTORICAL_SCOPE');
    samePairs(rows.filter(row=>runtimePath(row.path)),runtime,'EXECUTED_RUNTIME');
    historical.set(sha256,rows);return rows;
  }
  acceptFreeze(baseline,data.runtimeFreezeSha256);
  demand(Array.isArray(data.checks)&&data.checks.length===4,'CHECKS');
  sameSet(data.checks.map(check=>check.name),Object.keys(roles),'ROLE_SET');
  const roleArtifacts=new Set();let fullReceipt,fullLog;
  for(const check of data.checks){
    const fields=['name','receiptPath','receiptSha256','stdoutPath','stdoutSha256','stderrPath','stderrSha256','controlPath','controlSha256','preRunFreezePath','preRunFreezeSha256'];
    sameSet(Object.keys(check),fields,'DESCRIPTOR_FIELDS');
    const role=roles[check.name];
    const raw=await bound(folder,check.receiptPath,check.receiptSha256);
    const stdout=await bound(folder,check.stdoutPath,check.stdoutSha256),stderr=await bound(folder,check.stderrPath,check.stderrSha256);
    for(const file of [raw,stdout,stderr]){demand(!roleArtifacts.has(key(file)),'REUSED_ROLE_ARTIFACT');roleArtifacts.add(key(file));}
    await bound(folder,check.controlPath,check.controlSha256);
    const freeze=json(await bound(folder,check.preRunFreezePath,check.preRunFreezeSha256));
    const frozen=acceptFreeze(freeze,check.preRunFreezeSha256),row=json(raw);
    demand(row.phase===role.phase&&row.result==='PASS'&&row.exitCode===0&&row.childStarted===true&&row.terminal===true&&row.timedOut===false&&row.spawnError===false&&row.outputError===false,'RAW_LIFECYCLE');
    demand(Array.isArray(row.sourceDrift)&&row.sourceDrift.length===0,'RAW_DRIFT');
    demand(integer(row.pid)&&timestamp(row.atUtc)&&timestamp(row.createdAtUtc)&&timestamp(row.closedAtUtc)&&Number.isFinite(row.durationMs)&&row.durationMs>0&&row.durationMs<=row.seconds*1000,'RAW_IDENTITY_TIME');
    demand(Date.parse(freeze.atUtc)<=Date.parse(row.atUtc)&&Date.parse(row.atUtc)<=Date.parse(row.createdAtUtc)&&Date.parse(row.createdAtUtc)<=Date.parse(row.closedAtUtc),'PRE_START_TIME');
    demand(row.heapMiB===role.heap&&integer(row.minimumPhysicalMiB)&&integer(row.minimumCommitMiB)&&integer(row.physicalMiB)&&integer(row.commitMiB)&&row.minimumPhysicalMiB>=role.physical&&row.minimumCommitMiB>=role.commit&&row.physicalMiB>=row.minimumPhysicalMiB&&row.commitMiB>=row.minimumCommitMiB&&row.seconds===role.seconds,'RAW_GUARD');
    demand(typeof row.nodeExecutable==='string'&&realpathSync(row.nodeExecutable)===node&&row.nodeExeSha256===data.nodeExeSha256&&row.controlSha256===check.controlSha256&&row.sourceFreezeSha256===check.preRunFreezeSha256,'RAW_TOOL_CONTROL');
    samePairs(list(row.inputs,'RAW_INPUTS'),frozen,'RAW_FREEZE_PAIRS');
    demand(Array.isArray(row.arguments)&&row.arguments.every(value=>typeof value==='string'),'RAW_ARGUMENTS');
    if(role.args)demand(JSON.stringify(row.arguments)===JSON.stringify(role.args),'RAW_COMMAND');
    if(check.name==='tests'){demand(statSync(stdout).size<=2*1024*1024,'LOG_SIZE');fullReceipt=row;fullLog=readFileSync(stdout,'utf8');}
    void stderr;
  }
  const testFiles=enumerate(root,'tests',path=>path.endsWith('.test.ts'));
  demand(testFiles.length>0&&JSON.stringify(fullReceipt.arguments.slice(0,4))===JSON.stringify(['--import','tsx','--test','--test-concurrency=1']),'TEST_COMMAND');
  sameSet(fullReceipt.arguments.slice(4),testFiles,'TEST_FILE_SET');
  const metrics={};
  for(const name of ['tests','pass','fail','cancelled','skipped','todo']){
    const found=[...fullLog.matchAll(new RegExp('^ℹ '+name+' (\\d+)\\r?$','gm'))];
    demand(found.length===1,'TEST_METRIC');metrics[name]=Number(found[0][1]);
  }
  const passingRows=[...fullLog.matchAll(/^\s*✔ .+ \(\d+(?:\.\d+)?ms\)\r?$/gm)].length;
  demand(integer(metrics.tests)&&metrics.tests>=testFiles.length&&metrics.tests===metrics.pass&&metrics.pass===passingRows&&['fail','cancelled','skipped','todo'].every(name=>metrics[name]===0)&&Object.keys(metrics).every(name=>data.tests?.[name]===metrics[name]),'TEST_RESULT');
  const auditPath=await bound(folder,data.audit?.receiptPath,data.audit?.receiptSha256);
  const auditRawPath=await bound(folder,data.audit?.stdoutPath,data.audit?.stdoutSha256),audit=json(auditPath);
  demand(audit.result==='PASS'&&audit.exitCode===0&&audit.vulnerabilities?.total===0&&json(auditRawPath).metadata?.vulnerabilities?.total===0&&audit.packageSha256===inputs.find(row=>row.path==='package.json')?.sha256&&audit.lockSha256===inputs.find(row=>row.path==='package-lock.json')?.sha256,'AUDIT');
  demand(typeof data.metadataReview?.path==='string'&&data.metadataReview.path.startsWith('docs/local/'),'REVIEW_LOCATION');
  const review=json(await bound(root,data.metadataReview.path,data.metadataReview.sha256));
  demand(review.schemaVersion===3&&review.verdict==='PASS_DOCUMENTATION_ONLY_METADATA_V3'&&review.separateContext===true&&typeof review.reviewer==='string'&&review.reviewer.length>0&&review.reviewer.length<=160&&review.evidencePayloadSha256===backendV3EvidencePayloadSha256(data),'REVIEW_PAYLOAD');
  const changes=[...historical].sort(([left],[right])=>left.localeCompare(right)).map(([preRunFreezeSha256,rows])=>({preRunFreezeSha256,changes:metadataDifference(rows,inputs)}));
  demand(canonical(review.metadataChanges)===canonical(changes),'REVIEW_METADATA_MAPPING');
  demand(review.sourceRevision?.finalMetadataFreezeSha256===data.currentMetadataFreezeSha256&&review.sourceRevision.inputs===inputs.length&&review.sourceRevision.compiledOutputs===outputs.length&&review.sourceRevision.inputMismatches===0&&review.sourceRevision.compiledOutputMismatches===0&&review.sourceRevision.runtimeByteChanges===false,'REVIEW_CORRESPONDENCE');
  return Object.freeze({receiptPath:receipt,receiptSha256:expectedSha256,backendRevision:data.head,sourceFiles:runtime.length,metadataFiles:inputs.length-runtime.length,compiledFiles:compiled.length,allOutputs:outputs.length,tests:metrics.tests,frozenInputs:inputs,frozenOutputs:outputs,evidenceFiles:[...evidence.values()],result:'EXACT_CURRENT_RAW_EVIDENCE_AND_INPUT_OUTPUT_SETS'});
}
