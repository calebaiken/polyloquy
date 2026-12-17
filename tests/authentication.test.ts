import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from 'jose';
import type { Agent, AgentCommunication, AgentDelivery, AgentTask, Approval, Artifact, ProviderRequest, ReplayPage, Room, Run, Thread } from '../shared/types.js';
import { createApp } from '../server/app.js';
import { getAdapter } from '../server/providers/index.js';
import { Store } from '../server/storage.js';
import { AgencySecurity, agencyIdentity, bootstrapOwner, enrollOperatorDevice, resetSecurityEpoch, type OidcOptions } from '../server/security.js';

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'polyloquy-security-'));const dbPath=join(root,'agency.sqlite');
  const pair=await generateKeyPair('RS256');const jwk={...await exportJWK(pair.publicKey),kid:'fixture-key',alg:'RS256',use:'sig'};
  let active=true;let gate:Promise<void>|undefined;let calls=0;let unexpected=0;let override:Record<string,unknown>|string|undefined;
  const idp=createServer(async(req,res)=>{
    if(req.url?.endsWith('/certs')){res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));return;}
    if(req.url?.endsWith('/token/introspect')){
      calls++;assert.equal(req.headers.authorization,`Basic ${Buffer.from('backend:'+ 's'.repeat(32)).toString('base64')}`);
      let body='';for await(const chunk of req)body+=String(chunk);const token=new URLSearchParams(body).get('token')!;const claims=JSON.parse(Buffer.from(token.split('.')[1]!,'base64url').toString()) as JWTPayload;
      if(gate)await gate;
      if(typeof override==='object'&&override.redirectTo){res.statusCode=302;res.setHeader('location',String(override.redirectTo));res.end();return;}
      res.setHeader('content-type','application/json');res.end(typeof override==='string'?override:JSON.stringify({...{active,sub:claims.sub,client_id:claims.azp,exp:claims.exp},...override}));return;
    }
    unexpected++;res.statusCode=404;res.end();
  });
  await new Promise<void>(r=>idp.listen(0,'127.0.0.1',r));const address=idp.address();assert(address&&typeof address==='object');const issuer=`http://127.0.0.1:${address.port}/realms/fixture`;
  const store=new Store(dbPath);const identity=bootstrapOwner(store,{issuer,subject:'owner-subject'});
  const first=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Windows fixture'});
  const second=enrollOperatorDevice(store,{clientId:`polyloquy-device-${randomUUID()}`,label:'Second fixture'});store.close();
  const oidc:OidcOptions={issuer,audience:'polyloquy-api',introspectionClientId:'backend',introspectionSecret:'s'.repeat(32),testLoopback:true};
  let api=await createApp({dbPath,workspaceRoot:join(root,'tools'),oidc});
  async function token(patch:JWTPayload={},client=first.clientId,headerType='JWT'){const now=Math.floor(Date.now()/1000);return new SignJWT({iss:issuer,sub:'owner-subject',aud:'polyloquy-api',iat:now,exp:now+300,jti:randomUUID(),typ:'Bearer',azp:client,sid:'fixture-session',scope:'openid polyloquy:owner',auth_time:now,acr:'2',...patch}).setProtectedHeader({alg:'RS256',kid:'fixture-key',typ:headerType}).sign(pair.privateKey);}
  const headers=(value:string)=>({authorization:`Bearer ${value}`,'x-polyloquy-agency':identity.id,'x-polyloquy-epoch':identity.epoch,'x-polyloquy-workspace':identity.workspaceId});
  return {root,dbPath,oidc,identity,first,second,token,headers,get api(){return api;},setActive(value:boolean){active=value;},get calls(){return calls;},get unexpected(){return unexpected;},override(value:typeof override){override=value;},hold(value:Promise<void>|undefined){gate=value;},async reopen(){await api.app.close();api=await createApp({dbPath,workspaceRoot:join(root,'tools'),oidc});},async close(){await api.app.close();idp.closeAllConnections();await new Promise<void>(r=>idp.close(()=>r()));assert.match(basename(root),/^polyloquy-security-/);assert(resolve(root).startsWith(resolve(tmpdir())+sep));rmSync(root,{recursive:true,force:true});}};
}

test('OIDC boundary protects every API, enforces binding and signed owner/device/token claims without credential leaks',async()=>{
  const f=await fixture();try{
    assert.throws(()=>new AgencySecurity(f.api.store,{...f.oidc,issuer:'do-not-log-this-malformed-issuer'}),error=>error instanceof Error&&!error.message.includes('do-not-log-this'));
    const token=await f.token();const headers=f.headers(token);
    for(const url of ['/api/state','/api/models','/api/routing','/api/events/replay?roomId=missing','/api/devices','/api/health','/api/session','/%61pi/state'])assert.equal((await f.api.app.inject({url})).statusCode,401,url);
    const session=await f.api.app.inject({url:'/api/session',headers:{authorization:`Bearer ${token}`}});assert.equal(session.statusCode,200);assert.equal(session.json().id,f.identity.id);assert.equal(session.json().subject,undefined);
    assert.equal((await f.api.app.inject({url:'/api/state',headers:{authorization:`Bearer ${token}`}})).statusCode,409);
    assert.equal((await f.api.app.inject({url:'/api/state',headers:{...headers,'x-polyloquy-workspace':randomUUID()}})).statusCode,409);
    assert.equal((await f.api.app.inject({url:'/api/state',headers})).statusCode,200);
    assert.equal((await f.api.app.inject({url:'/api/state?access_token=do-not-accept',headers})).statusCode,400);
    for(const patch of [{typ:'ID'},{acr:'1'},{iss:'https://foreign.invalid/realm'},{sub:'other-owner'},{aud:'other-api'},{azp:'generic-shared-client'},{azp:`polyloquy-device-${randomUUID()}`},{scope:'openid'},{exp:Math.floor(Date.now()/1000)-1},{exp:Math.floor(Date.now()/1000)+3600},{act:{sub:'other'}},{sid:''}]){
      const rejected=await f.api.app.inject({url:'/api/state',headers:f.headers(await f.token(patch))});assert.equal(rejected.statusCode,401);assert(!rejected.body.includes(token));
    }
    const mutated=token.slice(0,-8)+'AAAAAAAA';assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(mutated)})).statusCode,401);
    const room=await f.api.app.inject({method:'POST',url:'/api/rooms',headers,payload:{name:'Authorized workspace'}});assert.equal(room.statusCode,201);
    const attempted=f.api.store.db.prepare("SELECT data FROM events WHERE type='security.command_attempt'").all();assert(attempted.length>0);assert(!JSON.stringify(attempted).includes(token));assert(!JSON.stringify(attempted).includes('s'.repeat(32)));
    const count=f.calls;f.setActive(false);assert.equal((await f.api.app.inject({url:'/api/models',headers})).statusCode,401);assert(f.calls>count);
  }finally{await f.close();}
});

test('local revocation during awaited introspection prevents command admission and survives reopening without downgrade',async()=>{
  const f=await fixture();let release=()=>{};try{
    const token=await f.token();const principal=await f.api.security!.authenticate(`Bearer ${token}`);
    f.hold(new Promise<void>(r=>{release=r;}));const prior=f.calls;
    const pending=f.api.app.inject({method:'POST',url:'/api/rooms',headers:f.headers(token),payload:{name:'Must not be admitted'}});
    while(f.calls===prior)await new Promise(r=>setTimeout(r,5));
    f.api.security!.revoke(f.first.id,principal);release();f.hold(undefined);
    assert.equal((await pending).statusCode,401);assert.equal(f.api.store.list('rooms').length,0);
    await f.reopen();assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(token)})).statusCode,401);
    assert.throws(()=>enrollOperatorDevice(f.api.store,{clientId:f.first.clientId,label:'Revival'}));
    await f.api.app.close();await assert.rejects(()=>createApp({dbPath:f.dbPath}),/downgrade/);
    await f.reopen(); // close is idempotent; restore the fixture's owned app for cleanup.
  }finally{release();f.hold(undefined);await f.close();}
});

test('two authenticated installations receive one result when work settles during pause and a peer resumes after restart', async t => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const mock = getAdapter('mock');
  const invoke = mock.invoke.bind(mock);
  const calls = t.mock.method(mock, 'invoke', async (request: ProviderRequest) => {
    await gate;
    return invoke(request);
  });
  try {
    const first = await f.token({ sid: randomUUID() });
    const second = await f.token({ sid: randomUUID() }, f.second.clientId);
    const listen = () => f.api.app.listen({ host: '127.0.0.1', port: 0 });
    let origin = await listen();
    async function request<T>(token: string, path: string, data?: object, status = 200): Promise<T> {
      const response = await fetch(origin + '/api' + path, {
        headers: { ...f.headers(token), ...(data && { 'content-type': 'application/json' }) },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const value = await response.json();
      assert.equal(response.status, status, path);
      return value as T;
    }
    const room = await request<Room>(first, '/rooms', { name: 'Peer control' }, 201);
    const base = '/rooms/' + room.id;
    const thread = await request<Thread>(first, base + '/threads', { title: 'Pause and resume' }, 201);
    const agent = await request<Agent>(first, base + '/agents', { modelId: 'mock-alpha', label: 'Reviewer' }, 201);
    const sent = await request<AgentCommunication>(first, base + '/communications', {
      requestKey: randomUUID(), threadId: thread.id, kind: 'work_request', body: 'Review the evidence',
      mentions: [{ kind: 'agent', agentId: agent.id }],
    }, 201);
    type Page = { items: { communication: AgentCommunication; deliveries: AgentDelivery[] }[] };
    const inbox = await request<Page>(second, base + '/communications?agentId=' + agent.id);
    assert.deepEqual(inbox.items.map(i => i.communication.id), [sent.id]);
    assert.equal(calls.mock.callCount(), 0);
    const activate = base + '/deliveries/' + inbox.items[0]!.deliveries[0]!.id + '/activate';
    const input = { expectedAgentVersion: agent.version };
    const task = await request<AgentTask>(first, activate, input);
    const control = base + '/tasks/' + task.id + '/control';
    assert.equal(task.state, 'running');
    const paused = await request<AgentTask>(second, control, { action: 'pause' });
    assert.equal(paused.state, 'paused');
    release();
    const deadline = Date.now() + 5000;
    while (f.api.engine.active.size) {
      assert.ok(Date.now() < deadline, 'Provider did not finish');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(f.api.store.require<Run>('runs', task.runId).state, 'paused');
    assert.equal(f.api.store.list('artifacts', { runId: task.runId }).length, 1);
    await f.reopen();
    origin = await listen();
    const resumed = await request<AgentTask>(second, control, { action: 'resume' });
    assert.equal(resumed.state, 'completed');
    assert.ok(resumed.responseCommunicationId);
    await request(first, control, { action: 'resume' }, 409);
    assert.deepEqual(await request(first, activate, input), resumed);
    const results = await request<Page>(first, base + '/communications');
    assert.deepEqual(results.items.map(i => i.communication.id), [resumed.responseCommunicationId]);
    assert.equal(results.items[0]!.communication.parentId, sent.id);
    assert.deepEqual(await request(second, base + '/communications'), results);
    const replay = '/events/replay?protocolVersion=1&roomId=' + room.id;
    const { events, hasMore } = await request<ReplayPage>(second, replay);
    assert.equal(hasMore, false);
    assert.deepEqual((await request<ReplayPage>(first, replay)).events, events);
    const transitions = events.filter(e => e.type === 'task.updated').map(e => (e.data as AgentTask).state);
    assert.deepEqual(transitions, ['queued', 'running', 'paused', 'queued', 'completed']);
    assert.equal(events.filter(e => e.type === 'communication.created' && (e.data as AgentCommunication).kind === 'result').length, 1);
    await request(second, '/devices/' + f.first.id + '/revoke', {});
    await f.reopen();
    origin = await listen();
    await request(first, activate, input, 401);
    assert.deepEqual(await request(second, activate, input), resumed);
    assert.deepEqual(await request(second, base + '/communications'), results);
    assert.equal(calls.mock.callCount(), 1);
    assert.equal(f.api.store.require<Run>('runs', task.runId).invocations, 1);
    assert.equal(f.api.store.list('usage').length, 1);
    assert.equal(f.api.store.list('artifacts').length, 1);
  } finally { release(); await f.close(); }
});

test('authenticated decisions require the reviewed digest and attribute one outcome to each active installation', async () => {
  const f = await fixture();
  try {
    const ownerToken = await f.token();
    const peerToken = await f.token({}, f.second.clientId);
    const ownerHeaders = f.headers(ownerToken);
    const roomResponse = await f.api.app.inject({
      method: 'POST', url: '/api/rooms', headers: ownerHeaders, payload: { name: 'Approval review fixture' },
    });
    assert.equal(roomResponse.statusCode, 201);
    const room = roomResponse.json<Room>();
    const threadResponse = await f.api.app.inject({
      method: 'POST', url: `/api/rooms/${room.id}/threads`, headers: ownerHeaders, payload: { title: 'Review' },
    });
    assert.equal(threadResponse.statusCode, 201);
    const thread = threadResponse.json<Thread>();
    const run = f.api.engine.create(thread.id, {
      prompt: 'Review scoped artifact actions', mode: 'manual', requestKey: randomUUID(),
      participants: [{ modelId: 'mock-alpha', label: 'Reviewer', role: 'worker' }],
    }, false);
    // Keep the fixture's run nonterminal without scheduling inference.
    const paused = f.api.engine.control(run.id, 'pause');
    const privateContent = 'Synthetic private action text';
    const first = f.api.broker.request(paused, 'artifact.create', { name: 'Kept', content: privateContent });
    const second = f.api.broker.request(paused, 'artifact.create', { name: 'Declined', content: privateContent });
    const decide = (approval: Approval, token: string, payload: Record<string, unknown>) =>
      f.api.app.inject({ method: 'POST', url: `/api/approvals/${approval.id}`, headers: f.headers(token), payload });
    const state = (approval: Approval) => f.api.store.require<Approval>('approvals', approval.id).state;
    const artifacts = () => f.api.store.list<Artifact>('artifacts', { runId: run.id });
    const audit = () => f.api.store.db.prepare(
      "SELECT id, room_id, run_id, data FROM events WHERE type='security.approval_decided' ORDER BY id",
    ).all();

    assert.equal((await decide(first, peerToken, { decision: 'approve' })).statusCode, 400);
    assert.equal((await decide(first, peerToken, { decision: 'approve', digest: first.digest + '\n' })).statusCode, 400);
    assert.equal((await decide(first, peerToken, { decision: 'approve', digest: second.digest })).statusCode, 409);
    assert.equal((await decide(second, peerToken, { decision: 'deny', digest: first.digest })).statusCode, 409);
    assert.equal((await decide(first, peerToken, {
      decision: 'approve', digest: first.digest, deviceId: f.first.id,
    })).statusCode, 400);
    assert.equal(state(first), 'pending');
    assert.equal(state(second), 'pending');
    assert.equal(artifacts().length, 0);
    assert.equal(audit().length, 0);

    const approved = await decide(first, peerToken, { decision: 'approve', digest: first.digest });
    assert.equal(approved.statusCode, 200);
    assert.equal(approved.json<Approval>().state, 'executed');
    assert.equal((await decide(first, ownerToken, { decision: 'approve', digest: first.digest })).statusCode, 409);
    assert.deepEqual(artifacts().map(artifact => artifact.name), ['Kept']);
    assert.equal(audit().length, 1);
    const revoke = await f.api.app.inject({
      method: 'POST', url: `/api/devices/${f.second.id}/revoke`, headers: ownerHeaders, payload: {},
    });
    assert.equal(revoke.statusCode, 200);
    assert.equal((await decide(second, peerToken, { decision: 'deny', digest: second.digest })).statusCode, 401);
    assert.equal(state(second), 'pending');
    assert.equal(audit().length, 1);
    assert.equal((await decide(second, ownerToken, { decision: 'deny', digest: second.digest })).statusCode, 200);
    assert.equal(state(second), 'denied');
    assert.deepEqual(artifacts().map(artifact => artifact.name), ['Kept']);

    const rows = audit();
    const expectedActor = {
      agencyId: f.identity.id, accountId: f.identity.accountId, workspaceId: f.identity.workspaceId,
      subject: f.identity.subject, roomId: room.id, runId: run.id,
    };
    assert.deepEqual(rows.map(({ data, room_id, run_id }) => [JSON.parse(String(data)), room_id, run_id]), [
      [{ ...expectedActor, deviceId: f.second.id, approvalId: first.id, decision: 'approve', digest: first.digest }, null, null],
      [{ ...expectedActor, deviceId: f.first.id, approvalId: second.id, decision: 'deny', digest: second.digest }, null, null],
    ]);
    assert(!JSON.stringify(rows).includes(privateContent));
    assert(!JSON.stringify(rows).includes(peerToken));
    const created = f.api.store.db.prepare("SELECT id FROM events WHERE type='artifact.created'").get();
    assert(Number(rows[0]?.id) < Number(created?.id));
    const replay = await f.api.app.inject({ url: `/api/events/replay?roomId=${room.id}`, headers: ownerHeaders });
    assert.equal(replay.statusCode, 200);
    assert(!replay.body.includes('security.approval_decided'));
    await f.reopen();
    assert.deepEqual(audit(), rows);
    assert.deepEqual(artifacts().map(artifact => artifact.name), ['Kept']);
  } finally {
    await f.close();
  }
});

test('MFA age gates device-policy changes, logout revokes its device, and epoch reset invalidates old bindings',async()=>{
  const f=await fixture();try{
    const stale=await f.token({auth_time:Math.floor(Date.now()/1000)-301});
    assert.equal((await f.api.app.inject({method:'POST',url:`/api/devices/${f.second.id}/revoke`,headers:f.headers(stale),payload:{}})).statusCode,403);
    const token=await f.token();const headers=f.headers(token);
    assert.equal((await f.api.app.inject({method:'POST',url:`/api/devices/${f.second.id}/revoke`,headers,payload:{}})).statusCode,200);
    assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(await f.token({},f.second.clientId))})).statusCode,401);
    assert.equal((await f.api.app.inject({method:'POST',url:'/api/session/logout',headers,payload:{}})).statusCode,200);
    assert.equal((await f.api.app.inject({url:'/api/state',headers})).statusCode,401);
    const before=agencyIdentity(f.api.store)!;const after=resetSecurityEpoch(f.api.store);assert.equal(after.id,before.id);assert.notEqual(after.epoch,before.epoch);
    assert.throws(()=>bootstrapOwner(f.api.store,{issuer:f.oidc.issuer,subject:'replacement'}));
  }finally{await f.close();}
});

test('authenticated SSE closes immediately on local revocation and cannot deliver later events',async()=>{
  const f=await fixture();try{
    const closed:string[]=[];
    f.api.app.addHook('onRequest',(req,reply,done)=>{
      if(req.url.startsWith('/api/events?')){
        const end=reply.raw.end.bind(reply.raw);const destroy=reply.raw.destroy.bind(reply.raw);
        reply.raw.end=((...args:unknown[])=>{closed.push('graceful-end');return Reflect.apply(end,reply.raw,args);}) as typeof reply.raw.end;
        reply.raw.destroy=((...args:unknown[])=>{closed.push('abort');return Reflect.apply(destroy,reply.raw,args);}) as typeof reply.raw.destroy;
      }done();
    });
    const token=await f.token();const headers=f.headers(token);
    const room=(await f.api.app.inject({method:'POST',url:'/api/rooms',headers,payload:{name:'Event boundary'}})).json<{id:string}>();
    const address=await f.api.app.listen({host:'127.0.0.1',port:0});const abort=new AbortController();
    const response=await fetch(`${address}/api/events?roomId=${room.id}&after=${f.api.store.cursor()}`,{headers,signal:abort.signal});assert.equal(response.status,200);const reader=response.body!.getReader();await reader.read();
    const logout=await f.api.app.inject({method:'POST',url:'/api/session/logout',headers,payload:{}});assert.equal(logout.statusCode,200);
    f.api.store.event('must.not.deliver',{secret:'new-event'},{roomId:room.id});
    let ended=false;try{ended=(await reader.read()).done===true;}catch{ended=true;}assert(ended);assert(closed.includes('abort'));assert(!closed.includes('graceful-end'));abort.abort();
  }finally{await f.close();}
});

test('IdP timeout fails command admission closed without stale-cache authorization',async()=>{
  const f=await fixture();let release=()=>{};try{
    const token=await f.token();assert.equal((await f.api.app.inject({url:'/api/models',headers:f.headers(token)})).statusCode,200);
    f.hold(new Promise<void>(r=>{release=r;}));
    const response=await f.api.app.inject({method:'POST',url:'/api/rooms',headers:f.headers(token),payload:{name:'Not authorized during IdP outage'}});
    assert.equal(response.statusCode,401);assert.equal(f.api.store.list('rooms').length,0);assert(!response.body.includes(token));
  }finally{release();f.hold(undefined);await f.close();}
});

test('synchronous audit-time revocation cannot slip a command between final authorization and its handler',async()=>{
  const f=await fixture();try{
    const token=await f.token();const principal=await f.api.security!.authenticate(`Bearer ${token}`);
    f.api.store.events.on('event',event=>{if(event.type==='security.command_attempt')f.api.security!.revoke(f.first.id,principal);});
    const response=await f.api.app.inject({method:'POST',url:'/api/rooms',headers:f.headers(token),payload:{name:'Never admitted'}});
    assert.equal(response.statusCode,401);assert.equal(f.api.store.list('rooms').length,0);
  }finally{await f.close();}
});

test('unauthenticated admission is bounded before IdP work and denial audit omits submitted credentials',async()=>{
  const f=await fixture();try{
    let throttled=0;
    for(let i=0;i<70;i++){
      const response=await f.api.app.inject({url:'/api/state',headers:{authorization:'Bearer never-log-this'}});
      assert([401,429].includes(response.statusCode));if(response.statusCode===429)throttled++;
    }
    assert(throttled>0);assert.equal(f.calls,0);
    const events=f.api.store.db.prepare("SELECT data FROM events WHERE type IN ('security.auth_denied','security.auth_throttled')").all();
    assert(events.length>0);assert(!JSON.stringify(events).includes('never-log-this'));
  }finally{await f.close();}
});

test('introspection mismatches, redirects, malformed/oversized bodies and wrong JOSE header/algorithm fail closed',async()=>{
  const f=await fixture();try{
    const token=await f.token();
    for(const override of [{sub:'foreign'},{client_id:'foreign'},{exp:1},'{invalid-json',JSON.stringify({active:true,padding:'x'.repeat(40000)}),{redirectTo:`${f.oidc.issuer}/do-not-follow`}]){
      f.override(override);const response=await f.api.app.inject({url:'/api/state',headers:f.headers(token)});assert.equal(response.statusCode,401);assert(!response.body.includes('s'.repeat(32)));
    }
    assert.equal(f.unexpected,0);f.override(undefined);
    const count=f.calls;
    assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(await f.token({},f.first.clientId,'ID'))})).statusCode,401);
    const forged=await new SignJWT({sub:'owner-subject'}).setProtectedHeader({alg:'HS256',typ:'JWT'}).sign(new TextEncoder().encode('x'.repeat(32)));
    assert.equal((await f.api.app.inject({url:'/api/state',headers:f.headers(forged)})).statusCode,401);assert.equal(f.calls,count);
  }finally{await f.close();}
});

test('active device management stays visible beyond the bounded tombstone history',async()=>{
  const f=await fixture();try{
    for(let i=0;i<120;i++){
      const device={...f.first,id:randomUUID(),clientId:`polyloquy-device-${randomUUID()}`,state:'revoked'};
      f.api.store.db.prepare('INSERT INTO security_devices(id,client_id,data) VALUES(?,?,?)').run(device.id,device.clientId,JSON.stringify(device));
    }
    const response=await f.api.app.inject({url:'/api/devices',headers:f.headers(await f.token())});assert.equal(response.statusCode,200);
    const data=response.json<{items:Array<{id:string}>;historyTruncated:boolean}>();assert.equal(data.items.length,100);assert(data.historyTruncated);assert(data.items.some(d=>d.id===f.first.id));assert(data.items.some(d=>d.id===f.second.id));
  }finally{await f.close();}
});

test('secure stream byte ceiling and simulated slow-consumer buffer abort without flushing another event',async()=>{
  const f=await fixture();try{
    let responseRaw:import('node:http').ServerResponse|undefined;
    f.api.app.addHook('onRequest',(req,reply,done)=>{if(req.url.startsWith('/api/events?'))responseRaw=reply.raw;done();});
    const token=await f.token();const headers=f.headers(token);
    const room=(await f.api.app.inject({method:'POST',url:'/api/rooms',headers,payload:{name:'Stream bounds'}})).json<{id:string}>();
    const address=await f.api.app.listen({host:'127.0.0.1',port:0});
    for(const mode of ['byte-ceiling','slow-consumer']){
      const controller=new AbortController();const response=await fetch(`${address}/api/events?roomId=${room.id}&after=${f.api.store.cursor()}`,{headers,signal:controller.signal});const reader=response.body!.getReader();await reader.read();assert(responseRaw);
      if(mode==='slow-consumer')Object.defineProperty(responseRaw,'writableLength',{configurable:true,get:()=>2_000_000});
      f.api.store.event('must.not.flush',{content:mode==='byte-ceiling'?'x'.repeat(1_100_000):'must-not-deliver'},{roomId:room.id});
      let closed=false;try{closed=(await reader.read()).done===true;}catch{closed=true;}assert(closed,mode);assert(responseRaw.destroyed);controller.abort();
    }
  }finally{await f.close();}
});

test('stream delivery stops on token expiry and failed IdP revalidation within the declared freshness bound',async()=>{
  for(const mode of ['expiry','idp-outage']){
    const f=await fixture();let release=()=>{};try{
      const setupToken=await f.token();const room=(await f.api.app.inject({method:'POST',url:'/api/rooms',headers:f.headers(setupToken),payload:{name:'Freshness test'}})).json<{id:string}>();
      const token=mode==='expiry'?await f.token({exp:Math.floor(Date.now()/1000)+2}):setupToken;
      const address=await f.api.app.listen({host:'127.0.0.1',port:0});const controller=new AbortController();
      const response=await fetch(`${address}/api/events?roomId=${room.id}&after=${f.api.store.cursor()}`,{headers:f.headers(token),signal:controller.signal});assert.equal(response.status,200);const reader=response.body!.getReader();await reader.read();
      if(mode==='idp-outage')f.hold(new Promise<void>(r=>{release=r;}));
      await new Promise(r=>setTimeout(r,mode==='expiry'?2500:5200));
      f.api.store.event('must.not.deliver',{value:'after-authorization-expired'},{roomId:room.id});
      let ended=false;try{ended=(await reader.read()).done===true;}catch{ended=true;}assert(ended,mode);controller.abort();
    }finally{release();f.hold(undefined);await f.close();}
  }
});

test('authenticated replay drains a large backlog and delivers concurrent writes in order', async t => {
  const f = await fixture();
  const controller = new AbortController();
  try {
    const { app, store } = f.api;
    const headers = f.headers(await f.token());
    const roomId = randomUUID(), scope = {roomId};
    store.put('rooms', {id: roomId, name: 'Catch-up', context: '', createdAt: new Date().toISOString()});
    const other = randomUUID();
    store.put('rooms', {id: other, name: 'Other', context: '', createdAt: new Date().toISOString()});
    const start = store.event('before', {}, scope).id;
    const expected: number[] = [];
    const text = 'a'.repeat(96000);
    store.tx(() => {
      for (let i = 0; i < 80; i++) expected.push(store.event('message.updated', { i, text }, scope).id);
    });
    const origin = await app.listen({host: '127.0.0.1', port: 0});
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const response = await fetch(origin + '/api/events?protocolVersion=1&roomId=' + roomId + '&after=0', {
      headers: { ...headers, 'Last-Event-ID': String(start) }, signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader(), decoder = new TextDecoder();
    const ids: number[] = [];
    let pending = '', connected = 0, total = 0;
    while (ids.length < 82) {
      const { done, value } = await reader.read();
      assert.ok(!done && value);
      total += value.length;
      pending += decoder.decode(value, {stream: true});
      const frames = pending.split('\n\n');
      pending = frames.pop()!;
      for (const frame of frames) {
        if (frame === ': connected') { connected++; continue; }
        if (frame.startsWith(':')) continue;
        const [id, data] = frame.split('\n');
        const event = JSON.parse(data!.slice(6));
        assert.equal(id, 'id: ' + event.id);
        assert.equal(event.roomId, roomId);
        if (ids.length < 80) assert.ok(event.data.text === text && event.data.i === ids.length);
        ids.push(event.id);
        if (ids.length === 1) {
          store.event('unrelated', {}, { roomId: other });
          expected.push(store.event('concurrent', {}, scope).id);
        }
        if (ids.length === 81) expected.push(store.event('live', {}, scope).id);
      }
    }
    assert.deepEqual(ids, expected);
    assert.equal(connected, 1);
    t.diagnostic(JSON.stringify({ bytes: total, delivered: ids.length, connections: connected }));
  } finally {
    controller.abort();
    await f.close();
  }
});

test('revocation while waiting for drain cancels catch-up and drops later writes', async () => {
  const f = await fixture();
  const controller = new AbortController();
  try {
    const { app, store, security } = f.api;
    let raw: import('node:http').ServerResponse | undefined;
    let writes = 0;
    app.addHook('onRequest', (req, reply, done) => {
      if (req.url.startsWith('/api/events?')) {
        raw = reply.raw;
        const write = raw.write.bind(raw);
        raw.write = ((chunk: string) => {
          writes++;
          write(chunk);
          return false; // The first small write was accepted. Hold its drain signal.
        }) as typeof raw.write;
      }
      done();
    });
    const roomId = randomUUID(), scope = {roomId};
    store.put('rooms', {id: roomId, name: 'Pressure', context: '', createdAt: new Date().toISOString()});
    store.event('first', {}, scope);
    store.event('waiting', {}, scope);
    const actor = await security!.authenticate('Bearer ' + await f.token({}, f.second.clientId));
    const origin = await app.listen({host: '127.0.0.1', port: 0});
    const listeners = store.events.listenerCount('event');
    const res = await fetch(origin + '/api/events?roomId=' + roomId, {
      headers: f.headers(await f.token()), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    });
    const reader = res.body!.getReader();
    assert.ok(!(await reader.read()).done && raw);
    store.event('later', {}, scope);
    assert.equal(writes, 1);
    assert.ok(raw.listenerCount('drain') > 0);
    security!.revoke(f.first.id, actor);
    assert.ok(raw.destroyed);
    assert.equal(store.events.listenerCount('event'), listeners);
    raw.emit('drain');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(writes, 1);
    assert.equal(raw.listenerCount('drain'), 0);
  } finally {
    controller.abort();
    await f.close();
  }
});
