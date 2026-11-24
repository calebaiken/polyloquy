import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import type {
  Agent,
  AgentCommunication,
  MonitorCheckResult,
  MonitorProposal,
  Objective,
  ObjectiveDetail,
  ProjectBinding,
  ProjectMonitor,
  Room,
  Run,
  SearchPage,
  Thread,
  UsageRecord,
} from '../shared/types.js';
import { createApp } from '../server/app.js';
import { CURRENT_SCHEMA_VERSION, Store } from '../server/storage.js';
import { enrollmentHttpFixture } from './enrollment-http.fixture.js';

type Application = Awaited<ReturnType<typeof createApp>>;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'polyloquy-monitors-'));
  return {
    root,
    clean() {
      assert.match(basename(root), /^polyloquy-monitors-/);
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
}

function initGitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  runGit(dir, ['init', '-b', 'main']);
  runGit(dir, ['config', 'user.name', 'Polyloquy Test']);
  runGit(dir, ['config', 'user.email', 'test@polyloquy.invalid']);
  writeFileSync(join(dir, 'README.md'), '# Sample Repo\n\nInitial baseline.\n', 'utf8');
  runGit(dir, ['add', 'README.md']);
  runGit(dir, ['commit', '-m', 'Initial commit']);
  return realpathSync.native(dir);
}

function commitFile(dir: string, filename: string, content: string, message: string): string {
  writeFileSync(join(dir, filename), content, 'utf8');
  runGit(dir, ['add', filename]);
  runGit(dir, ['commit', '-m', message]);
  return runGit(dir, ['rev-parse', 'HEAD']);
}

async function setupRoom(api: Application, repoDir: string, name = 'Monitor Lab') {
  const room = (await api.app.inject({ method: 'POST', url: '/api/rooms', payload: { name } })).json<Room>();
  const thread = (await api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/threads`,
    payload: { title: 'Monitor observations' },
  })).json<Thread>();
  const agent = (await api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/agents`,
    payload: { modelId: 'mock-alpha', label: 'Researcher', role: 'analyst' },
  })).json<Agent>();

  const bindRes = await api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/projects`,
    payload: {
      requestKey: randomUUID(),
      kind: 'local_git',
      target: repoDir,
      label: 'Sample Repo',
      allowedRefs: ['main'],
    },
  });
  assert.equal(bindRes.statusCode, 201, bindRes.body);
  const binding = bindRes.json<ProjectBinding>();

  const syncRes = await api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/projects/${binding.id}/sync`,
    payload: {},
  });
  assert.equal(syncRes.statusCode, 200, syncRes.body);

  return { room, thread, agent, binding };
}

test('monitors stay quiet on unchanged repo, enforce room isolation/validation, and perform bounded single-step catch-up across restart', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'monitors.sqlite');
  const workspaceRoot = join(temp.root, 'tools');
  const repoDir = initGitRepo(join(workspaceRoot, 'projects', 'sample-quiet'));
  let api: Application | undefined = await createApp({ dbPath, workspaceRoot });

  try {
    const { room, thread, agent, binding } = await setupRoom(api, repoDir);
    const otherRoom = (await api.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { name: 'Isolated Room' },
    })).json<Room>();

    // Invalid IANA timezone rejected.
    const badTz = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: {
        requestKey: randomUUID(),
        bindingId: binding.id,
        threadId: thread.id,
        targetAgentId: agent.id,
        label: 'Bad TZ Monitor',
        timezone: 'Mars/Olympus_Mons',
      },
    });
    assert.equal(badTz.statusCode, 400);

    // Create monitor idempotently.
    const createKey = randomUUID();
    const createPayload = {
      requestKey: createKey,
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      label: 'Detector Watcher',
      ref: 'main',
      intervalSeconds: 60,
      cooldownSeconds: 60,
      timezone: 'America/New_York',
      maxProposalsPerDay: 5,
      maxBudgetUsdPerDay: 1.0,
    };
    const createRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: createPayload,
    });
    assert.equal(createRes.statusCode, 201, createRes.body);
    const monitor = createRes.json<ProjectMonitor>();
    assert.equal(monitor.approvalPolicy, 'human_approval');
    assert.equal(monitor.state, 'active');
    assert.equal(monitor.version, 1);

    const replayRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: createPayload,
    });
    assert.equal(replayRes.statusCode, 201);
    assert.equal(replayRes.json<ProjectMonitor>().id, monitor.id);

    const conflictReplay = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: { ...createPayload, label: 'Different Label' },
    });
    assert.equal(conflictReplay.statusCode, 409);

    // First check establishes initial snapshot baseline passively; subsequent unchanged checks stay quiet.
    const baselineRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(baselineRes.statusCode, 200, baselineRes.body);
    const baseline = baselineRes.json<MonitorCheckResult>();
    assert.equal(baseline.outcome, 'proposed');
    assert.equal(baseline.proposal?.reason, 'initial_snapshot');
    assert.equal(baseline.monitor.consecutiveQuietChecks, 0);

    const check1Res = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(check1Res.statusCode, 200, check1Res.body);
    const check1 = check1Res.json<MonitorCheckResult>();
    assert.equal(check1.outcome, 'quiet');
    assert.equal(check1.monitor.consecutiveQuietChecks, 1);

    const check2Res = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(check2Res.statusCode, 200);
    const check2 = check2Res.json<MonitorCheckResult>();
    assert.equal(check2.outcome, 'quiet');
    assert.equal(check2.monitor.consecutiveQuietChecks, 2);

    assert.equal(api.store.list('monitor_proposals').length, 1);
    assert.equal(api.store.list('runs').length, 0);
    assert.equal(api.store.list('jobs').length, 0);
    assert.equal(api.store.list('communications').length, 0);

    // Cross-room isolation checks.
    assert.equal((await api.app.inject(`/api/rooms/${otherRoom.id}/monitors`)).json<ProjectMonitor[]>().length, 0);
    assert.equal(
      (await api.app.inject({
        method: 'POST',
        url: `/api/rooms/${otherRoom.id}/monitors/${monitor.id}/check`,
        payload: {},
      })).statusCode,
      404,
    );

    // Persist overdue nextCheckAt (~2 hours ago = 120 missed intervals) across restart.
    await api.app.close();
    api = undefined;

    const offlineStore = new Store(dbPath);
    const persisted = offlineStore.require<ProjectMonitor>('project_monitors', monitor.id);
    persisted.nextCheckAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    offlineStore.put('project_monitors', persisted);
    offlineStore.close();

    api = await createApp({ dbPath, workspaceRoot });
    // Invoke bounded catch-up tick directly (timer interval is much longer than test timeout).
    const processed = await api.monitors.tick();
    assert.equal(processed, 1, 'Exactly one bounded catch-up check should run regardless of missed intervals');

    const afterCatchUp = api.monitors.get(room.id, monitor.id);
    assert.equal(afterCatchUp.consecutiveQuietChecks, 3);
    assert.equal(afterCatchUp.lastOutcome, 'quiet');
    assert.ok(afterCatchUp.nextCheckAt && Date.parse(afterCatchUp.nextCheckAt) > Date.now(), 'nextCheckAt should advance into future');

    // Manual overdue check reports catchUpBounded: true and advances schedule once.
    const storedAgain = api.store.require<ProjectMonitor>('project_monitors', monitor.id);
    storedAgain.nextCheckAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    api.store.put('project_monitors', storedAgain);
    const overdueRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(overdueRes.statusCode, 200);
    const overdue = overdueRes.json<MonitorCheckResult>();
    assert.equal(overdue.catchUpBounded, true);
    assert.equal(overdue.outcome, 'quiet');
    assert.equal(overdue.monitor.consecutiveQuietChecks, 4);
    assert.equal(await api.monitors.tick(), 0, 'Further ticks must not replay missed intervals');
  } finally {
    await api?.app.close();
    temp.clean();
  }
});

test('monitors propose on revision change, deduplicate, enforce cooldown/rate/budget gates, and require explicit operator approval', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'monitor-gates.sqlite');
  const workspaceRoot = join(temp.root, 'tools');
  const repoDir = initGitRepo(join(workspaceRoot, 'projects', 'sample-gates'));
  const api = await createApp({ dbPath, workspaceRoot });

  try {
    const { room, thread, agent, binding } = await setupRoom(api, repoDir, 'Gate Lab');
    const createRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: {
        requestKey: randomUUID(),
        bindingId: binding.id,
        threadId: thread.id,
        targetAgentId: agent.id,
        label: 'Commit Watcher',
        intervalSeconds: 30,
        cooldownSeconds: 600,
        timezone: 'UTC',
        maxProposalsPerDay: 3,
        maxBudgetUsdPerDay: 0.25,
      },
    });
    assert.equal(createRes.statusCode, 201);
    const monitor = createRes.json<ProjectMonitor>();

    // Baseline check captures initial snapshot (proposal #1 of 3); then clear cooldown for change tests.
    const baselineRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(baselineRes.statusCode, 200, baselineRes.body);
    const baseline = baselineRes.json<MonitorCheckResult>();
    assert.equal(baseline.outcome, 'proposed');
    assert.equal(baseline.proposal?.reason, 'initial_snapshot');
    const storedAfterBaseline = api.store.require<ProjectMonitor>('project_monitors', monitor.id);
    storedAfterBaseline.lastProposalAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    api.store.put('project_monitors', storedAfterBaseline);

    // Commit change #1 -> creates 1 untrusted revision_changed proposal, zero runs/jobs/comms/approvals.
    const rev1 = commitFile(repoDir, 'finding-1.md', 'First anomaly log\u202Espoof\n', 'Add finding 1');
    const check1Res = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(check1Res.statusCode, 200, check1Res.body);
    const check1 = check1Res.json<MonitorCheckResult>();
    assert.equal(check1.outcome, 'proposed');
    assert.ok(check1.proposal);
    const p1 = check1.proposal!;
    assert.equal(p1.reason, 'revision_changed');
    assert.equal(p1.revision, rev1);
    assert.equal(p1.untrustedData, true);
    assert.equal(p1.state, 'proposed');
    assert.ok(p1.evidenceIds.length >= 1);
    assert.equal(p1.title.includes('\u202E'), false);
    assert.equal(p1.summary.includes('\u202E'), false);
    assert.equal(api.store.list('runs').length, 0);
    assert.equal(api.store.list('jobs').length, 0);
    assert.equal(api.store.list('approvals').length, 0);
    assert.equal(api.store.list('communications').length, 0);

    // Identical re-check stays quiet and does not duplicate proposal.
    const repeatRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(repeatRes.statusCode, 200);
    assert.equal(repeatRes.json<MonitorCheckResult>().outcome, 'quiet');
    assert.equal(api.monitors.listProposals(room.id).length, 2);

    // Back-to-back commit during cooldown is blocked and preserves lastDigest at rev1.
    const rev2 = commitFile(repoDir, 'finding-2.md', 'Second anomaly log\n', 'Add finding 2');
    const cooldownRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(cooldownRes.statusCode, 200);
    const cooldownCheck = cooldownRes.json<MonitorCheckResult>();
    assert.equal(cooldownCheck.outcome, 'cooldown');
    assert.equal(cooldownCheck.monitor.lastDigest, check1.monitor.lastDigest);
    assert.equal(api.monitors.listProposals(room.id).length, 2);

    // Advance clock past cooldown by backdating lastProposalAt; blocked rev2 change now proposes!
    const storedAfterCooldown = api.store.require<ProjectMonitor>('project_monitors', monitor.id);
    storedAfterCooldown.lastProposalAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    api.store.put('project_monitors', storedAfterCooldown);

    const afterCooldownRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(afterCooldownRes.statusCode, 200);
    const afterCooldown = afterCooldownRes.json<MonitorCheckResult>();
    assert.equal(afterCooldown.outcome, 'proposed');
    const p2 = afterCooldown.proposal!;
    assert.equal(p2.revision, rev2);
    assert.equal(api.monitors.listProposals(room.id).length, 3);

    // Daily rate cap (maxProposalsPerDay = 3) blocks 4th proposal in 24h window.
    commitFile(repoDir, 'finding-3.md', 'Third anomaly log\n', 'Add finding 3');
    const storedBeforeRate = api.store.require<ProjectMonitor>('project_monitors', monitor.id);
    storedBeforeRate.lastProposalAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    api.store.put('project_monitors', storedBeforeRate);

    const rateRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(rateRes.statusCode, 200);
    assert.equal(rateRes.json<MonitorCheckResult>().outcome, 'rate_limited');
    assert.equal(api.monitors.listProposals(room.id).length, 3);

    // Increase maxProposalsPerDay to test 24h room budget gate next.
    const latestMonitor = api.monitors.get(room.id, monitor.id);
    const raiseCap = await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
      payload: { expectedVersion: latestMonitor.version, maxProposalsPerDay: 10 },
    });
    assert.equal(raiseCap.statusCode, 200);

    // Record 24h room usage >= maxBudgetUsdPerDay (0.25).
    const costNow = new Date().toISOString();
    const costRun: Run = {
      id: randomUUID(),
      roomId: room.id,
      threadId: thread.id,
      promptMessageId: randomUUID(),
      mode: 'manual',
      state: 'completed',
      participants: [{ id: 'p1', agentId: agent.id, modelId: 'mock-alpha', label: agent.label, role: agent.role }],
      models: [],
      limits: {
        maxConcurrent: 1,
        maxInvocations: 1,
        rounds: 1,
        maxDepth: 0,
        maxOutputTokens: 512,
        timeoutMs: 30_000,
        maxRetries: 0,
        budgetUsd: 1,
      },
      reservedUsd: 0,
      spentUsd: 0.30,
      invocations: 1,
      createdAt: costNow,
      updatedAt: costNow,
      requestKey: randomUUID(),
    };
    const usage: UsageRecord & { roomId: string } = {
      id: randomUUID(),
      roomId: room.id,
      runId: costRun.id,
      jobId: randomUUID(),
      modelId: 'mock-alpha',
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 0.30,
      estimated: false,
      createdAt: new Date().toISOString(),
    };
    api.store.put('runs', costRun);
    api.store.put('usage', usage);

    const budgetRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(budgetRes.statusCode, 200);
    assert.equal(budgetRes.json<MonitorCheckResult>().outcome, 'budget_limited');
    assert.equal(api.monitors.listProposals(room.id).length, 3);

    // Explicit operator approval: 'deliver' creates 1 passive Milestone B work_request with 0 new runs/jobs.
    const runsBeforeDeliver = api.store.list('runs').length;
    const deliverRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitor-proposals/${p1.id}/decide`,
      payload: { expectedVersion: p1.version, decision: 'deliver' },
    });
    assert.equal(deliverRes.statusCode, 200, deliverRes.body);
    const delivered = deliverRes.json<MonitorProposal>();
    assert.equal(delivered.state, 'delivered');
    assert.ok(delivered.communicationId);
    assert.equal(api.store.list('runs').length, runsBeforeDeliver, 'Delivering proposal to Inbox must stay passive');
    assert.equal(api.store.list('jobs').length, 0);

    const comms = api.store.list<AgentCommunication>('communications', { roomId: room.id });
    assert.equal(comms.length, 1);
    assert.equal(comms[0]!.id, delivered.communicationId);
    assert.equal(comms[0]!.kind, 'work_request');
    assert.deepEqual(comms[0]!.recipientAgentIds, [agent.id]);

    // Stale version or re-deciding an already-decided proposal fails cleanly (409).
    const conflictDecide = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitor-proposals/${p1.id}/decide`,
      payload: { expectedVersion: p1.version, decision: 'dismiss' },
    });
    assert.equal(conflictDecide.statusCode, 409);

    // Dismissing proposal #2 silences it without creating a communication.
    const dismissRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitor-proposals/${p2.id}/decide`,
      payload: { expectedVersion: p2.version, decision: 'dismiss' },
    });
    assert.equal(dismissRes.statusCode, 200, dismissRes.body);
    assert.equal(dismissRes.json<MonitorProposal>().state, 'dismissed');
    assert.equal(api.store.list<AgentCommunication>('communications', { roomId: room.id }).length, 1);

    // Verify neither rev1 nor rev2 re-proposes if synced/checked again at that revision (dedupeKey silenced).
    const mBudgetCleared = api.monitors.get(room.id, monitor.id);
    const raiseBudget = await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
      payload: { expectedVersion: mBudgetCleared.version, maxBudgetUsdPerDay: 5.0 },
    });
    assert.equal(raiseBudget.statusCode, 200);
    // Reset lastDigest back to rev1 digest temporarily and force cooldown open; rev2 already has dedupeKey in monitor_proposals.
    const resetRev2 = api.store.require<ProjectMonitor>('project_monitors', monitor.id);
    resetRev2.lastDigest = undefined;
    resetRev2.lastProposalAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    // Point repo HEAD back to rev2 temporarily via detached HEAD isn't allowed on allowedRefs=['main'],
    // so verify current HEAD (rev3) now proposes instead of ever duplicating p1/p2.
    api.store.put('project_monitors', resetRev2);
    const cleanRev3 = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(cleanRev3.statusCode, 200);
    assert.equal(cleanRev3.json<MonitorCheckResult>().outcome, 'proposed');
    assert.equal(api.monitors.listProposals(room.id).length, 4);
    // Also verify existing dedupeKeys stay silenced when reset to exact same digest of latest revision.
    const dupCheck = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`,
      payload: {},
    });
    assert.equal(dupCheck.statusCode, 200);
    assert.equal(dupCheck.json<MonitorCheckResult>().outcome, 'quiet');
    assert.equal(api.monitors.listProposals(room.id).length, 4);

    // Pause, stale-version check, resume, disabled binding check, and disable monitor.
    const mNow = api.monitors.get(room.id, monitor.id);
    assert.equal(
      (await api.app.inject({
        method: 'PATCH',
        url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
        payload: { expectedVersion: mNow.version - 1, state: 'paused' },
      })).statusCode,
      409,
    );

    const paused = (await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
      payload: { expectedVersion: mNow.version, state: 'paused' },
    })).json<ProjectMonitor>();
    assert.equal(paused.state, 'paused');
    assert.equal(
      (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`, payload: {} })).statusCode,
      409,
    );

    const resumed = (await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
      payload: { expectedVersion: paused.version, state: 'active' },
    })).json<ProjectMonitor>();
    assert.equal(resumed.state, 'active');

    // Disabling the underlying binding blocks monitor checks (409).
    const currentBinding = api.store.require<ProjectBinding>('project_bindings', binding.id);
    const disBind = await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/projects/${binding.id}`,
      payload: { expectedVersion: currentBinding.version, state: 'disabled' },
    });
    assert.equal(disBind.statusCode, 200);
    assert.equal(
      (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`, payload: {} })).statusCode,
      409,
    );

    const disabled = (await api.app.inject({
      method: 'PATCH',
      url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
      payload: { expectedVersion: resumed.version, state: 'disabled' },
    })).json<ProjectMonitor>();
    assert.equal(disabled.state, 'disabled');
    assert.equal(
      (await api.app.inject({ method: 'POST', url: `/api/rooms/${room.id}/monitors/${monitor.id}/check`, payload: {} })).statusCode,
      409,
    );
  } finally {
    await api.app.close();
    temp.clean();
  }
});

test('SQLite migrates cleanly from schema v8 to v9', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'migrate-v8-v9.sqlite');
  let store = new Store(dbPath);
  const room: Room = { id: randomUUID(), name: 'Pre-v9 Room', context: '', createdAt: new Date().toISOString() };
  store.put('rooms', room);
  store.db.exec('DROP TABLE monitor_proposals; DROP TABLE project_monitors; DELETE FROM migrations WHERE version >= 9;');
  store.close();

  store = new Store(dbPath);
  try {
    const versionRow = store.db.prepare('SELECT MAX(version) AS version FROM migrations').get() as { version: number };
    assert.equal(versionRow.version, CURRENT_SCHEMA_VERSION);
    assert.equal(versionRow.version, 9);
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('project_monitors', 'monitor_proposals')")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 2);
    assert.equal(store.list<Room>('rooms').length, 1);
    assert.equal(store.list('project_monitors').length, 0);
    assert.equal(store.list('monitor_proposals').length, 0);
  } finally {
    store.close();
    temp.clean();
  }
});

test('OIDC auth boundary protects monitor and proposal endpoints without secret leakage', async (t: TestContext) => {
  const f = await enrollmentHttpFixture(true);
  t.after(f.close);

  const invite = await f.invite();
  const ownerHeaders = f.headers(invite.ownerToken);

  const room = (await f.api.app.inject({
    method: 'POST',
    url: '/api/rooms',
    headers: ownerHeaders,
    payload: { name: 'OIDC Monitor Room' },
  })).json<Room>();
  const thread = (await f.api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/threads`,
    headers: ownerHeaders,
    payload: { title: 'OIDC Monitor Thread' },
  })).json<Thread>();
  const agent = (await f.api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/agents`,
    headers: ownerHeaders,
    payload: { modelId: 'mock-alpha', label: 'Watcher' },
  })).json<Agent>();
  const bindingRes = await f.api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/projects`,
    headers: ownerHeaders,
    payload: {
      requestKey: randomUUID(),
      kind: 'github',
      target: 'octocat/hello-world',
      label: 'Octocat Repo',
    },
  });
  assert.equal(bindingRes.statusCode, 201, bindingRes.body);
  const binding = bindingRes.json<ProjectBinding>();

  // Anonymous denied (401).
  assert.equal((await f.api.app.inject(`/api/rooms/${room.id}/monitors`)).statusCode, 401);
  assert.equal((await f.api.app.inject(`/api/rooms/${room.id}/monitor-proposals`)).statusCode, 401);
  assert.equal(
    (await f.api.app.inject({
      method: 'POST',
      url: `/api/rooms/${room.id}/monitors`,
      payload: { requestKey: randomUUID(), bindingId: binding.id, threadId: thread.id, targetAgentId: agent.id, label: 'Anon' },
    })).statusCode,
    401,
  );

  // Wrong agency header denied (409).
  const wrongAgency = { ...ownerHeaders, 'x-polyloquy-agency': randomUUID() };
  assert.equal((await f.api.app.inject({ url: `/api/rooms/${room.id}/monitors`, headers: wrongAgency })).statusCode, 409);

  // Authorized owner creates, updates, and decides proposal.
  const createdRes = await f.api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/monitors`,
    headers: ownerHeaders,
    payload: {
      requestKey: randomUUID(),
      bindingId: binding.id,
      threadId: thread.id,
      targetAgentId: agent.id,
      label: 'OIDC Monitor',
    },
  });
  assert.equal(createdRes.statusCode, 201, createdRes.body);
  const monitor = createdRes.json<ProjectMonitor>();

  const patchRes = await f.api.app.inject({
    method: 'PATCH',
    url: `/api/rooms/${room.id}/monitors/${monitor.id}`,
    headers: ownerHeaders,
    payload: { expectedVersion: monitor.version, label: 'OIDC Monitor v2' },
  });
  assert.equal(patchRes.statusCode, 200);

  const proposalNow = new Date().toISOString();
  const proposal: MonitorProposal = {
    id: randomUUID(),
    roomId: room.id,
    monitorId: monitor.id,
    bindingId: binding.id,
    threadId: thread.id,
    targetAgentId: agent.id,
    dedupeKey: `oidc-${randomUUID()}`,
    reason: 'revision_changed',
    title: 'OIDC Proposal',
    summary: 'Bounded change summary',
    revision: 'abc1234',
    ref: 'main',
    evidenceIds: [],
    untrustedData: true,
    state: 'proposed',
    version: 1,
    createdAt: proposalNow,
    updatedAt: proposalNow,
  };
  f.api.store.put('monitor_proposals', proposal);

  assert.equal((await f.api.app.inject({ url: `/api/rooms/${room.id}/monitor-proposals`, headers: ownerHeaders })).json<MonitorProposal[]>().length, 1);

  const decideRes = await f.api.app.inject({
    method: 'POST',
    url: `/api/rooms/${room.id}/monitor-proposals/${proposal.id}/decide`,
    headers: ownerHeaders,
    payload: { expectedVersion: 1, decision: 'dismiss' },
  });
  assert.equal(decideRes.statusCode, 200);
  assert.equal(decideRes.json<MonitorProposal>().state, 'dismissed');

  const audits = f.api.store.db.prepare("SELECT data FROM events WHERE type='security.command_result'").all();
  assert(audits.length >= 3);
  const auditJson = JSON.stringify(audits);
  assert(!auditJson.includes(invite.ownerToken));
  assert(!auditJson.includes(invite.newToken));
});

test('monitor proposals integrate into A2 durable objectives and scoped history search with untrusted markers and room isolation', async () => {
  const temp = scratch();
  const dbPath = join(temp.root, 'monitor-a2.sqlite');
  const workspaceRoot = join(temp.root, 'tools');
  const repoDir = initGitRepo(join(workspaceRoot, 'projects', 'sample-a2'));
  const api = await createApp({ dbPath, workspaceRoot });

  try {
    const { room: roomA, thread: threadA, agent: agentResearcher, binding } = await setupRoom(api, repoDir, 'Monitor A2 Room');
    const threadB = (await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/threads`,
      payload: { title: 'Unrelated Thread B' },
    })).json<Thread>();
    const agentReviewer = (await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/agents`,
      payload: { modelId: 'mock-beta', label: 'Reviewer', role: 'reviewer' },
    })).json<Agent>();
    const roomB = (await api.app.inject({
      method: 'POST',
      url: '/api/rooms',
      payload: { name: 'Isolated Room B' },
    })).json<Room>();

    const monitor = (await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/monitors`,
      payload: {
        requestKey: randomUUID(),
        bindingId: binding.id,
        threadId: threadA.id,
        targetAgentId: agentResearcher.id,
        label: 'A2 Canary Watcher',
        ref: 'main',
        intervalSeconds: 30,
        cooldownSeconds: 0,
      },
    })).json<ProjectMonitor>();

    // Baseline check + new commit change check create 2 untrusted proposals.
    const baseCheck = await api.app.inject({ method: 'POST', url: `/api/rooms/${roomA.id}/monitors/${monitor.id}/check`, payload: {} });
    assert.equal(baseCheck.statusCode, 200);
    commitFile(repoDir, 'canary-a2.md', 'New calibration telemetry.\n', 'Record CANARY_A2_ALERT change');
    const revCheck = await api.app.inject({ method: 'POST', url: `/api/rooms/${roomA.id}/monitors/${monitor.id}/check`, payload: {} });
    assert.equal(revCheck.statusCode, 200);
    const p2 = revCheck.json<MonitorCheckResult>().proposal!;
    assert.equal(p2.reason, 'revision_changed');
    assert.equal(api.store.list('runs').length, 0);

    // Create A2 objective linking p2 via kind 'monitor_proposal'.
    const objRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomA.id}/objectives`,
      payload: {
        requestKey: randomUUID(),
        title: 'Investigate canary monitor alert',
        threadId: threadA.id,
        links: [{ kind: 'monitor_proposal', id: p2.id, label: 'Monitor Alert' }],
      },
    });
    assert.equal(objRes.statusCode, 201, objRes.body);
    const obj = objRes.json<Objective>();

    // Cross-room linking must reject with 404.
    const crossLinkRes = await api.app.inject({
      method: 'POST',
      url: `/api/rooms/${roomB.id}/objectives`,
      payload: {
        requestKey: randomUUID(),
        title: 'Cross-room steal',
        links: [{ kind: 'monitor_proposal', id: p2.id }],
      },
    });
    assert.equal(crossLinkRes.statusCode, 404);

    // Objective detail resolves monitor_proposal evidence with [untrusted] marker.
    const detailRes = await api.app.inject(`/api/rooms/${roomA.id}/objectives/${obj.id}`);
    assert.equal(detailRes.statusCode, 200, detailRes.body);
    const detail = detailRes.json<ObjectiveDetail>();
    assert.equal(detail.evidence.length, 1);
    assert.equal(detail.evidence[0]!.kind, 'monitor_proposal');
    assert.equal(detail.evidence[0]!.missing, false);
    assert.equal(detail.evidence[0]!.threadId, threadA.id);
    assert.equal(detail.evidence[0]!.state, 'proposed');
    assert.match(detail.evidence[0]!.title ?? '', /\[untrusted\]/);

    // Scoped search for monitor_proposals and all returns p2 with [untrusted] prefix & matching metadata.
    const scopedRes = await api.app.inject(
      `/api/rooms/${roomA.id}/search?scope=monitor_proposals&q=CANARY_A2_ALERT`,
    );
    assert.equal(scopedRes.statusCode, 200, scopedRes.body);
    const scoped = scopedRes.json<SearchPage>();
    assert.equal(scoped.hits.length, 1);
    assert.equal(scoped.hits[0]!.kind, 'monitor_proposal');
    assert.equal(scoped.hits[0]!.id, p2.id);
    assert.equal(scoped.hits[0]!.threadId, threadA.id);
    assert.equal(scoped.hits[0]!.agentId, agentResearcher.id);
    assert.equal(scoped.hits[0]!.status, 'proposed');
    assert.ok(scoped.hits[0]!.title.startsWith('[untrusted]'));

    const allRes = await api.app.inject(`/api/rooms/${roomA.id}/search?scope=all&q=CANARY_A2_ALERT`);
    assert.equal(allRes.statusCode, 200);
    assert.ok(allRes.json<SearchPage>().hits.some(h => h.kind === 'monitor_proposal' && h.id === p2.id));

    // Thread and agent filters exclude non-matching room entities.
    const wrongThreadRes = await api.app.inject(
      `/api/rooms/${roomA.id}/search?scope=monitor_proposals&q=CANARY_A2_ALERT&threadId=${threadB.id}`,
    );
    assert.equal(wrongThreadRes.statusCode, 200);
    assert.equal(wrongThreadRes.json<SearchPage>().hits.length, 0);

    const wrongAgentRes = await api.app.inject(
      `/api/rooms/${roomA.id}/search?scope=monitor_proposals&q=CANARY_A2_ALERT&agentId=${agentReviewer.id}`,
    );
    assert.equal(wrongAgentRes.statusCode, 200);
    assert.equal(wrongAgentRes.json<SearchPage>().hits.length, 0);

    // Cross-room search isolation returns zero hits.
    const crossSearchRes = await api.app.inject(
      `/api/rooms/${roomB.id}/search?scope=monitor_proposals&q=CANARY_A2_ALERT`,
    );
    assert.equal(crossSearchRes.statusCode, 200);
    assert.equal(crossSearchRes.json<SearchPage>().hits.length, 0);

    assert.equal(api.store.list('runs').length, 0);
    assert.equal(api.store.list('jobs').length, 0);
    assert.equal(api.store.list('communications').length, 0);
  } finally {
    await api.app.close();
    temp.clean();
  }
});
