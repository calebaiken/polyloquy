import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { Engine } from '../server/orchestration.js';
import { Registry } from '../server/registry.js';
import { Store } from '../server/storage.js';
import type { Entity, Table } from '../server/storage.js';
import { ToolBroker } from '../server/tools.js';
import type { Approval, AuditEvent, Job, Message, ProviderAdapter, Room, Run, Thread, UsageRecord } from '../shared/types.js';

const wait=async(check:()=>boolean)=>{const end=Date.now()+4000;while(!check()){assert.ok(Date.now()<end,'Execution did not settle');await new Promise(r=>setTimeout(r,10));}};
function createStore(){
  const root=mkdtempSync(join(tmpdir(),'forum-transaction-'));const path=join(root,'forum.sqlite');const store=new Store(path);const registry=new Registry(store);
  const model=registry.get('mock-alpha');model.pricing={inputPerMillion:1,outputPerMillion:1};registry.save(model);
  const room:Room={id:randomUUID(),name:'Transaction test',context:'',createdAt:new Date().toISOString()};store.put('rooms',room);
  const thread:Thread={id:randomUUID(),roomId:room.id,title:'Atomic orchestration',createdAt:room.createdAt};store.put('threads',thread);
  return {root,path,store,registry,room,thread,clean(){assert.match(basename(root),/^forum-transaction-/);assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}};
}

test('delegation expansion and parent completion roll back together without leaking child jobs or losing provider usage',async()=>{
  const f=createStore();let calls=0;let faults=0;
  const adapter:ProviderAdapter={id:'mock',async invoke(request){calls++;const text=JSON.stringify({assignments:[{participantId:'worker',instruction:'Bounded leaf task'}]});request.onDelta(text);return {text,toolCalls:[],usage:{inputTokens:100,outputTokens:10}};}};
  const engine=new Engine(f.store,f.registry,new ToolBroker(f.store,join(f.root,'tools')),()=>adapter);
  const original=f.store.put.bind(f.store);
  f.store.put=function<T extends Entity>(table:Table,entity:T):T{
    const result=original(table,entity) as T;
    const job=entity as Entity&Partial<Job>;
    if(table==='jobs'&&job.phase==='plan'&&job.state==='completed'&&faults++===0)throw new Error('Injected storage fault after parent completion write');
    return result;
  };
  try{
    engine.start();const run=engine.create(f.thread.id,{prompt:'Plan a bounded leaf task.',mode:'delegation',participants:[{id:'lead',modelId:'mock-alpha',label:'Lead',role:'planner'},{id:'worker',modelId:'mock-beta',label:'Worker',role:'worker'}],limits:{budgetUsd:1},requestKey:randomUUID()});
    await wait(()=>f.store.require<Run>('runs',run.id).state==='failed'&&engine.active.size===0);
    assert.equal(calls,1);assert.equal(f.store.list<Job>('jobs',{runId:run.id}).length,1,'No child or synthesis job may survive a rolled-back expansion');
    assert.equal(f.store.list<Job>('jobs',{runId:run.id})[0]?.state,'failed');assert.equal(f.store.list('artifacts',{runId:run.id}).length,0);
    const usage=f.store.list<UsageRecord>('usage',{runId:run.id});assert.equal(usage.length,1);assert.equal(usage[0]?.estimated,false);assert.equal(f.store.require<Run>('runs',run.id).spentUsd,0.00011);
    const queuedChildEvents=f.store.replay(f.room.id,0).filter(event=>event.type==='job.updated'&&['worker','synthesis'].includes((event.data as Job).phase));assert.equal(queuedChildEvents.length,0,'Rolled-back scheduling must not leak live or replay events');
  }finally{f.store.put=original;await engine.stop();f.store.close();f.clean();}
});

test('recovery after usage settlement preserves the existing attempt record without an extra uncertain charge',async()=>{
  const f=createStore();const adapter:ProviderAdapter={id:'mock',async invoke(request){const text='Provider result already persisted.';request.onDelta(text);return {text,toolCalls:[],usage:{inputTokens:100,outputTokens:10}};}};
  const engine=new Engine(f.store,f.registry,new ToolBroker(f.store,join(f.root,'tools')),()=>adapter);
  let reopened:Store|undefined;let recovery:Engine|undefined;
  try{
    engine.start();const run=engine.create(f.thread.id,{prompt:'Record known usage.',mode:'manual',participants:[{id:'lead',modelId:'mock-alpha',label:'Lead',role:'worker'}],limits:{budgetUsd:1},requestKey:randomUUID()});await wait(()=>f.store.require<Run>('runs',run.id).state==='completed');await engine.stop();
    const settled=f.store.require<Run>('runs',run.id);const job=f.store.list<Job>('jobs',{runId:run.id})[0]!;assert.equal(job.accountedAttempt,job.attempts);const usageId=f.store.list<UsageRecord>('usage',{runId:run.id})[0]!.id;
    // Reconstruct the valid durable window after billing commit, before completion commit.
    job.state='running';settled.state='running';f.store.put('jobs',job);f.store.put('runs',settled);f.store.close();
    reopened=new Store(f.path);let calls=0;recovery=new Engine(reopened,new Registry(reopened),new ToolBroker(reopened,join(f.root,'tools')),()=>({id:'mock',async invoke(){calls++;throw new Error('Unexpected automatic invocation');}}));recovery.start();
    assert.equal(reopened.require<Run>('runs',run.id).state,'interrupted');assert.equal(reopened.require<Run>('runs',run.id).spentUsd,settled.spentUsd);assert.equal(reopened.require<Run>('runs',run.id).reservedUsd,0);
    const usage=reopened.list<UsageRecord>('usage',{runId:run.id});assert.equal(usage.length,1);assert.equal(usage[0]?.id,usageId);assert.equal(usage[0]?.estimated,false);assert.equal(reopened.require<Message>('messages',job.messageId!).status,'interrupted');
    await new Promise(r=>setTimeout(r,100));assert.equal(calls,0);
  }finally{await recovery?.stop();if(reopened)reopened.close();else{await engine.stop();try{f.store.close();}catch{/* Already closed for restart. */}}f.clean();}
});

function controlFixture(invoke?: ProviderAdapter['invoke']) {
  const f = createStore();
  const broker = new ToolBroker(f.store, join(f.root, 'tools'));
  const engine = new Engine(f.store, f.registry, broker, invoke ? () => ({ id: 'mock', invoke }) : undefined);
  const run = engine.create(f.thread.id, {
    mode: 'panel', requestKey: randomUUID(), prompt: 'A local test request',
    participants: [{ id: 'author', label: 'Author', role: 'Writer', modelId: 'mock-alpha' }],
  }, false);
  const job = f.store.list<Job>('jobs', { runId: run.id })[0]!;
  return { ...f, engine, broker, run, job, close() { f.store.close(); f.clean(); } };
}

for (const fault of ['second action', 'job mapping', 'artifact', 'none']) {
  test(`provider reply and its dependent writes publish together, fault = ${fault}`, async () => {
    const tools = fault !== 'artifact';
    const f = controlFixture(async request => {
      request.onDelta('Partial answer');
      return {
        text: 'Finished answer', usage: { inputTokens: 100, outputTokens: 10 },
        toolCalls: tools ? ['first', 'second'].map(id => ({
          id, name: 'artifact.create', arguments: { name: id, content: 'Test only' },
        })) : [],
      };
    });
    try {
      if (fault === 'second action') f.store.db.exec(`CREATE TEMP TRIGGER fail_second AFTER INSERT ON approvals
        WHEN (SELECT COUNT(*) FROM approvals)=2 BEGIN SELECT RAISE(ABORT, 'second action'); END`);
      if (fault === 'job mapping') f.store.db.exec(`CREATE TEMP TRIGGER fail_mapping AFTER UPDATE ON jobs
        WHEN json_extract(NEW.data,'$.state')='waiting_approval' BEGIN SELECT RAISE(ABORT, 'job mapping'); END`);
      if (fault === 'artifact') f.store.db.exec(`CREATE TEMP TRIGGER fail_result AFTER INSERT ON artifacts
        BEGIN SELECT RAISE(ABORT, 'artifact'); END`);
      const scope = { runId: f.run.id };
      const cursor = f.store.cursor();
      const seen: AuditEvent[] = [];
      const mappings: string[][] = [];
      f.store.events.on('event', (event: AuditEvent) => {
        seen.push(event);
        if (event.type === 'approval.updated') {
          mappings.push(f.store.require<Job>('jobs', f.job.id).pendingApprovalIds ?? []);
        }
      });
      f.engine.tick();
      // Pausing leaves the current invocation in flight, without a later tick
      // to mask a partial batch by denying its orphan requests.
      f.engine.control(f.run.id, 'pause');
      await wait(() => f.engine.active.size === 0);
      const job = f.store.require<Job>('jobs', f.job.id);
      const approvals = f.store.list<Approval>('approvals', scope);
      const successful = fault === 'none';
      assert.equal(job.state, successful ? 'waiting_approval' : 'failed');
      assert.equal(approvals.length, successful ? 2 : 0);
      const ids = approvals.map(a => a.id);
      assert.deepEqual(job.pendingApprovalIds ?? [], ids);
      assert.deepEqual(mappings, successful ? [ids, ids] : []);
      assert.equal(f.store.list('artifacts', scope).length, 0);
      const usage = f.store.list<UsageRecord>('usage', scope);
      assert.equal(usage.length, 1);
      assert.equal(usage[0]?.estimated, false);
      assert.equal(usage[0]?.costUsd, 0.00011);
      const replay = f.store.replay(f.room.id, cursor);
      assert.deepEqual(seen, replay);
      const replies = replay.filter(e => e.type === 'message.updated').map(e => e.data as Message);
      assert.equal(replies.at(-1)?.status, successful ? 'complete' : 'interrupted');
      assert.equal(replies.filter(m => m.status === 'complete').length, successful ? 1 : 0);
      assert.equal(replay.filter(e => e.type === 'artifact.created').length, 0);
    } finally { await f.engine.stop(); f.close(); }
  });
}

test('failed cancellation rolls back work, approval, run and events before aborting a provider', () => {
  const f = controlFixture();
  try {
    const approval = f.broker.request(f.run, 'artifact.create', { name: 'test', content: 'passive' });
    const controller = new AbortController();
    f.engine.active.set(f.job.id, controller);
    const cursor = f.store.cursor();
    const published: string[] = [];
    f.store.events.on('event', event => published.push(event.type));
    f.store.db.exec("CREATE TEMP TRIGGER abort_cancel BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT, 'cancel fault'); END");
    assert.throws(() => f.engine.control(f.run.id, 'cancel'), /cancel fault/);
    assert.deepEqual(f.store.get('runs', f.run.id), f.run);
    assert.deepEqual(f.store.get('jobs', f.job.id), f.job);
    assert.deepEqual(f.store.get('approvals', approval.id), approval);
    assert.equal(f.store.cursor(), cursor);
    assert.deepEqual(published, []);
    assert.equal(controller.signal.aborted, false);
    f.store.db.exec('DROP TRIGGER abort_cancel');
    const observed: string[] = [];
    f.store.events.on('event', event => {
      if (event.type === 'run.updated') observed.push(f.store.require<Job>('jobs', f.job.id).state);
    });
    assert.equal(f.engine.control(f.run.id, 'cancel').state, 'cancelled');
    assert.deepEqual(observed, ['cancelled']);
    assert.equal(controller.signal.aborted, true);
  } finally { f.close(); }
});

test('failed resume keeps interrupted jobs frozen until the owner can retry', () => {
  const f = controlFixture();
  try {
    f.store.put('jobs', { ...f.job, state: 'interrupted' });
    f.store.put('runs', { ...f.run, state: 'interrupted' });
    const cursor = f.store.cursor();
    f.store.db.exec("CREATE TEMP TRIGGER abort_resume BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'resume fault'); END");
    assert.throws(() => f.engine.control(f.run.id, 'resume'), /resume fault/);
    assert.equal(f.store.require<Job>('jobs', f.job.id).state, 'interrupted');
    assert.equal(f.store.require<Run>('runs', f.run.id).state, 'interrupted');
    assert.equal(f.store.cursor(), cursor);
    assert.equal(f.engine.active.size, 0);
  } finally { f.close(); }
});

test('startup settles an invocation cancelled just before process loss exactly once, including zero cost', () => {
  for (const reservedUsd of [0, 0.012]) {
    const f = controlFixture();
    try {
      f.store.put('runs', { ...f.run, state: 'cancelled', invocations: 1, reservedUsd });
      f.store.put('jobs', { ...f.job, state: 'cancelled', attempts: 1, reservedUsd });
      f.engine.recover();
      const cursor = f.store.cursor();
      f.engine.recover();
      const saved = f.store.require<Run>('runs', f.run.id);
      assert.equal(saved.state, 'cancelled');
      assert.equal(saved.spentUsd, reservedUsd);
      assert.equal(saved.reservedUsd, 0);
      assert.equal(saved.invocations, 1);
      const usage = f.store.list<UsageRecord>('usage', {runId: f.run.id});
      assert.equal(usage.length, 1);
      assert.equal(usage[0]?.estimated, true);
      assert.equal(usage[0]?.costUsd, reservedUsd);
      assert.equal(f.store.require<Job>('jobs', f.job.id).state, 'cancelled');
      assert.equal(f.store.cursor(), cursor);
    } finally { f.close(); }
  }
});

test('an older cancelled job with existing usage and no attempt marker is not charged again', () => {
  const f = controlFixture();
  try {
    f.store.put('runs', { ...f.run, state: 'cancelled', invocations: 1, spentUsd: 0.012 });
    f.store.put('jobs', { ...f.job, state: 'cancelled', attempts: 1 });
    const usage: UsageRecord = {
      id: randomUUID(), runId: f.run.id, jobId: f.job.id, modelId: 'mock-alpha',
      inputTokens: 10000, outputTokens: 2000, costUsd: 0.012, estimated: false,
      createdAt: new Date().toISOString(),
    };
    f.store.put('usage', usage);
    const cursor = f.store.cursor();
    f.engine.recover();
    assert.deepEqual(f.store.list('usage'), [usage]);
    assert.equal(f.store.require<Run>('runs', f.run.id).spentUsd, 0.012);
    assert.equal(f.store.cursor(), cursor);
  } finally { f.close(); }
});

test('restart retires incomplete provider batches while retaining owner requests and committed job mappings', () => {
  const f = controlFixture();
  try {
    f.engine.control(f.run.id, 'pause');
    const request = (name: string, jobId?: string) =>
      f.broker.request(f.run, 'artifact.create', { name, content: 'Review required' }, jobId);
    const manual = request('Manual');
    const linked = request('Linked', f.job.id);
    const detached = request('Never linked', f.job.id);
    const failedJob = { ...f.job, id: randomUUID(), state: 'failed' as const };
    const failed = request('Failed batch', failedJob.id);
    f.store.put('jobs', failedJob);
    f.store.put('jobs', { ...f.job, state: 'waiting_approval', pendingApprovalIds: [linked.id] });
    const cursor = f.store.cursor();
    const state = (approval: Approval) => f.store.require<Approval>('approvals', approval.id).state;
    f.engine.recover();
    assert.deepEqual([manual, linked, detached, failed].map(state), ['pending', 'pending', 'denied', 'denied']);
    assert.throws(() => f.broker.decide(failed.id, 'approve'), /already decided/);
    assert.equal(f.store.list('artifacts').length, 0);
    const events = f.store.replay(f.room.id, cursor);
    assert.deepEqual(events.map(e => [e.type, (e.data as Approval).id, (e.data as Approval).state]), [
      ['approval.updated', detached.id, 'denied'], ['approval.updated', failed.id, 'denied'],
    ]);
    f.engine.recover();
    assert.equal(f.store.cursor(), cursor + 2);
  } finally { f.close(); }
});

test('startup skips settled history and still repairs an orphan pending approval', t => {
  const f = controlFixture();
  try {
    const approval = f.broker.request(f.run, 'artifact.create', { name: 'test', content: 'passive' });
    f.store.put('jobs', { ...f.job, state: 'cancelled' });
    f.store.put('runs', { ...f.run, state: 'cancelled' });
    for (let i = 0; i < 40; i++) {
      const id = randomUUID();
      f.store.put('runs', { ...f.run, id, state: 'failed' });
      f.store.put('jobs', { ...f.job, id: randomUUID(), runId: id, state: 'failed' });
    }
    const reads = t.mock.method(f.store, 'list');
    f.engine.recover();
    assert.equal(f.store.require<{state:string}>('approvals', approval.id).state, 'denied');
    assert.ok(reads.mock.callCount() <= 2, 'only the damaged run needs scoped job and approval reads');
    reads.mock.resetCalls();
    f.engine.recover();
    assert.equal(reads.mock.callCount(), 0);
  } finally { f.close(); }
});
