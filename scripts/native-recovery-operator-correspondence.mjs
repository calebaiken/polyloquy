// Additive evidence for the stopped-store operator. The provider fixture retains its separate build receipt.
import {createHash} from 'node:crypto';
import {openSync,closeSync,readSync,readFileSync,statSync,lstatSync,realpathSync,readdirSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';
import {execFileSync} from 'node:child_process';

const hex=/^[a-f0-9]{64}$/;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const insist=(condition,code)=>{if(!condition)throw Error('RECOVERY_OPERATOR_'+code);};
function executableHash(path){
    const fd=openSync(path,'r'),hash=createHash('sha256'),buffer=Buffer.alloc(65536);
    try{
        let size;
        while((size=readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,size));
        return hash.digest('hex');
    }finally{closeSync(fd);}
}
function safePath(base,name){
    insist(typeof name==='string' && name.length<=512 && !name.includes('\\') && !name.includes(':') &&
        name.split('/').every(s=>s && s!=='.' && s!=='..' && !s.includes('\0')),'PATH');
    let p=base;
    for(const item of name.split('/')){
        p=join(p,item);
        insist(!lstatSync(p).isSymbolicLink(),'UNEXPECTED_LINK');
    }
    insist(statSync(p).isFile(),'FILE_TYPE');
    return p;
}
function fileHash(root,name,expected,limit=32*1024*1024){
    insist(hex.test(expected),'HASH_FORMAT');
    const p=safePath(root,name);
    insist(statSync(p).size<=limit,'FILE_SIZE');
    const data=readFileSync(p);
    insist(sha(data)===expected,'HASH_DIFFERS');
    return data;
}
function files(root,sub){
    const result=[];
    function walk(p){
        for(const f of readdirSync(join(root,p),{withFileTypes:true})){
            insist(!f.isSymbolicLink(),'UNEXPECTED_LINK');
            const n=p+'/'+f.name;
            if(f.isDirectory())walk(n);
            else{insist(f.isFile(),'FILE_TYPE');result.push(n);}
        }
    }
    walk(sub);
    return result.sort();
}
function same(actual,expected,code){
    insist(actual.length===expected.length && actual.every((v,i)=>v===expected[i]),code);
}
function jsonEvidence(root,item){
    insist(item && typeof item.path==='string' && item.path.startsWith('docs/local/'),'EVIDENCE_PATH');
    return JSON.parse(fileHash(root,item.path,item.sha256,4*1024*1024));
}
function liveModules(dir,dependencyPins){
    const selected=new Map();
    for(const name of ['jose','zod']){
        const actual=files(dir,name).filter(p=>/\.(?:[cm]?js|json)$/.test(p));
        const matching=Object.keys(dependencyPins).filter(p=>p.startsWith(name+'/') && /\.(?:[cm]?js|json)$/.test(p)).sort();
        same(actual,matching,'RUNTIME_PACKAGE_SET');
        for(const p of actual)selected.set(p,dependencyPins[p]);
        const pkg=JSON.parse(fileHash(dir,name+'/package.json',dependencyPins[name+'/package.json']));
        insist(!Object.keys(pkg.dependencies??{}).length && !Object.keys(pkg.optionalDependencies??{}).length,'UNREVIEWED_PACKAGE_DEPENDENCY');
    }
    return selected;
}

export async function validateRecoveryOperatorReceipt({root,receiptPath,expectedSha256}){
    root=realpathSync(root);
    const name=relative(root,resolve(receiptPath)).split(sep).join('/');
    const receipt=jsonEvidence(root,{path:name,sha256:expectedSha256});
    insist(receipt.schema===1 && receipt.purpose==='stopped-store-owner-mfa-recovery' && /^[a-f0-9]{40}$/.test(receipt.sourceRevision),'SCHEMA');
    const compile=jsonEvidence(root,receipt.compiler);
    const coverage=jsonEvidence(root,receipt.wholeFileTests);
    const dependencies=jsonEvidence(root,receipt.dependencies);
    insist(compile.phase==='backend-build' && compile.status==='PASS' && compile.exitCode===0 && compile.remainingOwned===0 &&
        !compile.timedOut && !compile.reserveStop && compile.cleanServerOutputBeforeEmit===true && compile.dependencyFreezeSha256===receipt.dependencies.sha256 &&
        compile.peakJobCommitBytes>0 && compile.peakJobCommitBytes<=compile.effectiveJobLimitBytes,'COMPILER');
    insist(Array.isArray(compile.args) && JSON.stringify(compile.args.slice(1))===JSON.stringify(['--max-old-space-size=384','node_modules/typescript/bin/tsc','-p','tsconfig.server.json']),'COMPILER_COMMAND');
    insist(compile.nodeExeSha256===executableHash(process.execPath) && relative(realpathSync(compile.args[0]),realpathSync(process.execPath))==='','NODE_RUNTIME');
    insist(coverage.tests===Object.values(coverage.files).reduce((n,v)=>n+v,0) && coverage.tests>0 && Object.values(coverage.files).every(n=>Number.isSafeInteger(n)&&n>0) &&
        coverage.files['tests/owner-mfa-recovery.test.ts']===4 && coverage.fullAttemptOverall==='RESOURCE_FLOOR_STOP','TEST_COVERAGE');
    const production=[...files(root,'server'),...files(root,'shared')].filter(p=>p.endsWith('.ts')).sort();
    const testFiles=files(root,'tests').filter(p=>p.endsWith('.test.ts'));
    same(testFiles,Object.keys(coverage.files).sort(),'TEST_SET');
    const inputs=compile.sourceInputs,outputs=compile.outputs;
    insist(inputs && outputs && Object.entries(inputs).every(([p,h])=>coverage.sourceInputs[p]===h && hex.test(h)) &&
        Object.keys(inputs).length===Object.keys(coverage.sourceInputs).length,'BUILT_AND_TESTED_INPUTS');
    for(const p of ['server/operator.ts','server/owner-recovery.ts','tests/owner-mfa-recovery.test.ts','package.json','package-lock.json','tsconfig.json','tsconfig.server.json']){
        insist(hex.test(inputs[p]),'REQUIRED_INPUT');
    }
    const emitted=production.filter(p=>!p.endsWith('.d.ts')).map(p=>'dist/'+p.slice(0,-3)+'.js').sort();
    same(Object.keys(outputs).sort(),emitted,'EMITTED_PATHS');
    insist(receipt.inputFiles===Object.keys(inputs).length && receipt.outputFiles===emitted.length &&
        receipt.installedDependencyFiles===Object.keys(dependencies).length,'RECORDED_TOTALS');
    for(const p of ['server/operator.ts','server/owner-recovery.ts']){
        const entry=receipt.entryPoints?.[p];
        insist(entry?.sourceSha256===inputs[p] && entry.outputSha256===outputs['dist/'+p.slice(0,-3)+'.js'],'NORMAL_ENTRY');
    }
    for(const p of production)insist(hex.test(inputs[p]),'MISSING_SOURCE');
    const gitHead=()=>execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:8000,windowsHide:true}).trim();
    const depsRoot=realpathSync(join(root,'node_modules')); // This install can be shared through a workspace dependency junction.
    assertDependencies();
    function assertDependencies(){
        for(const p of ['.package-lock.json','typescript/package.json','typescript/bin/tsc','typescript/lib/_tsc.js','jose/package.json','zod/package.json'])insist(hex.test(dependencies[p]),'MISSING_DEPENDENCY');
        insist(Object.keys(dependencies).length<=16000,'DEPENDENCY_LIMIT');
    }
    const operatorPath=join(root,'dist','server','operator.js');
    const fingerprint=expectedSha256;
    async function revalidate(){
        insist(gitHead()===receipt.sourceRevision,'SOURCE_REVISION');
        fileHash(root,name,expectedSha256);
        for(const item of [receipt.compiler,receipt.wholeFileTests,receipt.dependencies])fileHash(root,item.path,item.sha256,4*1024*1024);
        same([...files(root,'dist/server'),...files(root,'dist/shared')].sort(),emitted,'OUTPUT_SET');
        for(const [p,hash] of Object.entries(inputs))fileHash(root,p,hash);
        for(const [p,hash] of Object.entries(outputs))fileHash(root,p,hash);
        insist(realpathSync(join(root,'node_modules'))===depsRoot,'DEPENDENCY_ROOT_CHANGED');
        const runtime=liveModules(depsRoot,dependencies);
        insist(runtime.size===receipt.operatorRuntimePackageFiles,'RUNTIME_FILE_COUNT');
        for(const [p,hash] of runtime)fileHash(depsRoot,p,hash);
        for(const p of ['.package-lock.json','typescript/package.json','typescript/bin/tsc','typescript/lib/_tsc.js'])fileHash(depsRoot,p,dependencies[p]);
        return fingerprint;
    }
    await revalidate();
    return Object.freeze({operatorPath,sourceRevision:receipt.sourceRevision,fingerprint,revalidate});
}
