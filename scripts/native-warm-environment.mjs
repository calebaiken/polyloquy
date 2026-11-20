// A warm rehearsal uses private executable paths and a separate, verified workspace tool cache.
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const demand=(ok,message)=>{if(!ok)throw Error(message);};
function read(file){
    const s=lstatSync(file);
    demand(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=4096&&realpathSync(file)===file,'WARM_CONTROL_FILE');
    return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}
export function warmController(app,control,expectedPid=process.ppid){
    demand(typeof control==='string'&&resolve(control)===control&&dirname(control)===join(app,'docs','local','native-bootstrap-v17')&&
        /^warm-control-[a-f0-9-]{36}\.json$/.test(basename(control)),'WARM_CONTROLLER_PATH');
    const marker=read(control);
    const archives=resolve(app,'..','..','.tooling','identity-test');
    demand(marker.schema===1&&marker.mode==='TRUSTED_WORKSPACE_TOOLS'&&marker.keeperPid===expectedPid&&
        uuid.test(marker.id)&&basename(control)==='warm-control-'+marker.id+'.json'&&marker.archiveRoot===archives&&
        realpathSync(archives)===archives&&marker.javaFiles===431&&marker.postgresFiles===1588,'WARM_CONTROLLER_BINDING');
    return marker;
}

export function warmPgEnvironment(root,env){
    const file=join(root,'native-warm-tools.json');
    if(!existsSync(file))return env;
    const marker=read(file),launch=read(join(root,'native-launcher-owner.json'));
    demand(/^keycloak-postgres-runtime-[a-f0-9-]{36}$/.test(basename(root))&&realpathSync(root)===root&&
        basename(dirname(root))==='local'&&basename(dirname(dirname(root)))==='docs'&&marker.schema===1&&
        marker.mode==='TRUSTED_WORKSPACE_TOOLS'&&uuid.test(marker.runId)&&marker.runId===launch.nativeRunId&&
        marker.wrapperPid===launch.wrapperPid&&Number.isInteger(marker.wrapperPid)&&marker.wrapperPid>0,'WARM_RUNTIME_BINDING');
    const repo=resolve(root,'..','..','..');
    const lease=warmController(repo,marker.control,marker.keeperPid);
    demand(lease.id===marker.controlId,'WARM_RUNTIME_CONTROL');
    const pg=join(lease.archiveRoot,'postgresql-18.6-5','pgsql','bin');
    const own=join(root,'database','pgsql','bin'),temp=join(root,'tool-temp'),profile=join(root,'tool-profile');
    for(const path of [pg,own,temp,profile])demand(realpathSync(path)===path,'WARM_RUNTIME_PATH');
    const system=env.SystemRoot??env.SYSTEMROOT??env.WINDIR;
    demand(typeof system==='string'&&/^[a-z]:[\\/]/i.test(system),'WARM_SYSTEM_ROOT');
    const remove=new Set(['PATH','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE']);
    const kept=Object.fromEntries(Object.entries(env).filter(([k])=>!remove.has(k.toUpperCase())));
    return {...kept,PATH:[own,join(system,'System32'),pg].join(';'),TEMP:temp,TMP:temp,USERPROFILE:profile,
        APPDATA:join(profile,'Roaming'),LOCALAPPDATA:join(profile,'Local')};
}
