import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createApp } from '../server/app.js';
import { Store } from '../server/storage.js';
import type { AuditEvent, ReplayPage, Room } from '../shared/types.js';

test('native-v1 keeps room activity and scopes execution details without changing the full snapshot', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-view-'));
  const { app, store, engine, broker } = await createApp({dbPath: ':memory:', workspaceRoot: root, startScheduler: false});
  try {
    const createdAt = new Date().toISOString();
    const room = randomUUID(), other = randomUUID();
    for (const id of [room, other]) store.put('rooms', {id, name: 'Lab', context: '', createdAt});
    function prepare(roomId: string) {
      const threadId = randomUUID();
      store.put('threads', {id: threadId, roomId, title: 'Review', createdAt});
      const run = engine.create(threadId, {
        prompt: 'Review', mode: 'manual', requestKey: randomUUID(),
        participants: [{id: 'lead', label: 'Writer', role: 'Worker', modelId: 'mock-alpha'}],
      }, false);
      const scope = {roomId, runId: run.id};
      const pending = broker.request(run, 'artifact.create', {name: 'Pending', content: 'Exact action'});
      store.put('usage', {id: randomUUID(), ...scope, modelId: 'mock-alpha', createdAt});
      return {threadId, run, pending, scope};
    }
    const old = prepare(room), current = prepare(room), foreign = prepare(other);
    for (let i = 0; i < 23; i++) {
      const action = broker.request(old.run, 'artifact.create', {name: 'Report ' + i, content: 'x'.repeat(96000)});
      broker.decide(action.id, 'approve');
    }
    const artifact = {id: randomUUID(), ...current.scope, name: 'Selected', content: 'Current result', createdAt};
    store.put('artifacts', artifact);
    const head = store.cursor();
    const path = '/api/state?protocolVersion=1&roomId=' + room;
    const thread = '&threadId=' + current.threadId;
    const view = '&view=native-v1';
    const full = await app.inject(path + thread);
    const selected = await app.inject(path + thread + view);
    const directory = await app.inject(path + view);
    for (const response of [full, selected, directory]) {
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().eventCursor, head);
    }
    const all = full.json(), scoped = selected.json(), roomOnly = directory.json();
    assert.ok(full.rawPayload.length > 4 * 1024 * 1024);
    assert.ok(selected.rawPayload.length < 32 * 1024 && directory.rawPayload.length < 32 * 1024);
    t.diagnostic(JSON.stringify({full: full.rawPayload.length, discussion: selected.rawPayload.length, room: directory.rawPayload.length}));
    assert.equal(all.view, undefined);
    assert.deepEqual([all.jobs.length, all.usage.length, all.approvals.length, all.artifacts.length], [2, 2, 25, 24]);
    assert.deepEqual(all.runs, [old.run, current.run]);
    assert.equal(scoped.view, 'native-v1');
    assert.deepEqual(scoped.runs[1], current.run);
    assert.deepEqual(scoped.runs[0], roomOnly.runs[0]);
    assert.deepEqual(scoped.runs[0].models, [{id: 'mock-alpha', provider: 'mock'}]);
    assert.equal(scoped.runs[0].participants[0].modelId, 'mock-alpha');
    assert.equal(scoped.runs[0].requestKey, undefined);
    assert.deepEqual(scoped.approvals, [current.pending]);
    assert.deepEqual(scoped.artifacts, [artifact]);
    for (const key of ['jobs', 'usage']) assert.deepEqual(scoped[key], [all[key][1]]);
    for (const key of ['jobs', 'usage', 'artifacts', 'approvals', 'messages']) assert.deepEqual(roomOnly[key], []);
    const archive = (await app.inject(path + view + '&threadId=' + old.threadId)).json();
    assert.deepEqual(archive.approvals, [old.pending]);
    assert.equal(archive.artifacts.length, 23);
    assert.equal((await app.inject(path + view + '&threadId=' + foreign.threadId)).statusCode, 404);
    assert.equal((await app.inject(path + '&view=native-v2')).statusCode, 406);
    assert.equal((await app.inject('/api/state?view=native-v1')).statusCode, 406);
    assert.equal((await app.inject(path + view + view)).statusCode, 400);
    assert.equal(store.cursor(), head);
    assert.equal(store.list('usage').length, 3);
  } finally {
    await app.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'polyloquy-view-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('native byte ranges bind all parts to one snapshot, enforce bounds and preserve old readers', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-ranges-'));
  const {app, store, engine, broker} = await createApp({dbPath: ':memory:', workspaceRoot: root, startScheduler: false});
  try {
    const createdAt = new Date().toISOString(), roomId = randomUUID(), threadId = randomUUID();
    store.put('rooms', {id: roomId, name: 'Lab', context: '', createdAt});
    store.put('threads', {id: threadId, roomId, title: 'Review', createdAt});
    const run = engine.create(threadId, {prompt: 'Inspect', mode: 'manual', requestKey: randomUUID(),
      participants: [{modelId: 'mock-alpha', label: 'Reviewer', role: 'Test'}]}, false);
    engine.control(run.id, 'pause');
    const pending = broker.request(run, 'artifact.create', {name: 'Pending', content: 'Wait for approval'});
    const url = '/api/state?protocolVersion=1&view=native-v1&roomId=' + roomId + '&threadId=' + threadId;
    const size = 4 * 1024 * 1024;
    const part = (index: number, tag?: string) => app.inject({url, headers: {
      range: 'bytes=' + (index * size) + '-' + ((index + 1) * size - 1),
      ...(tag ? {'if-match': tag} : {}),
    }});
    const normal = await part(0);
    assert.equal(normal.statusCode, 200);
    assert.deepEqual(normal.json(), (await app.inject(url)).json());
    assert.equal((await part(1)).statusCode, 400);
    assert.equal((await part(1, '*')).statusCode, 400);
    assert.equal((await part(4)).statusCode, 416);
    for (const range of ['bytes=0-10', 'bytes=1-4194304', 'bytes=1-2,3-4', 'bytes=-1']) {
      assert.equal((await app.inject({url, headers:{range}})).statusCode, 416);
    }

    const artifact = {id: randomUUID(), roomId, runId: run.id, name: 'Review', createdAt};
    const add = () => store.put('artifacts', {...artifact, id: randomUUID(), content:'数'.repeat(96000)});
    for (let i=0; i<32; i++) add();
    const cursor = store.cursor();
    const legacy = await app.inject(url);
    assert.equal(legacy.statusCode, 200);
    assert.equal(legacy.json().artifacts.length, 32);
    const tag = '"' + createHash('sha256').update(legacy.rawPayload).digest('hex') + '"';
    const parts: Buffer[] = [];
    for (let i=0; i<3; i++) {
      const response = await part(i, i ? tag : undefined);
      assert.equal(response.statusCode, 206);
      assert.equal(response.headers.etag, tag);
      assert.equal(response.headers['cache-control'], 'no-store');
      const end = Math.min(legacy.rawPayload.length, size * (i + 1));
      assert.equal(response.headers['content-range'], 'bytes ' + i * size + '-' + (end - 1) + '/' + legacy.rawPayload.length);
      assert.equal(response.rawPayload.length, end - i * size);
      parts.push(response.rawPayload);
    }
    const combined = Buffer.concat(parts);
    assert.ok(combined.equals(legacy.rawPayload));
    assert.deepEqual(JSON.parse(combined.toString()).approvals, [pending]);
    assert.equal((await part(3, tag)).statusCode, 416);
    t.diagnostic(JSON.stringify({bytes: combined.length, parts: parts.map(b => b.length)}));
    // A same-length edit without an event still invalidates the strong validator.
    store.put('threads', {id: threadId, roomId, title: 'Change', createdAt});
    assert.equal(store.cursor(), cursor);
    assert.equal((await part(1, tag)).statusCode, 412);
    for (let i=32; i<59; i++) add();
    const tooLarge = await part(0);
    assert.equal(tooLarge.statusCode, 413);
    assert.ok(tooLarge.rawPayload.length < 200);
    assert.equal(store.cursor(), cursor);
    assert.equal(store.list('usage').length, 0);
  } finally {
    await app.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'polyloquy-ranges-'));
    rmSync(root, {recursive:true, force:true});
  }
});

test('live subscribers receive the committed versions when a transaction reuses a payload', () => {
  const store = new Store(':memory:');
  try {
    const room: Room = { id: randomUUID(), name: 'Research', context: '', createdAt: new Date().toISOString() };
    store.put('rooms', room);
    const scope = { roomId: room.id };
    const observed: unknown[] = [];
    store.events.on('event', (event: AuditEvent) => observed.push(structuredClone(event.data)));
    const payload = { state: 'queued' };
    store.tx(() => {
      store.event('project.updated', payload, scope);
      payload.state = 'running';
      store.event('project.updated', payload, scope);
    });
    const durable = store.replay(room.id, 0).map(event => event.data);
    assert.deepEqual(durable, [{ state: 'queued' }, { state: 'running' }]);
    assert.deepEqual(observed, durable);
  } finally {
    store.close();
  }
});

test('JSON catch-up paginates more than 500 durable events with scoped, ordered, repeatable cursors',async()=>{
  const root=mkdtempSync(join(tmpdir(),'polyloquy-replay-'));
  const {app,store}=await createApp({dbPath:':memory:',workspaceRoot:root,startScheduler:false});
  try{
    const room:Room={id:randomUUID(),name:'Agency project',context:'',createdAt:new Date().toISOString()};
    const other:Room={...room,id:randomUUID(),name:'Separate project'};
    store.put('rooms',room);store.put('rooms',other);
    const expected:number[]=[];
    store.tx(()=>{for(let n=0;n<501;n++){
      expected.push(store.event('sync.fixture',{sequence:n},{roomId:room.id}).id);
      if(n%71===0)store.event('sync.fixture',{privateOtherRoom:true},{roomId:other.id});
    }});
    const head=store.cursor();let after=0;const received:number[]=[];const sizes:number[]=[];
    for(;;){
      const response=await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}&limit=200`});
      assert.equal(response.statusCode,200);
      const page=response.json<ReplayPage>();
      assert.equal(page.protocolVersion,1);assert.equal(page.roomId,room.id);assert.equal(page.headCursor,head);
      assert.ok(page.events.every(event=>event.roomId===room.id&&event.id>after));
      assert.ok(page.events.every((event,index)=>!index||event.id>page.events[index-1]!.id));
      assert.equal(page.nextCursor,page.events.at(-1)?.id??after);
      const repeated=(await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}&limit=200`})).json<ReplayPage>();
      assert.deepEqual(repeated,page,'A repeated catch-up read cannot consume or mutate delivery state');
      received.push(...page.events.map(event=>event.id));sizes.push(page.events.length);after=page.nextCursor;
      if(!page.hasMore)break;
    }
    assert.deepEqual(sizes,[200,200,101]);assert.deepEqual(received,expected);assert.equal(new Set(received).size,501);
    assert.ok(expected.some((id,index)=>index>0&&id!==expected[index-1]!+1),'Room cursors must allow global ID gaps');
    const empty=(await app.inject({url:`/api/events/replay?roomId=${room.id}&after=${after}`})).json<ReplayPage>();
    assert.deepEqual(empty.events,[]);assert.equal(empty.nextCursor,after);assert.equal(empty.hasMore,false);assert.equal(store.cursor(),head);
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}
});

test('catch-up rejects invalid or future cursors and retains the local Host/Origin boundary',async()=>{
  const root=mkdtempSync(join(tmpdir(),'polyloquy-replay-'));
  const {app,store}=await createApp({dbPath:':memory:',workspaceRoot:root,startScheduler:false});
  try{
    const room:Room={id:randomUUID(),name:'Scope',context:'',createdAt:new Date().toISOString()};store.put('rooms',room);
    const base=`/api/events/replay?roomId=${room.id}`;
    for(const suffix of ['&after=-1','&after=1.5','&after=NaN','&after=9007199254740992','&limit=0','&limit=501','&limit=1.5','&unexpected=true'])assert.equal((await app.inject({url:base+suffix})).statusCode,400,suffix);
    assert.equal((await app.inject({url:'/api/events/replay'})).statusCode,400);
    assert.equal((await app.inject({url:'/api/events/replay?roomId=unknown'})).statusCode,404);
    assert.equal((await app.inject({url:base+'&after=1'})).statusCode,409);
    assert.equal((await app.inject({url:base,headers:{host:'foreign.example'}})).statusCode,403);
    assert.equal((await app.inject({url:base,headers:{origin:'https://foreign.example'}})).statusCode,403);
    assert.equal((await app.inject({url:base,headers:{'sec-fetch-site':'cross-site'}})).statusCode,403);
    assert.equal(store.cursor(),0,'Rejected and successful reads must not create state');
  }finally{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}
});

test('snapshot, replay and SSE negotiate one synchronization version before allocating a stream', async () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-replay-'));
  const { app, store } = await createApp({ dbPath: ':memory:', workspaceRoot: root, startScheduler: false });
  const abort = new AbortController();
  try {
    const room: Room = { id: randomUUID(), name: 'Versioned scope', context: '', createdAt: new Date().toISOString() };
    store.put('rooms', room);
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(7000)]);
    const snapshot = `${origin}/api/state?roomId=${room.id}`;
    const replay = `${origin}/api/events/replay?roomId=${room.id}`;
    const stream = `${origin}/api/events?roomId=${room.id}`;
    const listeners = store.events.listenerCount('event');
    for (const url of [snapshot, replay, stream]) {
      for (const value of ['', '0', '01', '1.0', '1%0A', '1000000000', '1&protocolVersion=1']) {
        const response = await fetch(`${url}&protocolVersion=${value}`, { signal });
        assert.equal(response.status, 400, `${url} rejects protocolVersion=${value}`);
        assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
        await response.json();
      }
      const unsupported = await fetch(`${url}&protocolVersion=2`, { signal });
      assert.equal(unsupported.status, 406);
      assert.deepEqual(await unsupported.json(), { error: 'Unsupported synchronization protocol version' });
    }
    assert.equal(store.events.listenerCount('event'), listeners);
    assert.equal(store.cursor(), 0);

    for (const url of [snapshot, replay]) {
      const legacy = await fetch(url, { signal });
      const negotiated = await fetch(`${url}&protocolVersion=1`, { signal });
      assert.equal(legacy.status, 200);
      assert.equal(negotiated.status, 200);
      const body = await legacy.json() as { protocolVersion: number };
      assert.equal(body.protocolVersion, 1);
      assert.deepEqual(await negotiated.json(), body);
    }
    for (const query of ['', '&protocolVersion=1']) {
      const response = await fetch(stream + query, { signal });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-polyloquy-sync-version'), '1');
      assert.equal(response.headers.get('content-type'), 'text/event-stream');
      await response.body!.cancel();
    }
  } finally {
    abort.abort();
    await app.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    rmSync(root, { recursive: true, force: true });
  }
});

test('JSON replay bounds UTF-8 bytes, preserves a readable prefix and never skips an oversized event', async t => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-byte-page-'));
  const { app, store } = await createApp({ dbPath: ':memory:', workspaceRoot: root, startScheduler: false });
  try {
    const roomId = randomUUID(), scope = {roomId}, ceiling = 4 * 1024 * 1024;
    store.put('rooms', { id: roomId, name: 'Reading', context: '', createdAt: new Date().toISOString() });
    const expected = [];
    const other = randomUUID();
    store.put('rooms', {id: other, name: 'Other', context: '', createdAt: new Date().toISOString()});
    const text = 'π𝄞\n"'.repeat(12000);
    for (let i = 0; i < 52; i++) {
      expected.push(store.event('message.updated', { text, i }, scope).id);
      if (i % 3 === 0) store.event('unrelated', { i }, { roomId: other });
    }
    const path = '/api/events/replay?protocolVersion=1&limit=500&roomId=' + roomId + '&after=';
    const seen: number[] = [], sizes: number[] = [];
    let after = 0;
    for (;;) {
      const result = await app.inject(path + after);
      assert.equal(result.statusCode, 200);
      assert.ok(result.rawPayload.length <= ceiling, 'Replay exceeded 4 MiB');
      sizes.push(result.rawPayload.length);
      const page = result.json<ReplayPage>();
      assert.ok(page.events.length && page.nextCursor > after);
      for (const event of page.events) {
        const data = event.data as {text: string; i: number};
        assert.ok(event.roomId === roomId && data.text === text && data.i === seen.length);
        seen.push(event.id);
      }
      after = page.nextCursor;
      if (!page.hasMore) break;
      assert.ok(sizes.length < 4);
    }
    assert.deepEqual(seen, expected);
    assert.equal(sizes.length, 2);
    t.diagnostic(JSON.stringify({ bytesPerPage: sizes, events: seen.length }));
    const prefix = store.event('small', {}, scope);
    store.event('oversized', { content: 'x'.repeat(ceiling) }, scope);
    const last = store.event('last', {}, scope);
    const good = (await app.inject(path + after)).json<ReplayPage>();
    assert.deepEqual(good.events, [{ id: prefix.id, type: 'small', data: {}, roomId, createdAt: prefix.createdAt }]);
    assert.ok(good.hasMore && good.nextCursor === prefix.id);
    const refused = await app.inject(path + prefix.id);
    assert.equal(refused.statusCode, 413);
    assert.match(refused.json().error, /snapshot/i);
    assert.equal(store.cursor(), last.id);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('SSE rejects the effective future cursor and accepts the fresh global snapshot cursor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-replay-'));
  const { app, store } = await createApp({ dbPath: ':memory:', workspaceRoot: root, startScheduler: false });
  const abort = new AbortController();
  try {
    const room: Room = { id: randomUUID(), name: 'Scope', context: '', createdAt: new Date().toISOString() };
    const other: Room = { ...room, id: randomUUID(), name: 'Separate scope' };
    store.put('rooms', room);
    store.put('rooms', other);
    store.event('sync.fixture', { previous: true }, { roomId: room.id });
    const head = store.event('sync.fixture', { separateRoom: true }, { roomId: other.id }).id;
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]);
    const base = `${origin}/api/events?roomId=${room.id}`;
    const listeners = store.events.listenerCount('event');
    for (const response of [
      await fetch(`${base}&after=${head + 1}`, { signal }),
      await fetch(`${base}&after=0`, { headers: { 'Last-Event-ID': String(head + 1) }, signal }),
    ]) {
      assert.equal(response.status, 422);
      assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
      assert.deepEqual(await response.json(), { error: 'Event cursor is ahead of this server. Refresh the authoritative snapshot.' });
    }
    assert.equal(store.events.listenerCount('event'), listeners);
    assert.equal(store.cursor(), head);

    const snapshot = await fetch(`${origin}/api/state?roomId=${room.id}`, { signal });
    assert.equal(snapshot.status, 200);
    const { eventCursor } = await snapshot.json() as { eventCursor: number };
    assert.equal(eventCursor, head);
    const stream = await fetch(`${base}&after=${head + 1}&legacyOption=ignored`, {
      headers: { 'Last-Event-ID': String(eventCursor) },
      signal,
    });
    assert.equal(stream.status, 200);
    assert.equal(stream.headers.get('content-type'), 'text/event-stream');
    const event = store.event('sync.fixture', { refreshed: true }, { roomId: room.id });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (!buffer.includes(`id: ${event.id}\n`) || !buffer.includes(`data: ${JSON.stringify(event)}\n\n`)) {
      const { done, value } = await reader.read();
      assert.equal(done, false, 'The reopened stream closed before the first live event');
      buffer += decoder.decode(value, { stream: true });
    }
    assert.deepEqual(buffer.split('\n').filter(line => line.startsWith('id: ')), [`id: ${event.id}`]);
  } finally {
    abort.abort();
    await app.close();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    rmSync(root, { recursive: true, force: true });
  }
});
