// Prospective local lab startup budget, distinct from all authentication limits.
const ensure=(value,code)=>{if(!value)throw Error(code);};
const keys=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===allowed.length&&allowed.every(key=>Object.hasOwn(value,key));
const names=['prepare','postgres','identity'];
export const nativeStartupLimits=Object.freeze({prepareSeconds:300,postgresSeconds:120,identitySeconds:240,totalSeconds:660});
export const startupPermitMaxAgeMs=10000;
// Recheck a fluctuating measurement only during the original, still-owned permit request.
// A sample that completes after expiry cannot authorize a permit.
export async function waitForNativeStartupPermit({budget,sequence,journalSha256,now,assertCurrent,sample,pause}){
 const state=budget.tick(now());
 ensure(state.sequence===sequence&&state.needsPermit,'STARTUP_PERMIT_ORDER');
 const deadline=Math.min(state.deadlineAtMs,budget.startedAtMs+state.phaseStartedMs+startupPermitMaxAgeMs);
 for(;;){
  assertCurrent();
  const begin=now();
  budget.tick(begin);
  ensure(begin<deadline,'STARTUP_PERMIT_EXPIRED');
  try{await sample();}
  catch(error){
   if(error?.message!=='RESOURCE_FLOOR_REFUSED')throw error;
   const after=now();
   budget.tick(after);
   if(after>=deadline)throw error;
   await pause(Math.min(500,deadline-after));
   continue;
  }
  assertCurrent();
  return budget.grant(sequence,now(),journalSha256);
 }
}
export class NativeStartupBudget {
 #history=[];#permits=new Set();#lastNow;
 constructor({runId,wrapperPid,startedAtMs,limits=nativeStartupLimits}){
  ensure(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(runId)&&Number.isSafeInteger(wrapperPid)&&wrapperPid>0&&Number.isFinite(startedAtMs)&&startedAtMs>=0,'STARTUP_OWNER');
  ensure(keys(limits,Object.keys(nativeStartupLimits))&&Object.entries(nativeStartupLimits).every(([key,value])=>limits[key]===value),'STARTUP_DECLARED_LIMITS');
  this.runId=runId;this.wrapperPid=wrapperPid;this.startedAtMs=startedAtMs;this.#lastNow=startedAtMs;
  Object.freeze(this);
 }
 #clock(now){ensure(Number.isFinite(now)&&now>=this.#lastNow,'STARTUP_MONOTONIC_CLOCK');this.#lastNow=now;ensure(now-this.startedAtMs<nativeStartupLimits.totalSeconds*1000,'STARTUP_TOTAL_DEADLINE');}
 #deadline(){const phase=this.#history.at(-1)??{phase:'prepare',elapsedMs:0};return this.startedAtMs+phase.elapsedMs+nativeStartupLimits[phase.phase+'Seconds']*1000;}
 tick(now){this.#clock(now);ensure(now<this.#deadline(),'STARTUP_PHASE_DEADLINE');return this.snapshot();}
 observe(frame,now){
  this.#clock(now);
  ensure(keys(frame,['version','nativeRunId','wrapperPid','phases'])&&frame.version===1&&frame.nativeRunId===this.runId&&frame.wrapperPid===this.wrapperPid&&Array.isArray(frame.phases)&&frame.phases.length>=1&&frame.phases.length<=3,'STARTUP_JOURNAL_BINDING');
  const rows=frame.phases;
  ensure(rows.length>=this.#history.length,'STARTUP_JOURNAL_REWIND');
  for(let i=0;i<rows.length;i++){
   const row=rows[i];ensure(keys(row,['sequence','phase','elapsedMs'])&&row.sequence===i+1&&row.phase===names[i]&&Number.isSafeInteger(row.elapsedMs)&&row.elapsedMs>=0&&row.elapsedMs<=now-this.startedAtMs,'STARTUP_JOURNAL_ENTRY');
   if(i===0)ensure(row.elapsedMs===0,'STARTUP_PREPARE_START');
   else ensure(row.elapsedMs>=rows[i-1].elapsedMs&&row.elapsedMs-rows[i-1].elapsedMs<nativeStartupLimits[names[i-1]+'Seconds']*1000,'STARTUP_COMPLETED_PHASE_DEADLINE');
   if(this.#history[i])ensure(['sequence','phase','elapsedMs'].every(key=>this.#history[i][key]===row[key]),'STARTUP_JOURNAL_REWRITE');
  }
  // PostgreSQL may be the first observed record; identity cannot start until
  // this parent observed PostgreSQL and explicitly granted its resource permit.
  if(rows.length===3)ensure(this.#permits.has(2),'STARTUP_IDENTITY_BEFORE_POSTGRES_PERMIT');
  this.#history=rows.map(row=>Object.freeze({...row}));ensure(now<this.#deadline(),'STARTUP_PHASE_DEADLINE');return this.snapshot();
 }
 grant(sequence,now,journalSha256){
  this.tick(now);ensure([2,3].includes(sequence)&&this.#history.at(-1)?.sequence===sequence&&!this.#permits.has(sequence),'STARTUP_PERMIT_ORDER');
  const phaseStartedMs=this.#history.at(-1).elapsedMs;
  ensure(typeof journalSha256==='string'&&/^[a-f0-9]{64}$/.test(journalSha256),'STARTUP_PERMIT_JOURNAL_HASH');
  ensure(now-this.startedAtMs-phaseStartedMs<startupPermitMaxAgeMs,'STARTUP_PERMIT_EXPIRED');
  this.#permits.add(sequence);return Object.freeze({version:2,nativeRunId:this.runId,wrapperPid:this.wrapperPid,sequence,phaseStartedMs,maxAgeMs:startupPermitMaxAgeMs,journalSha256});
 }
 ready(now){this.tick(now);ensure(this.#history.at(-1)?.phase==='identity'&&this.#permits.has(3),'STARTUP_READY_BEFORE_IDENTITY_PERMIT');return this.snapshot();}
 snapshot(){const row=this.#history.at(-1)??{sequence:1,phase:'prepare',elapsedMs:0};return Object.freeze({sequence:row.sequence,phase:row.phase,phaseStartedMs:row.elapsedMs,deadlineAtMs:this.#deadline(),needsPermit:row.sequence>1&&!this.#permits.has(row.sequence)});}
}
