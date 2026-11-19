import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {validateRecoveryOperatorReceipt} from '../scripts/native-recovery-operator-correspondence.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
test('operator pin binds real executable, exact build and installed runtime; changed outputs refuse reuse',async t=>{
    const root=mkdtempSync(join(tmpdir(),'polyloquy-operator-ref-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const put=(name,bytes)=>{
        const file=join(root,name);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes);
        return hash(bytes);
    };
    const evidence=(name,data)=>{
        const path='docs/local/'+name+'.json';
        return {path,sha256:put(path,JSON.stringify(data))};
    };
    const source={'server/operator.ts':'// test operator','server/owner-recovery.ts':'// test fence','shared/types.ts':'// shared',
        'tests/owner-mfa-recovery.test.ts':'// test','tsconfig.json':'{}','tsconfig.server.json':'{}',
        'package-lock.json':'{}','package.json':'{"type":"module"}'};
    const inputs=Object.fromEntries(Object.entries(source).map(([k,v])=>[k,put(k,v)]));
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
    git('init','--quiet');git('add','--','server','shared','tests','tsconfig.json','tsconfig.server.json','package-lock.json','package.json');
    git('-c','user.name=Isolated test','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','--quiet','-m','Test source');
    const revision=git('rev-parse','HEAD');
    const outputs=Object.fromEntries(['server/operator','server/owner-recovery','shared/types'].map(n=>['dist/'+n+'.js',put('dist/'+n+'.js','// '+n)]));
    const deps=Object.fromEntries(['.package-lock.json','typescript/package.json','typescript/bin/tsc','typescript/lib/_tsc.js','zod/package.json','jose/package.json','jose/index.js','zod/index.js'].map(p=>[p,put('node_modules/'+p,p.endsWith('.json')?'{}':'// fixture')]));
    const dep=evidence('deps',deps);
    const built=evidence('compile',{phase:'backend-build',status:'PASS',exitCode:0,remainingOwned:0,timedOut:false,
        cleanServerOutputBeforeEmit:true,dependencyFreezeSha256:dep.sha256,peakJobCommitBytes:1,effectiveJobLimitBytes:2,
        args:[process.execPath,'--max-old-space-size=384','node_modules/typescript/bin/tsc','-p','tsconfig.server.json'],
        nodeExeSha256:hash(readFileSync(process.execPath)),sourceInputs:inputs,outputs});
    const suite=evidence('tests',{tests:4,files:{'tests/owner-mfa-recovery.test.ts':4},sourceInputs:inputs,fullAttemptOverall:'RESOURCE_FLOOR_STOP'});
    const entryPoints=Object.fromEntries(['server/operator.ts','server/owner-recovery.ts'].map(n=>[n,{sourceSha256:inputs[n],outputSha256:outputs['dist/'+n.slice(0,-3)+'.js']}]));
    const receipt={schema:1,purpose:'stopped-store-owner-mfa-recovery',sourceRevision:revision,compiler:built,dependencies:dep,wholeFileTests:suite,
        inputFiles:8,outputFiles:3,installedDependencyFiles:8,operatorRuntimePackageFiles:4,entryPoints};
    async function verify(row){
        const marker=evidence('operator',row);
        return validateRecoveryOperatorReceipt({root,receiptPath:join(root,marker.path),expectedSha256:marker.sha256});
    }
    await assert.rejects(verify({...receipt,inputFiles:3}),/RECORDED_TOTALS/);
    await assert.rejects(verify({...receipt,entryPoints:{}}),/NORMAL_ENTRY/);
    await assert.rejects(verify({...receipt,dependencies:{...dep,path:'docs/local/../deps.json'}}),/PATH/);
    await assert.rejects(verify({...receipt,compiler:{...built,sha256:'0'.repeat(64)}}),/HASH_DIFFERS/);
    const ok=await verify(receipt);
    assert.equal(ok.operatorPath,join(root,'dist/server/operator.js'));assert.equal(await ok.revalidate(),ok.fingerprint);
    put('dist/server/operator.js','// changed');
    await assert.rejects(ok.revalidate(),/HASH_DIFFERS/);
    put('dist/server/operator.js','// server/operator'); put('node_modules/jose/extra.js','// extra');
    await assert.rejects(ok.revalidate(),/RUNTIME_PACKAGE_SET/);
});
