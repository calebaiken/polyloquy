import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {warmController,warmPgEnvironment} from '../scripts/native-warm-environment.mjs';

test('warm SQL processes receive the configured donor DLL path and private runtime state',()=>{
    const workspace=realpathSync(mkdtempSync(join(tmpdir(),'warm-environment-')));
    const repo=join(workspace,'outputs','app'),stage=join(repo,'docs','local','native-bootstrap-v17');
    const root=join(repo,'docs','local','keycloak-postgres-runtime-'+randomUUID());
    const archiveRoot=join(workspace,'.tooling','identity-test');
    const pg=join(archiveRoot,'postgresql-18.6-5','pgsql','bin');
    const own=join(root,'database','pgsql','bin');
    for(const dir of [stage,pg,own,join(root,'tool-temp'),join(root,'tool-profile')])mkdirSync(dir,{recursive:true});
    const id=randomUUID(),runId=randomUUID(),keeperPid=process.ppid;
    const file=join(stage,'warm-control-'+id+'.json');
    const marker={schema:1,mode:'TRUSTED_WORKSPACE_TOOLS',id,keeperPid,archiveRoot,javaFiles:431,postgresFiles:1588};
    writeFileSync(file,JSON.stringify(marker));
    assert.equal(warmController(repo,file).id,id);
    assert.throws(()=>warmController(repo,file,keeperPid+1),/BINDING/);
    const normal={SystemRoot:'C:\\Windows',Path:'unrelated',temp:'other',PGPASSWORD:'synthetic'};
    assert.equal(warmPgEnvironment(root,normal),normal);
    writeFileSync(join(root,'native-launcher-owner.json'),JSON.stringify({nativeRunId:runId,wrapperPid:process.pid}));
    const control=join(root,'native-warm-tools.json');
    const binding={schema:1,mode:marker.mode,runId,wrapperPid:process.pid,control:file,controlId:id,keeperPid};
    writeFileSync(control,JSON.stringify(binding));
    const child=warmPgEnvironment(root,normal);
    assert.deepEqual(child.PATH.split(';'),[own,join(normal.SystemRoot,'System32'),pg]);
    assert.equal(child.PGPASSWORD,'synthetic');
    assert.equal(child.TEMP,join(root,'tool-temp'));
    assert.equal(child.USERPROFILE,join(root,'tool-profile'));
    assert.equal(child.Path,undefined);assert.equal(child.temp,undefined);
    for(const change of [{controlId:randomUUID()},{runId:randomUUID()},{control:join(root,'native-launcher-owner.json')}]){
        writeFileSync(control,JSON.stringify({...binding,...change}));
        assert.throws(()=>warmPgEnvironment(root,normal),/WARM_/);
    }
});
