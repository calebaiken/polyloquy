import { useMemo, useState } from 'react';
import type { Approval, Artifact, Job, Run, UsageRecord } from '../shared/types.js';
import { Icon, StatusBadge } from './Icons.js';

interface Props {
  runs: Run[]; jobs: Job[]; usage: UsageRecord[]; approvals: Approval[]; artifacts: Artifact[]; busy: boolean;
  control: (id: string, action: 'pause' | 'resume' | 'cancel') => Promise<void>;
  decide: (id: string, decision: 'approve' | 'deny', digest: string) => Promise<void>;
}
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 6 }).format;
const terminal = new Set(['completed', 'failed', 'cancelled', 'blocked']);

function byRun<T extends { runId: string }>(records: T[]) {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const group = groups.get(record.runId);
    if (group) group.push(record);
    else groups.set(record.runId, [record]);
  }
  return groups;
}

export function RunInspector({ runs, jobs, usage, approvals, artifacts, busy, control, decide }: Props) {
  const [openArtifact, setOpenArtifact] = useState('');
  const [showAllRuns, setShowAllRuns] = useState(false);
  const artifact = artifacts.find(item => item.id === openArtifact);
  const jobsByRun = useMemo(() => byRun(jobs), [jobs]);
  const usageByRun = useMemo(() => byRun(usage), [usage]);
  const { total, tokens, estimated } = useMemo(() => {
    let total = 0, tokens = 0, estimated = false;
    for (const item of usage) {
      total += item.costUsd;
      tokens += item.inputTokens + item.outputTokens;
      estimated ||= item.estimated;
    }
    return { total, tokens, estimated };
  }, [usage]);
  const pending = approvals.filter(item => item.state === 'pending');
  const past = approvals.filter(item => item.state !== 'pending');
  const recentRuns = [...runs].reverse();
  const active = recentRuns.filter(run => !terminal.has(run.state));
  const closed = recentRuns.filter(run => terminal.has(run.state));
  const visibleRuns = [...active, ...(showAllRuns ? closed : closed.slice(0, 3))];
  const approvalCard = (approval: Approval) => <article key={approval.id} className="approval" data-state={approval.state}>
    <h4><Icon name="shield" size={16} />{approval.tool}</h4><StatusBadge state={approval.state} /><p className="metadata">Run {approval.runId}{approval.jobId ? ` · Job ${approval.jobId}` : ''}</p>
    <pre>{JSON.stringify(approval.args, null, 2)}</pre>
    <details><summary>Exact-action digest</summary><code>{approval.digest}</code></details>
    {approval.state === 'pending' && <><p className="approval-guidance">Review the exact arguments. Approval permits this action once.</p><div className="button-row"><button className="primary-button" disabled={busy} onClick={() => { void decide(approval.id, 'approve', approval.digest); }}>Approve this action</button><button disabled={busy} onClick={() => { void decide(approval.id, 'deny', approval.digest); }}>Deny this action</button></div></>}
    {approval.result && <details open><summary>Tool result</summary><pre>{approval.result}</pre></details>}
  </article>;
  return <section className="panel execution-panel" aria-labelledby="execution-heading">
    <div className="section-heading"><div><p className="eyebrow">Thread activity</p><h2 id="execution-heading" tabIndex={-1}>Execution</h2></div><Icon name="activity" size={20} /></div>
    <div className="usage-summary"><p>Room usage recorded</p><strong>{usd(total)}</strong><span>{estimated ? 'Includes estimated accounting' : 'Recorded by the harness'}</span><small>{tokens.toLocaleString()} tokens recorded · all room threads</small></div>
    <div className="approval-section"><h3 id="approval-requests" tabIndex={-1}>Approval requests <span className="count-label">{pending.length}</span></h3>
    {!pending.length && <p className="quiet-state"><Icon name="shield" size={16} />No pending requests</p>}
    {pending.map(approvalCard)}</div>
    <h3 className="run-list-heading">Runs <span className="count-label">{runs.length}</span></h3>
    {!runs.length && <p className="quiet-state">Run details will appear after your first message in this thread.</p>}
    {visibleRuns.map(run => <details key={run.id} className="run-card" data-state={run.state} open={['running', 'queued', 'waiting_approval', 'paused', 'interrupted'].includes(run.state)}>
      <summary><span className="run-mode">{run.mode}</span><StatusBadge state={run.state} /><span className="run-summary-meta">{run.participants.length} instances · {usd(run.spentUsd)} spent</span></summary>
      <p className="metadata">Run {run.id} · {new Date(run.createdAt).toLocaleString()}</p>
      <p>Budget {usd(run.limits.budgetUsd)} · Reserved {usd(run.reservedUsd)} · Invocations {run.invocations}/{run.limits.maxInvocations}</p>
      {run.blocker && <p className="error"><strong>Blocker:</strong> {run.blocker}</p>}
      <div className="button-row">
        {['queued', 'running'].includes(run.state) && <button disabled={busy} onClick={() => { void control(run.id, 'pause'); }}>Pause run</button>}
        {['paused', 'interrupted'].includes(run.state) && <button disabled={busy} onClick={() => { void control(run.id, 'resume'); }}>Resume run</button>}
        {!terminal.has(run.state) && <button className="danger-button" disabled={busy} onClick={() => { void control(run.id, 'cancel'); }}>Cancel run</button>}
        <a href={`#message-${run.promptMessageId}`}>Open prompt</a>
      </div>
      {run.state === 'interrupted' && <p>Interrupted calls may already have incurred remote charges. Resume is an explicit new execution attempt.</p>}
      <div className="table-wrap" role="region" aria-label={`Jobs for run ${run.id}`} tabIndex={0}><table><caption>Jobs for run {run.id}</caption><thead><tr><th scope="col">Participant</th><th scope="col">Phase / round</th><th scope="col">State</th><th scope="col">Attempts</th><th scope="col">Result / issue</th></tr></thead><tbody>{jobsByRun.get(run.id)?.map(job => <tr key={job.id}><td>{run.participants.find(instance => instance.id === job.participantId)?.label ?? job.participantId}</td><td>{job.phase} / {job.round}</td><td>{job.state}</td><td>{job.attempts}</td><td>{job.messageId && <a href={`#message-${job.messageId}`}>Open result</a>}{job.error && <p>{job.error}</p>}<details><summary>Task details</summary><p>{job.instruction}</p><small>Job {job.id} · depth {job.depth} · tools {job.toolRounds}</small></details></td></tr>)}</tbody></table></div>
      <details><summary>Usage records</summary>{usageByRun.get(run.id)?.map(item => <p key={item.id}>{item.modelId}: {item.inputTokens} input + {item.outputTokens} output tokens · {usd(item.costUsd)}{item.estimated ? ' · estimated' : ' · provider reported'}</p>)}</details>
    </details>)}

    {closed.length > 3 && <button className="text-button run-history-toggle" aria-expanded={showAllRuns} onClick={() => setShowAllRuns(!showAllRuns)}>{showAllRuns ? 'Show recent runs' : `Show all ${runs.length} runs`}</button>}
    {!!past.length && <details className="past-approvals"><summary>Past decisions <span className="count-label">{past.length}</span></summary>{past.map(approvalCard)}</details>}
    <details className="artifact-library"><summary>Artifacts <span className="count-label">{artifacts.length}</span></summary>
    {!artifacts.length && <p>No artifacts yet.</p>}
    <ul>{artifacts.map(item => <li key={item.id}><button type="button" aria-expanded={item.id === openArtifact} onClick={() => setOpenArtifact(current => current === item.id ? '' : item.id)}>{item.name}</button> <small>{new Date(item.createdAt).toLocaleString()}</small></li>)}</ul>
    {artifact && <article className="artifact"><h4>{artifact.name}</h4><p className="metadata">Artifact {artifact.id} · Run {artifact.runId}</p><pre>{artifact.content}</pre></article>}
    </details>
  </section>;
}
