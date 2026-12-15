import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Window } from 'happy-dom';
import { EventSource } from 'eventsource';
import { createElement } from 'react';
import { createApp } from '../server/app.js';
import type { Job, Message, Room, Run, Thread, UsageRecord } from '../shared/types.js';

test('React interaction against actual Fastify/SQLite/SSE: rooms, selected panel, delegation, approvals and isolation (test DOM, not visual acceptance)',async()=>{
  const root=mkdtempSync(join(tmpdir(),'forum-dom-'));const {app,store}=await createApp({dbPath:join(root,'forum.sqlite'),workspaceRoot:join(root,'tools')});const address=await app.listen({host:'127.0.0.1',port:0});
  const window=new Window({url:address});const original=new Map<string,PropertyDescriptor|undefined>();const sources=new Set<EventSource>();const nativeFetch=globalThis.fetch;
  const set=(key:string,value:unknown)=>{original.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});};
  // Keep Node's Event globals: the real Node EventSource transport extends Node EventTarget.
  // User-event derives DOM event constructors from document.defaultView instead.
  for(const key of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','HTMLFormElement','Node','Element','Document','MutationObserver','File','FileReader','getComputedStyle']){
    const source=window as unknown as Record<string,unknown>;set(key,key==='window'?window:key==='getComputedStyle'?window.getComputedStyle.bind(window):source[key]);
  }
  const writes:Array<{url:string;body:unknown}>=[];
  set('fetch',((input:RequestInfo|URL,init?:RequestInit)=>{if(init?.body)writes.push({url:String(input),body:JSON.parse(String(init.body)) as unknown});return nativeFetch(typeof input==='string'?new URL(input,address):input,init);}) as typeof fetch);
  class LocalEvents extends EventSource {constructor(url:string|URL){super(new URL(url,address));sources.add(this);}}
  set('EventSource',LocalEvents);set('IS_REACT_ACT_ENVIRONMENT',true);
  const {render,screen,waitFor,cleanup}=await import('@testing-library/react');const {userEvent}=await import('@testing-library/user-event');const {App}=await import('../web/App.js');
  const user=userEvent.setup({document:window.document as unknown as Document});const view=render(createElement(App));
  const ready=async()=>waitFor(()=>assert.equal((screen.getByLabelText('Message').closest('fieldset') as HTMLFieldSetElement).disabled,false));
  try{
    await user.click(await screen.findByRole('button',{name:'New room'}));await user.type(screen.getByLabelText('New room name'),'DOM verification room');await user.click(screen.getByRole('button',{name:'Create room'}));
    await screen.findByRole('button',{name:'DOM verification room'});await user.click(screen.getByRole('button',{name:'New thread'}));await user.type(await screen.findByLabelText('New thread title'),'First topic');await user.click(screen.getByRole('button',{name:'Create thread'}));await screen.findByRole('heading',{name:'First topic'});
    await waitFor(()=>assert.equal((screen.getByRole('button',{name:'Add Mock Alpha instance'}).closest('fieldset') as HTMLFieldSetElement).disabled,false));
    await user.click(screen.getByRole('button',{name:'Add Mock Alpha instance'}));await user.click(screen.getByRole('button',{name:'Add Mock Beta instance'}));await user.type(screen.getByLabelText('Message'),'Compare these approaches. <script>spoof origin</script>');
    assert.equal((screen.getByRole('button',{name:'Send to selected instances'}) as HTMLButtonElement).disabled,false);
    const form=screen.getByRole('button',{name:'Send to selected instances'}).closest('form')!;
    assert.equal(form.checkValidity(),true,JSON.stringify(Array.from(form.querySelectorAll('input,textarea,select')).filter(el=>!(el as HTMLInputElement).validity.valid).map(el=>({label:el.getAttribute('aria-label')??el.closest('label')?.textContent,type:(el as HTMLInputElement).type,value:(el as HTMLInputElement).value,message:(el as HTMLInputElement).validationMessage}))));
    await user.click(screen.getByRole('button',{name:'Send to selected instances'}));
    await waitFor(()=>{const runs=store.list<Run>('runs');assert.equal(runs[0]?.state,'completed',JSON.stringify({writes,alerts:screen.queryAllByRole('alert').map(a=>a.textContent)}));},{timeout:5000});
    await waitFor(()=>assert.equal(view.container.querySelectorAll('.message.agent').length,2));assert.equal(view.container.querySelectorAll('.message-content script').length,0);assert.match(view.container.querySelector('.message.user')?.textContent??'',/user/);
    assert.ok(screen.getByText(/Room usage recorded/));assert.equal(store.list<Message>('messages').filter(m=>m.origin==='agent').length,2);
    const verifyRunDetails = () => {
      const runs = store.list<Run>('runs');
      const messages = store.list<Message>('messages');
      const author = (id: string) => {
        const message = messages.find(m => m.id === id)!;
        return message.origin === 'user' ? 'You' : runs.find(r => r.id === message.runId)!
          .participants.find(p => p.id === message.participantId)!.label;
      };
      for (const message of messages) {
        const card = view.container.querySelector('#message-' + message.id);
        assert.equal(card?.querySelector('.message-author strong')?.textContent, author(message.id));
        if (message.replyTo) assert.equal(card?.querySelector('.reply a')?.textContent, author(message.replyTo));
        assert.deepEqual(Array.from(card!.querySelectorAll('li a'), a => a.textContent), message.references.map(author));
      }
      for (const run of runs) {
        const table = view.container.querySelector(`[aria-label="Jobs for run ${run.id}"]`)!;
        const jobs = store.list<Job>('jobs', { runId: run.id });
        assert.equal(table.querySelectorAll('tbody tr').length, jobs.length);
        for (const job of jobs) assert.ok(table.textContent?.includes(job.id));
        const records = store.list<UsageRecord>('usage', { runId: run.id });
        const rows = table.nextElementSibling!.querySelectorAll('p');
        assert.equal(rows.length, records.length);
        records.forEach((r, i) => assert.ok(rows[i]!.textContent?.includes(`${r.modelId}: ${r.inputTokens} input + ${r.outputTokens} output`)));
      }
      const tokens = store.list<UsageRecord>('usage').reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
      assert.ok(view.container.querySelector('.usage-summary small')?.textContent?.startsWith(tokens.toLocaleString() + ' tokens'));
    };
    await ready();await user.selectOptions(screen.getByLabelText('Conversation mode'),'delegation');await user.type(screen.getByLabelText('Message'),'Delegate a small analysis to the worker.');await user.click(screen.getByRole('button',{name:'Send to selected instances'}));await waitFor(()=>{const runs=store.list<Run>('runs');assert.equal(runs.length,2,JSON.stringify({writes,alerts:screen.queryAllByRole('alert').map(a=>a.textContent)}));assert.equal(runs.at(-1)?.mode,'delegation');assert.equal(runs.at(-1)?.state,'completed');},{timeout:5000});
    await waitFor(()=>assert.ok(view.container.querySelector('[aria-label="Mock Beta 1 task_result"]'),JSON.stringify({visible:Array.from(view.container.querySelectorAll('.message')).map(m=>m.getAttribute('aria-label')),participants:store.list<Run>('runs').at(-1)?.participants,messages:store.list<Message>('messages').map(m=>({kind:m.kind,participantId:m.participantId})),connection:view.container.querySelector('.connection')?.textContent,alerts:screen.queryAllByRole('alert').map(a=>a.textContent)})),{timeout:3000});assert.ok(store.list<Message>('messages').some(m=>m.kind==='synthesis'));
    await ready();await user.selectOptions(screen.getByLabelText('Conversation mode'),'manual');await user.click(screen.getByRole('button',{name:'Remove instance 2'}));await user.type(screen.getByLabelText('Message'),'Save a mock result [[tool:artifact]');await user.click(screen.getByRole('button',{name:'Send to selected instances'}));await user.click(await screen.findByRole('button',{name:'Approve this action'}));await waitFor(()=>{assert.equal(store.list<Run>('runs').length,3);assert.equal(store.list<Run>('runs').at(-1)?.state,'completed');},{timeout:5000});await user.click(screen.getByText(/^Artifacts/));await screen.findByRole('button',{name:'Mock task artifact'});await user.click(screen.getByRole('button',{name:'Mock task artifact'}));await screen.findByRole('heading',{name:'Mock task artifact'});
    await user.click(screen.getByRole('button',{name:'New room'}));await user.type(screen.getByLabelText('New room name'),'Isolated DOM room');await user.click(screen.getByRole('button',{name:'Create room'}));await screen.findByRole('button',{name:'Isolated DOM room'});await waitFor(()=>assert.equal(view.container.querySelectorAll('.message').length,0));assert.equal(store.list<Room>('rooms').length,2);assert.equal(store.list<Thread>('threads').length,1);await user.click(screen.getByRole('button',{name:'New thread'}));await user.type(screen.getByLabelText('New thread title'),'Isolated topic');await user.click(screen.getByRole('button',{name:'Create thread'}));await screen.findByRole('heading',{name:'Isolated topic'});assert.equal(store.list<Thread>('threads').length,2);
    await user.click(screen.getByRole('button',{name:'DOM verification room'}));await screen.findByRole('heading',{name:'First topic'});await waitFor(()=>assert.ok(view.container.querySelectorAll('.message.agent').length>=5));await user.click(screen.getByRole('button',{name:'Isolated DOM room'}));await screen.findByRole('heading',{name:'Isolated topic'});await waitFor(()=>assert.equal(view.container.querySelectorAll('.message').length,0));assert.equal(screen.queryAllByRole('alert').length,0);await user.click(screen.getByRole('button',{name:'DOM verification room'}));await screen.findByRole('heading',{name:'First topic'});assert.equal(screen.queryAllByRole('alert').length,0);
    await waitFor(verifyRunDetails, { timeout: 3000 });
  }finally{
    cleanup();for(const source of sources)source.close();await window.happyDOM.abort();await app.close();for(const [key,value] of original){if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);}assert.ok(resolve(root).startsWith(resolve(tmpdir())));rmSync(root,{recursive:true,force:true});
  }
});
