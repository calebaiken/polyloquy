// Historical artifact reconstruction for validator regression, not an app build.
// Never execute reconstructed application code or change the real checkout.
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,existsSync,readdirSync} from 'node:fs';
import {resolve,relative,dirname,join,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {validateBackendCorrespondence} from './native-keycloak-correspondence.mjs';

const app=resolve(import.meta.dirname,'..');
const reference='docs/local/e1-http-build-7bd8118e-973e-4b7a-8547-4fb3bbfbe230/backend-correspondence-v2.json';
const trusted='69741b390c80bdc2e2e5a31f2abaf5c2a41b794c910bf79ecc48e5199c3cbd44';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const frame=mkdtempSync(join(app,'docs/local/schema2-historical-frame-'));
const report={scope:'Byte-exact historical backend replay only; current backend/full/native NOT_RUN',atUtc:new Date().toISOString(),frame,reference,referenceSha256:trusted,sourceReconstructions:[],copiedEvidence:[],outputReconstructions:[],status:'IN_PROGRESS'};
function demand(value,code){if(!value)throw Error('SCHEMA2_REPLAY_'+code);}
function safe(path){return typeof path==='string'&&path.length<=512&&!/[\\:\x00]/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..');}
function destination(path){demand(safe(path),'PATH');const target=resolve(frame,path),delta=relative(frame,target);demand(delta!==''&&delta!=='..'&&!delta.startsWith('..'+sep),'DESTINATION');return target;}
function put(path,bytes,sha256){demand(digest(bytes)===sha256,'WRITE_HASH');const target=destination(path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes);demand(digest(readFileSync(target))===sha256,'READBACK_HASH');}
function copy(path,sha256){demand(safe(path),'COPY_PATH');const bytes=readFileSync(join(app,path));put(path,bytes,sha256);}
function restoreInput(row,head){
  demand(safe(row.path),'INPUT_PATH');const current=join(app,row.path);
  if(existsSync(current)){
    const bytes=readFileSync(current);
    if(digest(bytes)===row.sha256){put(row.path,bytes,row.sha256);report.sourceReconstructions.push({path:row.path,method:'exact-current-bytes'});return;}
  }
  const child=spawnSync('git',['show',head+':'+row.path],{cwd:app,windowsHide:true,timeout:15000,maxBuffer:2*1024*1024});
  demand(!child.error&&child.status===0&&Buffer.isBuffer(child.stdout),'GIT_BLOB');
  const source=child.stdout,text=source.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n');
  const candidates=[source,...[text,text.replaceAll('\n','\r\n')].flatMap(value=>[Buffer.from(value),Buffer.from('\ufeff'+value)])];
  const exact=candidates.find(bytes=>digest(bytes)===row.sha256);demand(exact,'INPUT_RECONSTRUCTION');
  put(row.path,exact,row.sha256);report.sourceReconstructions.push({path:row.path,method:'git-blob-representation-with-exact-original-sha256'});
}
function enumerate(folder){const result=[];for(const row of readdirSync(join(frame,folder),{withFileTypes:true})){const path=folder+'/'+row.name;if(row.isDirectory())result.push(...enumerate(path));else result.push(path);}return result.sort();}

try{
  const raw=readFileSync(join(app,reference));demand(digest(raw)===trusted,'TRUSTED_MANIFEST');
  const data=JSON.parse(raw);demand(/^[a-f0-9]{40}$/.test(data.head)&&data.schemaVersion===2&&data.inputCount===85&&data.outputCount===57,'REFERENCE_STATE');
  report.historicalHead=data.head;
  for(const row of data.inputs)restoreInput(row,data.head);
  const evidence=[{path:reference,sha256:trusted},{path:data.metadataReview.path,sha256:data.metadataReview.sha256}];
  const folder=dirname(reference).split(sep).join('/');
  evidence.push({path:folder+'/'+data.runtimeFreeze,sha256:data.runtimeFreezeSha256},{path:folder+'/'+data.currentMetadataFreeze,sha256:data.currentMetadataFreezeSha256},{path:folder+'/'+data.audit.receipt,sha256:data.audit.receiptSha256},{path:folder+'/audit-direct-v1.stdout.json',sha256:data.audit.stdoutSha256});
  for(const check of data.checks)for(const [suffix,field] of [['.json','receiptSha256'],['.stdout.log','stdoutSha256'],['.stderr.log','stderrSha256']])evidence.push({path:folder+'/'+check.name+suffix,sha256:check[field]});
  for(const row of evidence){copy(row.path,row.sha256);report.copiedEvidence.push(row);}
  for(const row of data.outputs){
    if(row.path==='dist/server/app.js')continue;
    copy(row.path,row.sha256);report.outputReconstructions.push({path:row.path,method:'exact-existing-output-bytes',sha256:row.sha256});
  }
  const require=createRequire(import.meta.url),ts=require('typescript');
  const config=ts.readConfigFile(join(frame,'tsconfig.server.json'),ts.sys.readFile);demand(!config.error,'TSCONFIG_READ');
  const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,frame);demand(parsed.errors.length===0,'TSCONFIG_PARSE');
  const expected=data.outputs.find(row=>row.path==='dist/server/app.js');demand(expected,'APP_OUTPUT');
  // .mts fixes ESM emission for this artifact-only transpilation. The exact
  // trusted output hash decides success; no semantic typecheck is claimed.
  const compiled=ts.transpileModule(readFileSync(join(frame,'server/app.ts'),'utf8'),{compilerOptions:parsed.options,fileName:join(frame,'server/app.mts'),reportDiagnostics:true});
  demand(!(compiled.diagnostics??[]).some(row=>row.category===ts.DiagnosticCategory.Error),'TRANSPILE_DIAGNOSTIC');
  const bytes=Buffer.from(compiled.outputText);report.transpiledAppSha256=digest(bytes);report.expectedAppSha256=expected.sha256;
  demand(report.transpiledAppSha256===expected.sha256,'APP_OUTPUT_RECONSTRUCTION');put(expected.path,bytes,expected.sha256);
  report.outputReconstructions.push({path:expected.path,method:'TypeScript-transpileModule-ESM-artifact-reconstruction-only',sha256:expected.sha256});
  demand(enumerate('dist').length===57&&data.inputs.every(row=>digest(readFileSync(destination(row.path)))===row.sha256)&&data.outputs.every(row=>digest(readFileSync(destination(row.path)))===row.sha256),'FINAL_BYTES');
  const admitted=await validateBackendCorrespondence({root:frame,receiptPath:join(frame,reference),expectedSha256:trusted});
  demand(admitted.tests===203&&admitted.allOutputs===57,'LEGACY_ADMISSION');
  report.admission={tests:admitted.tests,inputs:admitted.frozenInputs.length,outputs:admitted.allOutputs,result:admitted.result};
  report.status='PASS_EXACT_HISTORICAL_SCHEMA2_REPLAY';
}catch(error){report.status='FAIL';report.error=typeof error?.message==='string'&&/^(SCHEMA2_REPLAY_|BACKEND_)/.test(error.message)?error.message:'HISTORICAL_ARTIFACT_UNAVAILABLE_OR_RECONSTRUCTION_FAILED';process.exitCode=1;}
finally{
  report.finishedAtUtc=new Date().toISOString();writeFileSync(join(frame,'replay-report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({status:report.status,frame,reportPath:join(frame,'replay-report.json'),admission:report.admission,error:report.error}));
}
