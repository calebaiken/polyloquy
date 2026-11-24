import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from 'jose';
import type {
  Agent,
  AgentCommunication,
  AgentTask,
  Artifact,
  Message,
  Objective,
  ObjectiveDetail,
  ObjectivePage,
  Room,
  Run,
  SearchPage,
  Thread,
} from '../shared/types.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/storage.js';
import { bootstrapOwner, enrollOperatorDevice, type OidcOptions } from '../server/security.js';

type Application = Awaited<ReturnType<typeof createApp>>;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-a2-'));
  return {
    root,
    clean() {
      assert.match(basename(root), /^polyloquy-a2-/);
      assert(resolve(root).startsWith(resolve(tmpdir()) + sep));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function waitForRun(app: Application, runId: string): Promise<Run> {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const run = app.store.require<Run>('runs', runId);
    if (['completed', 'failed', 'cancelled', 'blocked'].includes(run.state)) return run;
    await new Promise(resolveWait => setTimeout(resolveWait, 15));
  }
  throw new Error(`Timed out waiting for run ${runId}`);
}

test('scoped search enforces room isolation, wildcard escaping, multi-term matching, and stable pagination across concurrent writes', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'a2-search.sqlite');
  const options = { dbPath, workspaceRoot: join(temp.root, 'tools') };
  let app: Application | undefined = await createApp(options);
  try {
    const roomA = (await app.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'Alpha Room' } })).json<Room>();
    const roomB = (await app.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'Beta Room' } })).json<Room>();
    const threadA1 = (await app.app.inject({ method: 'POST', url: `/api/rooms/${roomA.id}/threads`, payload: { title: 'CanaryToken-7741 Thread A1' } })).json<Thread>();
    const threadA2 = (await app.app.inject({ method: 'POST', url: `/api/rooms/${roomA.id}/threads`, payload: { title: 'Secondary Thread A2' } })).json<Thread>();
    const threadB1 = (await app.app.inject({ method: 'POST', url: `/api/rooms/${roomB.id}/threads`, payload: { title: 'CanaryToken-7741 Foreign Thread' } })).json<Thread>();

    const agentA = (await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/agents`,
      payload: { modelId: 'mock-alpha', label: 'A-Analyst', role: 'Analyst' },
    })).json<Agent>();
    const agentB = (await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomB.id}/agents`,
      payload: { modelId: 'mock-alpha', label: 'B-Analyst', role: 'Analyst' },
    })).json<Agent>();

    const runA = (await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadA1.id}/runs`,
      payload: {
        prompt: 'Inspect CanaryToken-7741 and 100%_verified\\done baseline',
        mode: 'manual',
        requestKey: randomUUID(),
        participants: [{ agentId: agentA.id }],
      },
    })).json<Run>();
    await waitForRun(app, runA.id);

    const runB = (await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadB1.id}/runs`,
      payload: {
        prompt: 'CanaryToken-7741 leaked secret',
        mode: 'manual',
        requestKey: randomUUID(),
        participants: [{ agentId: agentB.id }],
      },
    })).json<Run>();
    await waitForRun(app, runB.id);

    // Seed an unrelated decoy message that would falsely match unescaped % or _ wildcards.
    const decoyMsg: Message = {
      id: randomUUID(),
      roomId: roomA.id,
      threadId: threadA2.id,
      origin: 'user',
      kind: 'message',
      content: 'Progress is 100Xverifieddone without literal symbols',
      references: [],
      status: 'complete',
      createdAt: '2026-11-20T00:00:01.000Z',
    };
    app.store.put('messages', decoyMsg);

    const literalMsg: Message = {
      id: randomUUID(),
      roomId: roomA.id,
      threadId: threadA2.id,
      origin: 'agent',
      agentId: agentA.id,
      kind: 'message',
      content: 'Progress is 100%_verified\\done after checks',
      references: [],
      status: 'complete',
      createdAt: '2026-11-20T00:00:02.000Z',
    };
    app.store.put('messages', literalMsg);

    const artifactA: Artifact = {
      id: randomUUID(),
      roomId: roomA.id,
      runId: runA.id,
      name: 'CanaryToken-7741 Report',
      content: 'Evidence payload inside Room A',
      createdAt: '2026-11-20T00:00:03.000Z',
    };
    const artifactB: Artifact = {
      id: randomUUID(),
      roomId: roomB.id,
      runId: runB.id,
      name: 'CanaryToken-7741 Foreign Report',
      content: 'Secret payload inside Room B',
      createdAt: '2026-11-20T00:00:03.000Z',
    };
    app.store.put('artifacts', artifactA);
    app.store.put('artifacts', artifactB);

    await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/communications`,
      payload: {
        requestKey: randomUUID(),
        threadId: threadA1.id,
        kind: 'note',
        mentions: [{ kind: 'agent', agentId: agentA.id }],
        body: 'CanaryToken-7741 note to A-Analyst',
      },
    });
    await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomB.id}/communications`,
      payload: {
        requestKey: randomUUID(),
        threadId: threadB1.id,
        kind: 'note',
        mentions: [{ kind: 'agent', agentId: agentB.id }],
        body: 'CanaryToken-7741 note to B-Analyst',
      },
    });

    await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: {
        requestKey: randomUUID(),
        title: 'Verify CanaryToken-7741 goal',
        description: 'Room A objective',
        threadId: threadA1.id,
        ownerAgentId: agentA.id,
      },
    });
    await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomB.id}/objectives`,
      payload: {
        requestKey: randomUUID(),
        title: 'Foreign CanaryToken-7741 goal',
        description: 'Room B objective',
        threadId: threadB1.id,
        ownerAgentId: agentB.id,
      },
    });

    // Cross-room isolation across all 5 searchable kinds.
    const roomASearch = await app.app.inject(`/api/rooms/${roomA.id}/search?q=CanaryToken-7741&scope=all`);
    assert.equal(roomASearch.statusCode, 200);
    const bodyA = roomASearch.json<SearchPage>();
    assert(bodyA.hits.length >= 5);
    assert(bodyA.hits.every(hit => hit.roomId === roomA.id));
    assert.deepEqual(
      new Set(bodyA.hits.map(hit => hit.kind)),
      new Set(['thread', 'message', 'artifact', 'communication', 'objective']),
    );

    // Foreign threadId / agentId / roomId all return 404.
    assert.equal((await app.app.inject(`/api/rooms/${roomA.id}/search?q=CanaryToken-7741&threadId=${threadB1.id}`)).statusCode, 404);
    assert.equal((await app.app.inject(`/api/rooms/${roomA.id}/search?q=CanaryToken-7741&agentId=${agentB.id}`)).statusCode, 404);
    assert.equal((await app.app.inject(`/api/rooms/${randomUUID()}/search?q=CanaryToken-7741`)).statusCode, 404);

    // Literal LIKE escaping and multi-term AND matching.
    const wildcardRes = await app.app.inject(`/api/rooms/${roomA.id}/search?q=${encodeURIComponent('100%_verified\\done')}&scope=messages&threadId=${threadA2.id}`);
    assert.equal(wildcardRes.statusCode, 200);
    const wildcardHits = wildcardRes.json<SearchPage>().hits;
    assert.equal(wildcardHits.length, 1);
    assert.equal(wildcardHits[0]!.id, literalMsg.id);

    const multiTerm = await app.app.inject(`/api/rooms/${roomA.id}/search?q=${encodeURIComponent('CHECKS PROGRESS')}&scope=messages&threadId=${threadA2.id}`);
    assert.equal(multiTerm.statusCode, 200);
    assert.equal(multiTerm.json<SearchPage>().hits.length, 1);
    assert.equal(multiTerm.json<SearchPage>().hits[0]!.id, literalMsg.id);

    // Validation errors.
    for (const bad of ['', '   ', 'x'.repeat(201)]) {
      assert.equal((await app.app.inject(`/api/rooms/${roomA.id}/search?q=${encodeURIComponent(bad)}`)).statusCode, 400);
    }
    assert.equal((await app.app.inject(`/api/rooms/${roomA.id}/search?q=test&scope=bogus`)).statusCode, 400);
    assert.equal((await app.app.inject(`/api/rooms/${roomA.id}/search?q=test&cursor=not-valid-base64`)).statusCode, 400);

    // Stable keyset pagination across equal timestamps & concurrent inserts.
    const pageRoom = (await app.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'Pagination Room' } })).json<Room>();
    const pageThread = (await app.app.inject({ method: 'POST', url: `/api/rooms/${pageRoom.id}/threads`, payload: { title: 'PaginateMarker Thread' } })).json<Thread>();
    const seededIds: string[] = [`thread:${pageThread.id}`];
    const tiedTimestamp = '2026-11-21T12:00:00.000Z';
    for (let i = 0; i < 6; i++) {
      const m: Message = {
        id: randomUUID(),
        roomId: pageRoom.id,
        threadId: pageThread.id,
        origin: 'user',
        kind: 'message',
        content: `PaginateMarker item ${i}`,
        references: [],
        status: 'complete',
        createdAt: i < 3 ? tiedTimestamp : `2026-11-21T12:00:0${i}.000Z`,
      };
      app.store.put('messages', m);
      seededIds.push(`message:${m.id}`);
    }
    for (let i = 0; i < 4; i++) {
      const o: Objective = {
        id: randomUUID(),
        roomId: pageRoom.id,
        threadId: pageThread.id,
        title: `PaginateMarker objective ${i}`,
        description: '',
        status: 'open',
        version: 1,
        links: [],
        createdAt: i < 2 ? tiedTimestamp : `2026-11-21T12:00:1${i}.000Z`,
        updatedAt: tiedTimestamp,
      };
      app.store.put('objectives', o);
      seededIds.push(`objective:${o.id}`);
    }

    const p1Res = await app.app.inject(`/api/rooms/${pageRoom.id}/search?q=PaginateMarker&limit=3`);
    assert.equal(p1Res.statusCode, 200);
    const p1 = p1Res.json<SearchPage>();
    assert.equal(p1.hits.length, 3);
    assert.equal(p1.hasMore, true);
    assert(p1.nextCursor);

    // Concurrent newer message inserted between page 1 and page 2 must NOT disturb page 2..N.
    const concurrentMsg: Message = {
      id: randomUUID(),
      roomId: pageRoom.id,
      threadId: pageThread.id,
      origin: 'user',
      kind: 'message',
      content: 'PaginateMarker concurrent newcomer',
      references: [],
      status: 'complete',
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    };
    app.store.put('messages', concurrentMsg);

    const collected: string[] = p1.hits.map(h => `${h.kind}:${h.id}`);
    const fetchNextPage = async (pageCursor: string): Promise<SearchPage> => {
      const nextRes = await app!.app.inject(`/api/rooms/${pageRoom.id}/search?q=PaginateMarker&limit=3&cursor=${encodeURIComponent(pageCursor)}`);
      assert.equal(nextRes.statusCode, 200);
      return nextRes.json<SearchPage>();
    };
    let cursor: string | undefined = p1.nextCursor;
    while (cursor) {
      const nextPage: SearchPage = await fetchNextPage(cursor);
      for (const hit of nextPage.hits) collected.push(`${hit.kind}:${hit.id}`);
      cursor = nextPage.hasMore ? nextPage.nextCursor : undefined;
      if (!nextPage.hasMore) assert.equal(nextPage.nextCursor, undefined);
    }

    assert.equal(collected.length, seededIds.length, 'Every original seeded record must appear exactly once');
    assert.equal(new Set(collected).size, seededIds.length);
    for (const key of seededIds) assert(collected.includes(key));
    assert(!collected.includes(`message:${concurrentMsg.id}`));
  } finally {
    await app?.app.close();
    temp.clean();
  }
});

test('durable objectives link all evidence kinds, enforce idempotency/versioning/room scope, persist across reopen, and migrate from v6', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'a2-objectives.sqlite');
  const options = { dbPath, workspaceRoot: join(temp.root, 'tools') };
  let app: Application | undefined = await createApp(options);
  try {
    const roomA = (await app.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'Obj Room A' } })).json<Room>();
    const roomB = (await app.app.inject({ method: 'POST', url: '/api/rooms', payload: { name: 'Obj Room B' } })).json<Room>();
    const threadA = (await app.app.inject({ method: 'POST', url: `/api/rooms/${roomA.id}/threads`, payload: { title: 'Main Thread' } })).json<Thread>();
    const threadB = (await app.app.inject({ method: 'POST', url: `/api/rooms/${roomB.id}/threads`, payload: { title: 'Other Thread' } })).json<Thread>();
    const agentA = (await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/agents`,
      payload: { modelId: 'mock-alpha', label: 'Lead', role: 'Planner' },
    })).json<Agent>();

    // Create a run, message, artifact, communication, and agent_task in Room A.
    const runA = (await app.app.inject({
      method: 'POST',
      url: `/api/threads/${threadA.id}/runs`,
      payload: {
        prompt: 'Produce baseline output',
        mode: 'manual',
        requestKey: randomUUID(),
        participants: [{ agentId: agentA.id }],
      },
    })).json<Run>();
    await waitForRun(app, runA.id);
    const msgA = app.store.list<Message>('messages', { roomId: roomA.id, runId: runA.id }).find(m => m.origin === 'agent')!;
    const artA: Artifact = {
      id: randomUUID(),
      roomId: roomA.id,
      runId: runA.id,
      name: 'Baseline Summary',
      content: 'Artifact body text',
      createdAt: new Date().toISOString(),
    };
    app.store.put('artifacts', artA);

    const commA = (await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/communications`,
      payload: {
        requestKey: randomUUID(),
        threadId: threadA.id,
        kind: 'work_request',
        mentions: [{ kind: 'agent', agentId: agentA.id }],
        body: 'Verify artifact summary',
      },
    })).json<AgentCommunication>();
    const listDeliveries = app.store.list<{ id: string; roomId: string; communicationId: string }>('deliveries', { roomId: roomA.id });
    const deliveryA = listDeliveries.find(d => d.communicationId === commA.id)!;
    const taskA = (await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/deliveries/${deliveryA.id}/activate`,
      payload: { expectedAgentVersion: agentA.version },
    })).json<AgentTask>();
    await waitForRun(app, taskA.runId);

    const runCountBefore = app.store.list<Run>('runs', { roomId: roomA.id }).length;

    const reqKey = randomUUID();
    const createPayload = {
      requestKey: reqKey,
      title: 'Deliver verified A2 baseline',
      description: 'Track search and objective evidence',
      status: 'in_progress',
      threadId: threadA.id,
      ownerAgentId: agentA.id,
      links: [
        { kind: 'message', id: msgA.id, label: 'Agent response' },
        { kind: 'run', id: runA.id },
        { kind: 'artifact', id: artA.id },
        { kind: 'task', id: taskA.id },
        { kind: 'communication', id: commA.id },
      ],
    };
    const createdRes = await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: createPayload,
    });
    assert.equal(createdRes.statusCode, 201);
    const created = createdRes.json<Objective>();
    assert.equal(created.version, 1);
    assert.equal(created.links.length, 5);

    // Passive record invariant: creating objectives never runs a model.
    assert.equal(app.store.list<Run>('runs', { roomId: roomA.id }).length, runCountBefore);

    // Idempotent replay vs conflicting requestKey.
    const replayRes = await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: createPayload,
    });
    assert.equal(replayRes.statusCode, 201);
    assert.equal(replayRes.json<Objective>().id, created.id);
    assert.equal(app.store.list<Objective>('objectives', { roomId: roomA.id }).length, 1);

    const conflictRes = await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: { ...createPayload, title: 'Different title with same key' },
    });
    assert.equal(conflictRes.statusCode, 409);

    // Foreign-room linking / scoping rejected with 404 and zero writes.
    const foreignMsg: Message = {
      id: randomUUID(),
      roomId: roomB.id,
      threadId: threadB.id,
      origin: 'user',
      kind: 'message',
      content: 'Foreign message',
      references: [],
      status: 'complete',
      createdAt: new Date().toISOString(),
    };
    app.store.put('messages', foreignMsg);
    assert.equal((await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: {
        requestKey: randomUUID(),
        title: 'Cross room link attempt',
        links: [{ kind: 'message', id: foreignMsg.id }],
      },
    })).statusCode, 404);
    assert.equal((await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: { requestKey: randomUUID(), title: 'Foreign thread', threadId: threadB.id },
    })).statusCode, 404);
    assert.equal((await app.app.inject(`/api/rooms/${roomB.id}/objectives/${created.id}`)).statusCode, 404);

    // Detail endpoint resolves all 5 linked evidence types.
    const detailRes = await app.app.inject(`/api/rooms/${roomA.id}/objectives/${created.id}`);
    assert.equal(detailRes.statusCode, 200);
    const detail = detailRes.json<ObjectiveDetail>();
    assert.equal(detail.evidence.length, 5);
    assert(detail.evidence.every(e => !e.missing));
    assert.equal(detail.evidence.find(e => e.kind === 'artifact')?.threadId, threadA.id);

    // Optimistic version check & link mutation.
    const stalePatch = await app.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomA.id}/objectives/${created.id}`,
      payload: { expectedVersion: 99, status: 'blocked', blocker: 'Stale write' },
    });
    assert.equal(stalePatch.statusCode, 409);

    const blockedRes = await app.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomA.id}/objectives/${created.id}`,
      payload: {
        expectedVersion: 1,
        status: 'blocked',
        blocker: 'Waiting for owner review',
        removeLinks: [{ kind: 'run', id: runA.id }],
      },
    });
    assert.equal(blockedRes.statusCode, 200);
    const blocked = blockedRes.json<Objective>();
    assert.equal(blocked.version, 2);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.blocker, 'Waiting for owner review');
    assert.equal(blocked.links.length, 4);

    // Completing clears blocker automatically when blocker is omitted.
    const completedRes = await app.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomA.id}/objectives/${created.id}`,
      payload: { expectedVersion: 2, status: 'completed' },
    });
    assert.equal(completedRes.statusCode, 200);
    assert.equal(completedRes.json<Objective>().blocker, undefined);
    assert.equal(completedRes.json<Objective>().version, 3);

    // Events emitted to replay log.
    const replay = (await app.app.inject(`/api/events/replay?roomId=${roomA.id}&after=0`)).json<{ events: Array<{ type: string }> }>();
    const types = replay.events.map(e => e.type);
    assert(types.includes('objective.created'));
    assert(types.includes('objective.updated'));

    // Add second objective to verify list filtering and cursor pagination.
    await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: { requestKey: randomUUID(), title: 'Open follow-up', status: 'open' },
    });
    const page1 = (await app.app.inject(`/api/rooms/${roomA.id}/objectives?limit=1`)).json<ObjectivePage>();
    assert.equal(page1.items.length, 1);
    assert.equal(page1.hasMore, true);
    const page2 = (await app.app.inject(`/api/rooms/${roomA.id}/objectives?limit=1&after=${page1.nextCursor}`)).json<ObjectivePage>();
    assert.equal(page2.items.length, 1);
    assert.equal(page2.hasMore, false);
    assert.notEqual(page1.items[0]!.id, page2.items[0]!.id);

    const onlyOpen = (await app.app.inject(`/api/rooms/${roomA.id}/objectives?status=open`)).json<ObjectivePage>();
    assert.equal(onlyOpen.items.length, 1);
    assert.equal(onlyOpen.items[0]!.title, 'Open follow-up');

    // Persistence across full close and reopen.
    await app.app.close();
    app = await createApp(options);
    const afterReopen = await app.app.inject(`/api/rooms/${roomA.id}/objectives/${created.id}`);
    assert.equal(afterReopen.statusCode, 200);
    assert.equal(afterReopen.json<ObjectiveDetail>().objective.version, 3);

    // Verify v6 -> current migration upgrades cleanly without disturbing existing data.
    await app.app.close();
    app = undefined;
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec('DROP TABLE monitor_proposals; DROP TABLE project_monitors; DROP TABLE project_evidence; DROP TABLE project_bindings; DROP TABLE objectives; DELETE FROM migrations WHERE version>=7;');
    assert.equal(rawDb.prepare('SELECT MAX(version) AS v FROM migrations').get()?.v, 6);
    rawDb.close();

    app = await createApp(options);
    assert.equal(app.store.db.prepare('SELECT MAX(version) AS v FROM migrations').get()?.v, 9);
    assert.equal(app.store.list<Room>('rooms').length, 2);
    const postMigrateCreate = await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: { requestKey: randomUUID(), title: 'Created after v7 migration' },
    });
    assert.equal(postMigrateCreate.statusCode, 201);
  } finally {
    await app?.app.close();
    temp.clean();
  }
});

test('OIDC boundary protects search and objective routes, enforces binding headers, and audits actions', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'a2-oidc.sqlite');
  const pair = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(pair.publicKey), kid: 'a2-key', alg: 'RS256', use: 'sig' };
  const idp = createServer(async (req, res) => {
    if (req.url?.endsWith('/certs')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (req.url?.endsWith('/token/introspect')) {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const token = new URLSearchParams(body).get('token')!;
      const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as JWTPayload;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ active: true, sub: claims.sub, client_id: claims.azp, exp: claims.exp }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>(r => idp.listen(0, '127.0.0.1', r));
  const addr = idp.address();
  assert(addr && typeof addr === 'object');
  const issuer = `http://127.0.0.1:${addr.port}/realms/a2`;
  const store = new Store(dbPath);
  const identity = bootstrapOwner(store, { issuer, subject: 'owner-subject' });
  const device = enrollOperatorDevice(store, { clientId: `polyloquy-device-${randomUUID()}`, label: 'A2 test client' });
  store.close();

  const oidc: OidcOptions = {
    issuer,
    audience: 'polyloquy-api',
    introspectionClientId: 'backend',
    introspectionSecret: 's'.repeat(32),
    testLoopback: true,
  };
  const app = await createApp({ dbPath, workspaceRoot: join(temp.root, 'tools'), oidc });
  try {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      iss: issuer,
      sub: 'owner-subject',
      aud: 'polyloquy-api',
      iat: now,
      exp: now + 300,
      jti: randomUUID(),
      typ: 'Bearer',
      azp: device.clientId,
      sid: 'a2-sid',
      scope: 'openid polyloquy:owner',
      auth_time: now,
      acr: '2',
    }).setProtectedHeader({ alg: 'RS256', kid: 'a2-key', typ: 'JWT' }).sign(pair.privateKey);
    const headers = {
      authorization: `Bearer ${token}`,
      'x-polyloquy-agency': identity.id,
      'x-polyloquy-epoch': identity.epoch,
      'x-polyloquy-workspace': identity.workspaceId,
    };

    const room = (await app.app.inject({ method: 'POST', url: '/api/rooms', headers, payload: { name: 'OIDC A2 Room' } })).json<Room>();

    // Anonymous denied.
    assert.equal((await app.app.inject(`/api/rooms/${room.id}/search?q=test`)).statusCode, 401);
    assert.equal((await app.app.inject(`/api/rooms/${room.id}/objectives`)).statusCode, 401);
    assert.equal((await app.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/objectives`, payload: { requestKey: randomUUID(), title: 'Anon' } })).statusCode, 401);

    // Missing workspace/agency binding denied.
    assert.equal((await app.app.inject({ url: `/api/rooms/${room.id}/search?q=test`, headers: { authorization: `Bearer ${token}` } })).statusCode, 409);

    // Authorized requests succeed and log redacted command audit events.
    const objRes = await app.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/objectives`,
      headers,
      payload: { requestKey: randomUUID(), title: 'Authenticated A2 objective' },
    });
    assert.equal(objRes.statusCode, 201);
    const obj = objRes.json<Objective>();

    const patchRes = await app.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/objectives/${obj.id}`,
      headers,
      payload: { expectedVersion: 1, status: 'in_progress' },
    });
    assert.equal(patchRes.statusCode, 200);

    const searchRes = await app.app.inject({
      url: `/api/rooms/${room.id}/search?q=Authenticated`,
      headers,
    });
    assert.equal(searchRes.statusCode, 200);
    assert.equal(searchRes.json<SearchPage>().hits.length, 1);

    const audits = app.store.db.prepare("SELECT data FROM events WHERE type='security.command_result'").all();
    assert(audits.length >= 3);
    assert(!JSON.stringify(audits).includes(token));
  } finally {
    await app.app.close();
    idp.closeAllConnections();
    await new Promise<void>(r => idp.close(() => r()));
    temp.clean();
  }
});
