import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Agent,
  MonitorCheckResult,
  MonitorProposal,
  MonitorState,
  ProjectBinding,
  ProjectMonitor,
} from '../shared/types.js';
import { Icon, StatusBadge } from './Icons.js';

interface Props {
  roomId: string;
  threadId: string;
  bindings: ProjectBinding[];
  agents: Agent[];
  monitors: ProjectMonitor[];
  proposals: MonitorProposal[];
  busy: boolean;
  createMonitor: (input: Record<string, unknown>) => Promise<boolean>;
  updateMonitor: (
    monitorId: string,
    expectedVersion: number,
    patch: Record<string, unknown>,
  ) => Promise<boolean>;
  checkMonitor: (monitorId: string) => Promise<MonitorCheckResult>;
  decideProposal: (
    proposalId: string,
    expectedVersion: number,
    decision: 'dismiss' | 'deliver',
  ) => Promise<boolean>;
}

export function MonitorsPanel({
  roomId,
  threadId,
  bindings,
  agents,
  monitors,
  proposals,
  busy,
  createMonitor,
  updateMonitor,
  checkMonitor,
  decideProposal,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [bindingId, setBindingId] = useState('');
  const [targetAgentId, setTargetAgentId] = useState('');
  const [label, setLabel] = useState('');
  const [intervalSeconds, setIntervalSeconds] = useState('300');
  const [cooldownSeconds, setCooldownSeconds] = useState('300');
  const [timezone, setTimezone] = useState('UTC');
  const [maxProposalsPerDay, setMaxProposalsPerDay] = useState('5');
  const [maxBudgetUsdPerDay, setMaxBudgetUsdPerDay] = useState('0.5');
  const [checkingId, setCheckingId] = useState('');
  const [checkNotice, setCheckNotice] = useState('');
  const [panelError, setPanelError] = useState('');
  const requestKey = useRef(crypto.randomUUID());

  useEffect(() => {
    setBindingId('');
    setTargetAgentId('');
    setLabel('');
    setCheckingId('');
    setCheckNotice('');
    setPanelError('');
    requestKey.current = crypto.randomUUID();
  }, [roomId]);

  useEffect(() => {
    if (!bindingId && bindings[0]) setBindingId(bindings[0].id);
  }, [bindingId, bindings]);

  useEffect(() => {
    if (!targetAgentId && agents[0]) setTargetAgentId(agents[0].id);
  }, [targetAgentId, agents]);

  const touchDraft = () => {
    requestKey.current = crypto.randomUUID();
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!bindingId || !targetAgentId || !threadId || !label.trim()) return;
    setPanelError('');
    setCheckNotice('');
    const ok = await createMonitor({
      requestKey: requestKey.current,
      bindingId,
      threadId,
      targetAgentId,
      label: label.trim(),
      intervalSeconds: Number(intervalSeconds) || 300,
      cooldownSeconds: Number(cooldownSeconds) || 300,
      timezone: timezone.trim() || 'UTC',
      maxProposalsPerDay: Number(maxProposalsPerDay) || 5,
      maxBudgetUsdPerDay: Number(maxBudgetUsdPerDay),
    });
    if (ok) {
      setLabel('');
      requestKey.current = crypto.randomUUID();
    }
  };

  const runCheck = async (monitor: ProjectMonitor) => {
    setCheckingId(monitor.id);
    setPanelError('');
    setCheckNotice('');
    try {
      const result = await checkMonitor(monitor.id);
      const rev = result.monitor.lastRevision?.slice(0, 8) ?? 'n/a';
      setCheckNotice(
        `Monitor ${monitor.label}: ${result.outcome} @ ${rev}${result.proposal ? ` · ${result.proposal.reason}` : ''}`,
      );
    } catch (cause) {
      setPanelError(cause instanceof Error ? cause.message : 'Unable to check monitor.');
    } finally {
      setCheckingId('');
    }
  };

  const setState = async (monitor: ProjectMonitor, nextState: MonitorState) => {
    setPanelError('');
    setCheckNotice('');
    await updateMonitor(monitor.id, monitor.version, { state: nextState });
  };

  const bindingLabel = (id: string) => bindings.find(b => b.id === id)?.label ?? id.slice(0, 8);
  const agentLabel = (id: string) => agents.find(a => a.id === id)?.label ?? id.slice(0, 8);

  return (
    <details
      className="panel monitors-panel"
      id="room-monitors"
      open={opened}
      onToggle={event => setOpened(event.currentTarget.open)}
    >
      <summary>
        Proactive monitors <span className="count-label">{monitors.length}</span>
      </summary>
      <p className="agent-permissions">
        <Icon name="shield" size={16} />
        Read-only scheduled checks produce passive evidence-backed proposals under cooldown, daily rate, and budget caps. Unchanged state remains quiet; delivery to Agent Inbox requires explicit operator approval.
      </p>

      {panelError && (
        <p role="alert" className="error">
          {panelError}
        </p>
      )}
      {checkNotice && (
        <p role="status" className="notice">
          {checkNotice}
        </p>
      )}

      {!monitors.length && (
        <p className="muted">No proactive monitors configured in this room yet.</p>
      )}

      {!!monitors.length && (
        <ul className="monitor-list" aria-label="Room proactive monitors">
          {monitors.map(monitor => (
            <li key={monitor.id} className="monitor-card">
              <div className="monitor-card-heading">
                <strong>{monitor.label}</strong>
                <span className="count-label">{monitor.approvalPolicy}</span>
                <StatusBadge state={monitor.state} />
              </div>
              <p className="metadata">
                Project: {bindingLabel(monitor.bindingId)} · Agent: {agentLabel(monitor.targetAgentId)} · Version {monitor.version}
              </p>
              <p className="metadata">
                Every {monitor.intervalSeconds}s · Cooldown {monitor.cooldownSeconds}s · TZ {monitor.timezone} · Caps {monitor.maxProposalsPerDay}/day · USD {monitor.maxBudgetUsdPerDay}/day
              </p>
              <p className="metadata">
                Outcome: {monitor.lastOutcome ?? 'pending'} · Quiet checks: {monitor.consecutiveQuietChecks}
                {monitor.lastRevision ? ` · Revision ${monitor.lastRevision.slice(0, 8)}` : ''}
              </p>
              <div className="button-row">
                <button
                  type="button"
                  disabled={busy || checkingId === monitor.id || monitor.state !== 'active'}
                  onClick={() => {
                    void runCheck(monitor);
                  }}
                >
                  {checkingId === monitor.id ? 'Checking…' : `Check ${monitor.label}`}
                </button>
                {monitor.state === 'active' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void setState(monitor, 'paused');
                    }}
                  >
                    Pause {monitor.label}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void setState(monitor, 'active');
                    }}
                  >
                    Resume {monitor.label}
                  </button>
                )}
                {monitor.state !== 'disabled' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void setState(monitor, 'disabled');
                    }}
                  >
                    Disable {monitor.label}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <form
        onSubmit={event => {
          void submitCreate(event);
        }}
        className="monitor-form"
      >
        <fieldset disabled={busy || !bindings.length || !agents.length || !threadId}>
          <legend>Add proactive monitor</legend>
          <div className="field-grid">
            <label htmlFor="monitor-binding">
              Project binding
              <select
                id="monitor-binding"
                value={bindingId}
                onChange={event => {
                  touchDraft();
                  setBindingId(event.target.value);
                }}
              >
                {bindings.map(binding => (
                  <option key={binding.id} value={binding.id}>
                    {binding.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="monitor-agent">
              Target agent
              <select
                id="monitor-agent"
                value={targetAgentId}
                onChange={event => {
                  touchDraft();
                  setTargetAgentId(event.target.value);
                }}
              >
                {agents.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agent.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label htmlFor="monitor-label">
            Monitor label
            <input
              id="monitor-label"
              value={label}
              maxLength={120}
              placeholder="Watch detector repo"
              onChange={event => {
                touchDraft();
                setLabel(event.target.value);
              }}
              required
            />
          </label>
          <div className="field-grid">
            <label htmlFor="monitor-interval">
              Check interval (seconds)
              <input
                id="monitor-interval"
                type="number"
                min={15}
                max={86400}
                value={intervalSeconds}
                onChange={event => {
                  touchDraft();
                  setIntervalSeconds(event.target.value);
                }}
              />
            </label>
            <label htmlFor="monitor-cooldown">
              Cooldown (seconds)
              <input
                id="monitor-cooldown"
                type="number"
                min={0}
                max={86400}
                value={cooldownSeconds}
                onChange={event => {
                  touchDraft();
                  setCooldownSeconds(event.target.value);
                }}
              />
            </label>
          </div>
          <div className="field-grid">
            <label htmlFor="monitor-timezone">
              Timezone (IANA)
              <input
                id="monitor-timezone"
                value={timezone}
                maxLength={80}
                onChange={event => {
                  touchDraft();
                  setTimezone(event.target.value);
                }}
              />
            </label>
            <label htmlFor="monitor-rate-cap">
              Max proposals / 24h
              <input
                id="monitor-rate-cap"
                type="number"
                min={1}
                max={50}
                value={maxProposalsPerDay}
                onChange={event => {
                  touchDraft();
                  setMaxProposalsPerDay(event.target.value);
                }}
              />
            </label>
          </div>
          <label htmlFor="monitor-budget-cap">
            Max room budget USD / 24h
            <input
              id="monitor-budget-cap"
              type="number"
              min={0}
              max={100}
              step="any"
              value={maxBudgetUsdPerDay}
              onChange={event => {
                touchDraft();
                setMaxBudgetUsdPerDay(event.target.value);
              }}
            />
          </label>
          <div className="button-row">
            <button type="submit" className="primary-button" disabled={!label.trim()}>
              {busy ? 'Creating monitor…' : 'Create proactive monitor'}
            </button>
          </div>
        </fieldset>
      </form>

      <section className="objective-evidence" aria-label="Monitor proposals">
        <div className="section-heading">
          <h3>Proposals ({proposals.length})</h3>
        </div>
        {!proposals.length && (
          <p className="muted">New repository revisions or evidence updates create proposals here for explicit review.</p>
        )}
        {!!proposals.length && (
          <ul className="evidence-list">
            {proposals.map(proposal => (
              <li key={proposal.id} className="evidence-item">
                <div className="search-hit-header">
                  <span className="count-label">{proposal.reason}</span>
                  <span className="untrusted-badge">untrusted</span>
                  <strong>{proposal.title}</strong>
                  <StatusBadge state={proposal.state} />
                </div>
                <p>{proposal.summary}</p>
                <p className="metadata">
                  Revision {proposal.revision.slice(0, 8)} · Version {proposal.version} · {proposal.id}
                </p>
                {proposal.state === 'proposed' && (
                  <div className="button-row">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void decideProposal(proposal.id, proposal.version, 'deliver');
                      }}
                    >
                      Send proposal to Inbox
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void decideProposal(proposal.id, proposal.version, 'dismiss');
                      }}
                    >
                      Dismiss proposal
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </details>
  );
}
