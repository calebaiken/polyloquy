import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { Store } from '../server/storage.js';
import { Registry } from '../server/registry.js';
import { Engine } from '../server/orchestration.js';
import { ToolBroker } from '../server/tools.js';
import type { Job, Message, Run, UsageRecord } from '../shared/types.js';

test('actual owned-process crash recovers WAL, stale lock, partial output and uncertain cost without automatic re-invocation',
  () => exerciseCrash('streaming'));
test('process loss inside an approval batch retains known usage and no partial result',
  () => exerciseCrash('first-approval'));

async function exerciseCrash(mode: 'streaming' | 'first-approval') {
  const root=mkdtempSync(join(tmpdir(),'forum-crash-'));const path=join(root,'forum.sqlite');
  const child=spawn(process.execPath,['--max-old-space-size=96','--import','tsx',fileURLToPath(new URL('./fixtures/crash-worker.ts',import.meta.url)),path,join(root,'tools'),mode],{stdio:['ignore','pipe','pipe'],env:{...process.env,NODE_OPTIONS:''}});
  const exited=once(child,'exit');let stderr='';child.stderr.on('data',chunk=>{stderr+=String(chunk);});
  const lines=createInterface({input:child.stdout});let timer:ReturnType<typeof setTimeout>|undefined;let store:Store|undefined;let engine:Engine|undefined;
  try{
    const ready=await new Promise<{runId:string;roomId:string;threadId:string}>((accept,reject)=>{
      timer=setTimeout(()=>reject(new Error('Owned crash fixture did not become ready: '+stderr.slice(0,400))),5000);
      lines.once('line',line=>{try{accept(JSON.parse(line) as {runId:string;roomId:string;threadId:string});}catch{reject(new Error('Invalid crash fixture receipt'));}});
      child.once('error',reject);child.once('exit',()=>reject(new Error('Fixture exited before ready: '+stderr.slice(0,400))));
    });if(timer)clearTimeout(timer);
    // Inspect the committed WAL from outside the writer before recovery has
    // any opportunity to hide a partially committed result.
    if (mode === 'first-approval') {
      const reader = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(reader.prepare('SELECT count(*) AS n FROM approvals').get()!.n, 0);
        assert.equal(reader.prepare('SELECT count(*) AS n FROM usage').get()!.n, 1);
        const row = reader.prepare("SELECT data FROM messages WHERE json_extract(data,'$.origin')='agent'").get();
        assert.equal((JSON.parse(String(row?.data)) as Message).status, 'streaming');
      } finally { reader.close(); }
    }
    assert.ok(child.pid);assert.equal(child.kill('SIGKILL'),true);await exited;
    store=new Store(path);const registry=new Registry(store);let calls=0;
    engine=new Engine(store,registry,new ToolBroker(store,join(root,'tools')),()=>({id:'mock',async invoke(request){calls++;const text='Resumed explicitly after inspecting crash state.';request.onDelta(text);return {text,toolCalls:[],usage:{inputTokens:100,outputTokens:20}};}}));
    engine.start();const interrupted=store.require<Run>('runs',ready.runId);
    assert.equal(interrupted.state,'interrupted');assert.equal(interrupted.invocations,1);assert.equal(interrupted.reservedUsd,0);assert.ok(interrupted.spentUsd>0);
    assert.equal(store.list<Job>('jobs',{runId:ready.runId})[0]?.state,'interrupted');const partial=store.list<Message>('messages',{runId:ready.runId})[0]!;assert.equal(partial.status,'interrupted');
    const usage = store.list<UsageRecord>('usage', {runId:ready.runId});
    assert.equal(usage.length, 1);
    assert.equal(usage[0]?.estimated, mode === 'streaming');
    assert.equal(usage[0]?.costUsd, interrupted.spentUsd);
    if (mode === 'first-approval') {
      assert.equal(interrupted.spentUsd, 0.00012);
      assert.equal(store.list('approvals', {runId:ready.runId}).length, 0);
      assert.equal(store.replay(ready.roomId, 0).some(event => event.type === 'approval.updated'), false);
      assert.equal(store.replay(ready.roomId, 0).some(event => event.type === 'message.updated' &&
        (event.data as Message).origin === 'agent' && (event.data as Message).status === 'complete'), false);
    }
    assert.equal(partial.content, 'Durable partial output before forced fixture exit.');
    await new Promise(r=>setTimeout(r,100));assert.equal(calls,0,'Recovery must not automatically repeat an uncertain remote call');
    engine.control(ready.runId,'resume');const deadline=Date.now()+3000;while(store.require<Run>('runs',ready.runId).state!=='completed'){assert.ok(Date.now()<deadline,'Explicit resume must finish');await new Promise(r=>setTimeout(r,10));}
    assert.equal(calls,1);assert.equal(store.require<Run>('runs',ready.runId).invocations,2);assert.equal(store.list<UsageRecord>('usage',{runId:ready.runId}).length,2);assert.equal(store.list<Message>('messages',{runId:ready.runId}).length,2);
  }finally{
    if(timer)clearTimeout(timer);lines.close();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}await engine?.stop();store?.close();assert.match(basename(root),/^forum-crash-/);assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});
  }
}
