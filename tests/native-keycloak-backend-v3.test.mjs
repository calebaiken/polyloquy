// Structural validator fixtures only. Their fake compiler/process receipts are
// never execution evidence. No provider, application or executable is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,rmSync,realpathSync,symlinkSync} from 'node:fs';
import {resolve,join,dirname,basename,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {validateBackendCorrespondence} from '../scripts/native-keycloak-correspondence.mjs';
import {backendV3EvidencePayloadSha256} from '../scripts/native-keycloak-backend-v3.mjs';

const app=resolve(import.meta.dirname,'..');
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const load=path=>JSON.parse(readFileSync(path,'utf8'));
function fixture(t){
  const parent=realpathSync(join(app,'docs/local')),root=mkdtempSync(join(parent,'backend-v3-fixture-'));
  t.after(()=>{assert(realpathSync(root).startsWith(parent+sep)&&basename(root).startsWith('backend-v3-fixture-'));rmSync(root,{recursive:true,force:true});});
  const put=(path,value)=>{mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),typeof value==='string'?value:JSON.stringify(value));};
  const source=['package.json','package-lock.json','tsconfig.json','tsconfig.server.json','vite.config.ts','scripts/export-native-setup.mjs','server/a.ts','shared/a.ts','tests/a.test.ts','web/a.tsx','docs/STATUS.md'];
  for(const path of source)put(path,'synthetic structural source '+path);
  const row=path=>({path,sha256:digest(join(root,path))});
  const inputs=source.map(row),outputs=['dist/server/a.js','dist/shared/a.js','dist/web/index.html'];
  for(const path of outputs)put(path,'synthetic unexecuted output '+path);
  put('tools/node.exe','Synthetic file: never an executable or a real Node receipt');
  const nodeExecutable=join(root,'tools/node.exe'),nodeExeSha256=digest(nodeExecutable);
  const folder='docs/local/evidence',control='synthetic-control.ps1';
  put(folder+'/'+control,'# Synthetic control, never executed');
  const controlSha256=digest(join(root,folder,control));
  const frozen={atUtc:'2026-01-01T00:00:00.000Z',inputs};
  put(folder+'/before.json',frozen);put(folder+'/final.json',frozen);
  let frozenSha256=digest(join(root,folder,'before.json'));
  const commands={tests:['--import','tsx','--test','--test-concurrency=1','tests/a.test.ts'],typecheck:['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.json'],web:['node_modules/vite/bin/vite.js','build'],server:['node_modules/typescript/bin/tsc','-p','tsconfig.server.json']};
  const guards={tests:[128,512,2048,240],typecheck:[384,512,1024,60],web:[192,256,512,60],server:[384,512,1024,60]};
  const checks=[];
  for(const name of Object.keys(commands)){
    const [heapMiB,minimumPhysicalMiB,minimumCommitMiB,seconds]=guards[name];
    const raw={phase:name==='tests'?'full':name,result:'PASS',exitCode:0,childStarted:true,terminal:true,timedOut:false,spawnError:false,outputError:false,sourceDrift:[],pid:1234,atUtc:'2026-01-01T00:00:00.001Z',createdAtUtc:'2026-01-01T00:00:00.002Z',closedAtUtc:'2026-01-01T00:00:00.003Z',durationMs:1,heapMiB,minimumPhysicalMiB,minimumCommitMiB,physicalMiB:minimumPhysicalMiB,commitMiB:minimumCommitMiB,seconds,nodeExecutable,nodeExeSha256,controlSha256,sourceFreezeSha256:frozenSha256,inputs,arguments:commands[name]};
    const receiptPath=name+'-fixture.json',stdoutPath=name+'-fixture.stdout.log',stderrPath=name+'-fixture.stderr.log';
    put(folder+'/'+receiptPath,raw);
    put(folder+'/'+stdoutPath,name==='tests'?'✔ synthetic case (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n':'');
    put(folder+'/'+stderrPath,'');
    checks.push({name,receiptPath,receiptSha256:digest(join(root,folder,receiptPath)),stdoutPath,stdoutSha256:digest(join(root,folder,stdoutPath)),stderrPath,stderrSha256:digest(join(root,folder,stderrPath)),controlPath:control,controlSha256,preRunFreezePath:'before.json',preRunFreezeSha256:frozenSha256});
  }
  put(folder+'/audit.json',{result:'PASS',exitCode:0,vulnerabilities:{total:0},packageSha256:inputs[0].sha256,lockSha256:inputs[1].sha256});
  put(folder+'/audit.stdout.json',{metadata:{vulnerabilities:{total:0}}});
  const data={schemaVersion:3,schema:7,status:'VERIFIED_LOCAL_COMPONENT_CORRESPONDENCE_NOT_NATIVE_ACCEPTANCE',head:'a'.repeat(40),nodeExeSha256,inputs,inputCount:inputs.length,outputs:outputs.map(row),outputCount:outputs.length,runtimeInputs:inputs.filter(item=>!item.path.startsWith('docs/')),metadataAndControlInputs:inputs.filter(item=>item.path.startsWith('docs/')),currentMetadataFreeze:'final.json',currentMetadataFreezeSha256:digest(join(root,folder,'final.json')),runtimeFreeze:'before.json',runtimeFreezeSha256:frozenSha256,checks,tests:{tests:1,pass:1,fail:0,cancelled:0,skipped:0,todo:0},audit:{receiptPath:'audit.json',receiptSha256:digest(join(root,folder,'audit.json')),stdoutPath:'audit.stdout.json',stdoutSha256:digest(join(root,folder,'audit.stdout.json'))},metadataReview:{path:'docs/local/review.json',sha256:'0'.repeat(64)}};
  const path=join(root,folder,'backend.json');
  function save(changeReview=()=>{}){
    const old=new Map(inputs.filter(item=>item.path.startsWith('docs/')).map(item=>[item.path,item.sha256]));
    const current=new Map(data.inputs.filter(item=>item.path.startsWith('docs/')).map(item=>[item.path,item.sha256]));
    const changes=[...new Set([...old.keys(),...current.keys()])].sort().filter(item=>(old.get(item)??null)!==(current.get(item)??null)).map(item=>({path:item,beforeSha256:old.get(item)??null,afterSha256:current.get(item)??null}));
    const review={schemaVersion:3,verdict:'PASS_DOCUMENTATION_ONLY_METADATA_V3',reviewer:'synthetic fixture, no independent execution',separateContext:true,evidencePayloadSha256:backendV3EvidencePayloadSha256(data),metadataChanges:[{preRunFreezeSha256:frozenSha256,changes}],sourceRevision:{finalMetadataFreezeSha256:data.currentMetadataFreezeSha256,inputs:data.inputs.length,compiledOutputs:data.outputs.length,inputMismatches:0,compiledOutputMismatches:0,runtimeByteChanges:false}};
    changeReview(review);put('docs/local/review.json',review);data.metadataReview.sha256=digest(join(root,'docs/local/review.json'));put(folder+'/backend.json',data);
    return {root,receiptPath:path,expectedSha256:digest(path),nodeExecutable};
  }
  function raw(name,change){const check=data.checks.find(item=>item.name===name),file=join(root,folder,check.receiptPath),value=load(file);change(value);writeFileSync(file,JSON.stringify(value));check.receiptSha256=digest(file);}
  function log(change){const check=data.checks[0],file=join(root,folder,check.stdoutPath);writeFileSync(file,change(readFileSync(file,'utf8')));check.stdoutSha256=digest(file);}
  function addNestedTest(){
    const path='tests/nested/b.test.ts';put(path,'synthetic nested current test');inputs.push(row(path));
    data.inputCount=inputs.length;data.runtimeInputs=inputs.filter(item=>!item.path.startsWith('docs/'));
    put(folder+'/before.json',frozen);put(folder+'/final.json',frozen);
    frozenSha256=digest(join(root,folder,'before.json'));
    data.runtimeFreezeSha256=frozenSha256;data.currentMetadataFreezeSha256=frozenSha256;
    for(const check of checks){check.preRunFreezeSha256=frozenSha256;raw(check.name,value=>{value.inputs=inputs;value.sourceFreezeSha256=frozenSha256;});}
  }
  return {root,data,path,folder,put,save,raw,log,addNestedTest};
}

test('schema3 structural fixture admits explicit semantic roles, without claiming real execution',async t=>{
  const f=fixture(t),result=await validateBackendCorrespondence(f.save());
  assert.equal(result.tests,1);assert.equal(result.allOutputs,3);assert.equal(result.result,'EXACT_CURRENT_RAW_EVIDENCE_AND_INPUT_OUTPUT_SETS');
  assert(result.evidenceFiles.some(row=>row.path.endsWith('synthetic-control.ps1')));
  assert(result.evidenceFiles.some(row=>row.path.endsWith('before.json')));
});

test('entrypoint rejects an in-root receipt directory alias before canonicalization hides it',async t=>{
  const f=fixture(t),args=f.save();
  const alias=join(f.root,'docs/local/alias');
  symlinkSync(join(f.root,f.folder),alias,process.platform==='win32'?'junction':'dir');
  args.receiptPath=join(alias,'backend.json');
  await assert.rejects(validateBackendCorrespondence(args),/BACKEND_V3_LINK/);
});

test('explicit absolute receipt arguments reject dot segments before normalization',async t=>{
  const f=fixture(t),args=f.save();
  args.receiptPath=f.root+sep+'docs'+sep+'local'+sep+'evidence'+sep+'..'+sep+'evidence'+sep+'backend.json';
  await assert.rejects(validateBackendCorrespondence(args),/BACKEND_V3_RECEIPT_ARGUMENT/);
});

test('nested current test cannot be present in every frozen input set yet omitted from full arguments',async t=>{
  const f=fixture(t);f.addNestedTest();
  await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_TEST_FILE_SET/);
});

test('the complete nested structural selection admits when its raw rows and summaries agree',async t=>{
  const f=fixture(t);f.addNestedTest();
  f.raw('tests',row=>{row.arguments.push('tests/nested/b.test.ts');});
  f.log(text=>text.replace('✔ synthetic case (1ms)','✔ synthetic case (1ms)\n✔ synthetic nested case (1ms)').replace('ℹ tests 1','ℹ tests 2').replace('ℹ pass 1','ℹ pass 2'));
  f.data.tests.tests=2;f.data.tests.pass=2;
  assert.equal((await validateBackendCorrespondence(f.save())).tests,2);
});

test('schema dispatch and role descriptors refuse aliases, mixed formats and reused artifacts',async t=>{
  const variants=[
    ['old-version',f=>{f.data.schemaVersion=2;}],['string-version',f=>{f.data.schemaVersion='3';}],['future-version',f=>{f.data.schemaVersion=4;}],
    ['inner-schema',f=>{f.data.schema=6;}],['old-status',f=>{f.data.status='PUBLISHED_LOCAL_COMPONENT_CORRESPONDENCE_NOT_NATIVE_ACCEPTANCE';}],
    ['duplicate-family',f=>{f.data.checks[1].name='tests';}],['extra-family',f=>{f.data.checks.push({...f.data.checks[0]});}],
    ['alias-family',f=>{f.data.checks[0].name='full-v1';}],['extra-descriptor',f=>{f.data.checks[0].fallback='old';}],
    ['raw-phase',f=>f.raw('tests',row=>{row.phase='targeted';})],
    ['triple-reuse',f=>{const a=f.data.checks[0],b=f.data.checks[1];b.stdoutPath=a.stdoutPath;b.stdoutSha256=a.stdoutSha256;}],
    ['traversal',f=>{f.data.checks[0].receiptPath='../outside.json';}],
    ['absolute',f=>{f.data.checks[0].controlPath='C:/foreign.ps1';}],
  ];
  for(const [name,change] of variants)await t.test(name,async child=>{const f=fixture(child);change(f);await assert.rejects(validateBackendCorrespondence(f.save()));});
});

test('explicit lifecycle, time, executable, control and stronger prospective floors are required',async t=>{
  const changes=[
    ['failed',row=>{row.result='FAIL';}],['not-started',row=>{row.childStarted=false;}],['terminal-missing',row=>{delete row.terminal;}],
    ['timeout-missing',row=>{delete row.timedOut;}],['timed-out',row=>{row.timedOut=true;}],['spawn-error',row=>{row.spawnError=true;}],['output-error',row=>{row.outputError=true;}],
    ['drift-null',row=>{row.sourceDrift=null;}],['drift-nonempty',row=>{row.sourceDrift=['server/a.ts'];}],['zero-pid',row=>{row.pid=0;}],
    ['late-freeze',row=>{row.atUtc='2025-01-01T00:00:00.000Z';}],['late-preflight',row=>{row.atUtc='2027-01-01T00:00:00.000Z';}],
    ['lower-physical',row=>{row.minimumPhysicalMiB=256;}],['lower-commit',row=>{row.minimumCommitMiB=768;}],['below-commit',row=>{row.commitMiB=2047;}],
    ['wrong-heap',row=>{row.heapMiB=192;}],['extended-deadline',row=>{row.seconds=241;}],['duration-overrun',row=>{row.durationMs=240001;}],
    ['short-declared-deadline',row=>{row.seconds=1;row.durationMs=100000;}],
    ['missing-node-hash',row=>{delete row.nodeExeSha256;}],['node-hash',row=>{row.nodeExeSha256='0'.repeat(64);}],['control-hash',row=>{row.controlSha256='0'.repeat(64);}],
    ['freeze-hash',row=>{row.sourceFreezeSha256='0'.repeat(64);}],['omitted-raw-metadata',row=>{row.inputs=row.inputs.filter(item=>!item.path.startsWith('docs/'));}],
  ];
  for(const [name,change] of changes)await t.test(name,async child=>{const f=fixture(child);f.raw('tests',change);await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_/);});
});

test('full testfile set and raw summary/result-row consistency cannot be replaced by a subset',async t=>{
  for(const name of ['omit','duplicate','parallel','typecheck-noop'])await t.test(name,async child=>{
    const f=fixture(child);f.raw(name==='typecheck-noop'?'typecheck':'tests',row=>{if(name==='omit')row.arguments.pop();if(name==='duplicate')row.arguments.push('tests/a.test.ts');if(name==='parallel')row.arguments[3]='--test-concurrency=2';if(name==='typecheck-noop')row.arguments=['--version'];});
    await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_/);
  });
  for(const name of ['fail','cancelled','skipped','todo','duplicate-summary','row-count'])await t.test(name,async child=>{
    const f=fixture(child);f.log(text=>name==='duplicate-summary'?text+'ℹ tests 1\n':name==='row-count'?text.replace(/^✔ .+\n/,''):text.replace('ℹ '+name+' 0','ℹ '+name+' 1'));
    await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_TEST_/);
  });
});

test('historical documentation may change only through exact independently bound metadata mapping',async t=>{
  const prepare=child=>{
    const f=fixture(child);f.put('docs/STATUS.md','changed documentation only');
    const old=f.data.inputs.find(row=>row.path==='docs/STATUS.md');
    f.data.inputs=f.data.inputs.map(row=>row===old?{...row,sha256:digest(join(f.root,row.path))}:row);
    f.data.metadataAndControlInputs=f.data.inputs.filter(row=>row.path.startsWith('docs/'));
    f.put(f.folder+'/final.json',{atUtc:'2026-01-02T00:00:00.000Z',inputs:f.data.inputs});
    f.data.currentMetadataFreezeSha256=digest(join(f.root,f.folder,'final.json'));return f;
  };
  await t.test('exact-historical-hashes',async child=>{const f=prepare(child);await validateBackendCorrespondence(f.save());});
  for(const name of ['payload','mapping','old-review','runtime-change','count'])await t.test(name,async child=>{
    const f=prepare(child),args=f.save(review=>{if(name==='payload')review.evidencePayloadSha256='0'.repeat(64);if(name==='mapping')review.metadataChanges[0].changes=[];if(name==='old-review')review.schemaVersion=2;if(name==='runtime-change')review.sourceRevision.runtimeByteChanges=true;if(name==='count')review.sourceRevision.inputs++;});
    await assert.rejects(validateBackendCorrespondence(args),/BACKEND_V3_REVIEW_/);
  });
});

test('runtime/output/audit/control drift is refused even when an outer descriptor is rehashed',async t=>{
  const variants=[
    ['runtime',f=>f.put('server/a.ts','changed SUT')],['new-runtime',f=>f.put('server/new.ts','new SUT')],
    ['missing-output',f=>{f.data.outputs.pop();f.data.outputCount--;}],['new-output',f=>f.put('dist/web/extra.js','new output')],
    ['control-bytes',f=>f.put(f.folder+'/synthetic-control.ps1','# altered controller')],
    ['audit-nonzero',f=>{const path=f.folder+'/audit.json',value=load(join(f.root,path));value.vulnerabilities.total=1;f.put(path,value);f.data.audit.receiptSha256=digest(join(f.root,path));}],
    ['audit-raw-nonzero',f=>{f.put(f.folder+'/audit.stdout.json',{metadata:{vulnerabilities:{total:1}}});f.data.audit.stdoutSha256=digest(join(f.root,f.folder,'audit.stdout.json'));}],
  ];
  for(const [name,change] of variants)await t.test(name,async child=>{const f=fixture(child);change(f);await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_/);});
});

test('genuine failed/refused original receipts remain negative evidence',async t=>{
  const build=join(app,'docs/local/enrollment-adapter-build-c0d5eb1b-9ba9-4d17-a0ac-1eae27c9a9f9');
  for(const name of ['full-v1','full-v2','server-v1'])await t.test(name,async child=>{
    const f=fixture(child),check=f.data.checks.find(row=>row.name===(name.startsWith('server')?'server':'tests'));
    const original=join(build,name+'.json'),copy=join(f.root,f.folder,check.receiptPath);
    copyFileSync(original,copy);assert.equal(digest(copy),digest(original));check.receiptSha256=digest(copy);
    await assert.rejects(validateBackendCorrespondence(f.save()),/BACKEND_V3_RAW_LIFECYCLE/);
  });
});

test('schema2 implementation bytes remain exact after removing only new import/dispatch',()=>{
  const freeze=load(join(app,'docs/local/native-bridge-build-93c73a73-1f8f-4920-82f9-51755448b63f/source-freeze-v3.json'));
  const expected=freeze.inputs.find(row=>row.path==='scripts/native-keycloak-correspondence.mjs').sha256;
  let source=readFileSync(join(app,'scripts/native-keycloak-correspondence.mjs'),'utf8');
  source=source.replace(/^import \{validateBackendCorrespondenceV3\} from '\.\/native-keycloak-backend-v3\.mjs';\r?\n/m,'').replace(/^ if\(data.schemaVersion===3\)return validateBackendCorrespondenceV3\(\{root,receiptPath,expectedSha256,nodeExecutable\}\);\r?\n/m,'');
  const normalized=source.replaceAll('\r\n','\n');
  const candidates=[normalized,normalized.replaceAll('\n','\r\n')].flatMap(value=>[value,'\ufeff'+value]);
  assert(candidates.some(value=>createHash('sha256').update(value).digest('hex')===expected));
});
