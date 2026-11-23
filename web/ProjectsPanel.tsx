import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  ProjectBinding,
  ProjectBindingKind,
  ProjectEvidence,
  ProjectFileInspection,
  ProjectSyncResult,
} from '../shared/types.js';
import { Icon, StatusBadge } from './Icons.js';

interface Props {
  roomId: string;
  bindings: ProjectBinding[];
  evidence: ProjectEvidence[];
  busy: boolean;
  createBinding: (input: Record<string, unknown>) => Promise<boolean>;
  updateBinding: (
    bindingId: string,
    expectedVersion: number,
    patch: Record<string, unknown>,
  ) => Promise<boolean>;
  syncBinding: (bindingId: string, input: Record<string, unknown>) => Promise<ProjectSyncResult>;
  readFile: (bindingId: string, input: Record<string, unknown>) => Promise<ProjectFileInspection>;
}

export function ProjectsPanel({
  roomId,
  bindings,
  evidence,
  busy,
  createBinding,
  updateBinding,
  syncBinding,
  readFile,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [kind, setKind] = useState<ProjectBindingKind>('local_git');
  const [target, setTarget] = useState('');
  const [label, setLabel] = useState('');
  const [allowedRefsText, setAllowedRefsText] = useState('');
  const [apiOrigin, setApiOrigin] = useState('');
  const [credentialEnv, setCredentialEnv] = useState('');
  const [syncingId, setSyncingId] = useState('');
  const [syncNotice, setSyncNotice] = useState('');
  const [panelError, setPanelError] = useState('');
  const [inspectBindingId, setInspectBindingId] = useState('');
  const [filePath, setFilePath] = useState('');
  const [saveFileEvidence, setSaveFileEvidence] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [inspection, setInspection] = useState<ProjectFileInspection>();
  const [evidenceFilter, setEvidenceFilter] = useState('');
  const requestKey = useRef(crypto.randomUUID());
  const filePathInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSyncingId('');
    setSyncNotice('');
    setPanelError('');
    setInspectBindingId('');
    setFilePath('');
    setSaveFileEvidence(false);
    setInspection(undefined);
    setEvidenceFilter('');
    requestKey.current = crypto.randomUUID();
  }, [roomId]);

  const touchDraft = () => {
    requestKey.current = crypto.randomUUID();
  };

  const resetForm = () => {
    setTarget('');
    setLabel('');
    setAllowedRefsText('');
    setApiOrigin('');
    setCredentialEnv('');
    requestKey.current = crypto.randomUUID();
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedTarget = target.trim();
    if (!trimmedTarget) return;
    setPanelError('');
    setSyncNotice('');
    const refs = allowedRefsText
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const payload: Record<string, unknown> = {
      requestKey: requestKey.current,
      kind,
      target: trimmedTarget,
      ...(label.trim() ? { label: label.trim() } : {}),
      ...(refs.length ? { allowedRefs: refs } : {}),
      ...(kind === 'github' && apiOrigin.trim() ? { apiOrigin: apiOrigin.trim() } : {}),
      ...(kind === 'github' && credentialEnv.trim() ? { credentialEnv: credentialEnv.trim() } : {}),
    };
    if (await createBinding(payload)) {
      resetForm();
    }
  };

  const runSync = async (binding: ProjectBinding) => {
    setSyncingId(binding.id);
    setPanelError('');
    setSyncNotice('');
    try {
      const result = await syncBinding(binding.id, {});
      setSyncNotice(
        `Synced ${binding.label}: ${result.created} created, ${result.updated} updated, ${result.unchanged} unchanged @ ${result.revision.slice(0, 8)}`,
      );
    } catch (cause) {
      setPanelError(cause instanceof Error ? cause.message : 'Unable to sync project binding.');
    } finally {
      setSyncingId('');
    }
  };

  const toggleState = async (binding: ProjectBinding) => {
    setPanelError('');
    setSyncNotice('');
    await updateBinding(binding.id, binding.version, {
      state: binding.state === 'active' ? 'disabled' : 'active',
    });
  };

  const submitInspect = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = filePath.trim();
    if (!inspectBindingId || !trimmed) return;
    setReadingFile(true);
    setPanelError('');
    try {
      const result = await readFile(inspectBindingId, {
        path: trimmed,
        saveEvidence: saveFileEvidence,
      });
      setInspection(result);
    } catch (cause) {
      setPanelError(cause instanceof Error ? cause.message : 'Unable to read project file.');
    } finally {
      setReadingFile(false);
    }
  };

  const visibleEvidence = evidenceFilter
    ? evidence.filter(item => item.bindingId === evidenceFilter)
    : evidence;
  const activeInspectBinding = bindings.find(b => b.id === inspectBindingId);

  return (
    <details
      className="panel projects-panel"
      id="room-projects"
      open={opened}
      onToggle={event => setOpened(event.currentTarget.open)}
    >
      <summary>
        Project bindings <span className="count-label">{bindings.length}</span>
      </summary>
      <p className="agent-permissions">
        <Icon name="shield" size={16} />
        Read-only bindings to approved local repositories or GitHub projects. Repository files, commits, and issues are untrusted data and never run models or grant tool permission.
      </p>

      {panelError && (
        <p role="alert" className="error">
          {panelError}
        </p>
      )}
      {syncNotice && (
        <p role="status" className="notice">
          {syncNotice}
        </p>
      )}

      {!bindings.length && (
        <p className="muted">No read-only project bindings configured in this room yet.</p>
      )}

      {!!bindings.length && (
        <ul className="project-list" aria-label="Room project bindings">
          {bindings.map(binding => (
            <li key={binding.id} className="project-card">
              <div className="project-card-heading">
                <strong>{binding.label}</strong>
                <span className="count-label">read_only</span>
                <span className="count-label">{binding.kind}</span>
                <StatusBadge state={binding.state} />
              </div>
              <p className="metadata">
                Target: <code>{binding.canonicalTarget}</code> · Version {binding.version}
                {binding.lastRevision ? ` · Revision ${binding.lastRevision.slice(0, 8)}` : ''}
                {binding.lastRef ? ` (${binding.lastRef})` : ''}
              </p>
              {binding.credentialEnv && (
                <p className="metadata">
                  Credential env: <code>{binding.credentialEnv}</code> (
                  {binding.credentialConfigured ? 'configured in runtime env' : 'unset'})
                </p>
              )}
              {binding.lastSyncedAt && (
                <p className="metadata">
                  Last synced: {new Date(binding.lastSyncedAt).toLocaleString()}
                </p>
              )}
              <div className="button-row">
                <button
                  type="button"
                  disabled={busy || syncingId === binding.id || binding.state !== 'active'}
                  onClick={() => {
                    void runSync(binding);
                  }}
                >
                  {syncingId === binding.id ? 'Syncing…' : `Sync ${binding.label}`}
                </button>
                <button
                  type="button"
                  disabled={busy || binding.state !== 'active'}
                  onClick={() => {
                    setInspectBindingId(binding.id);
                    setPanelError('');
                    requestAnimationFrame(() => filePathInput.current?.focus());
                  }}
                >
                  Inspect file · {binding.label}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void toggleState(binding);
                  }}
                >
                  {binding.state === 'active'
                    ? `Disable ${binding.label}`
                    : `Enable ${binding.label}`}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {inspectBindingId && activeInspectBinding && (
        <form
          onSubmit={event => {
            void submitInspect(event);
          }}
          className="project-form"
          aria-label="Inspect bounded repository file"
        >
          <fieldset disabled={readingFile}>
            <legend>Inspect file in {activeInspectBinding.label}</legend>
            <label htmlFor="project-inspect-path">
              Relative file path
              <input
                ref={filePathInput}
                id="project-inspect-path"
                value={filePath}
                maxLength={240}
                placeholder="README.md"
                onChange={event => setFilePath(event.target.value)}
                required
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={saveFileEvidence}
                onChange={event => setSaveFileEvidence(event.target.checked)}
              />
              Save excerpt as evidence
            </label>
            <div className="button-row">
              <button type="submit" className="primary-button" disabled={!filePath.trim()}>
                {readingFile ? 'Reading file…' : 'Read file excerpt'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setInspectBindingId('');
                  setInspection(undefined);
                }}
              >
                Close file inspector
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {inspection && (
        <section className="file-excerpt-panel" aria-label="Inspected project file">
          <p className="untrusted-badge" role="note">
            Untrusted repository data — read-only · {inspection.path} @ {inspection.revision.slice(0, 8)}
            {inspection.truncated ? ' · truncated to 16 KiB' : ''}
          </p>
          <pre className="file-excerpt">
            <code>{inspection.content}</code>
          </pre>
        </section>
      )}

      <form
        onSubmit={event => {
          void submitCreate(event);
        }}
        className="project-form"
      >
        <fieldset disabled={busy}>
          <legend>Add read-only project binding</legend>
          <label htmlFor="project-binding-kind">
            Binding source
            <select
              id="project-binding-kind"
              value={kind}
              onChange={event => {
                touchDraft();
                setKind(event.target.value as ProjectBindingKind);
              }}
            >
              <option value="local_git">Local git repository</option>
              <option value="github">GitHub repository</option>
            </select>
          </label>
          <label htmlFor="project-binding-target">
            Repository target
            <input
              id="project-binding-target"
              value={target}
              maxLength={500}
              placeholder={kind === 'local_git' ? 'Approved local repo path' : 'owner/repo'}
              onChange={event => {
                touchDraft();
                setTarget(event.target.value);
              }}
              required
            />
          </label>
          <div className="field-grid">
            <label htmlFor="project-binding-label">
              Binding label (optional)
              <input
                id="project-binding-label"
                value={label}
                maxLength={120}
                placeholder="Readable name"
                onChange={event => {
                  touchDraft();
                  setLabel(event.target.value);
                }}
              />
            </label>
            <label htmlFor="project-binding-refs">
              Allowed refs (optional)
              <input
                id="project-binding-refs"
                value={allowedRefsText}
                maxLength={240}
                placeholder="main, release"
                onChange={event => {
                  touchDraft();
                  setAllowedRefsText(event.target.value);
                }}
              />
            </label>
          </div>
          {kind === 'github' && (
            <div className="field-grid">
              <label htmlFor="project-binding-origin">
                GitHub API origin (optional)
                <input
                  id="project-binding-origin"
                  value={apiOrigin}
                  maxLength={300}
                  placeholder="https://api.github.com"
                  onChange={event => {
                    touchDraft();
                    setApiOrigin(event.target.value);
                  }}
                />
              </label>
              <label htmlFor="project-binding-env">
                Token environment variable (optional)
                <input
                  id="project-binding-env"
                  value={credentialEnv}
                  maxLength={80}
                  placeholder="GITHUB_TOKEN"
                  onChange={event => {
                    touchDraft();
                    setCredentialEnv(event.target.value);
                  }}
                />
              </label>
            </div>
          )}
          <div className="button-row">
            <button type="submit" className="primary-button" disabled={!target.trim()}>
              {busy ? 'Binding project…' : 'Bind read-only project'}
            </button>
          </div>
        </fieldset>
      </form>

      <section className="objective-evidence" aria-label="Imported project evidence">
        <div className="section-heading">
          <h3>Imported project evidence ({visibleEvidence.length})</h3>
          {bindings.length > 1 && (
            <label htmlFor="project-evidence-filter">
              Filter by binding
              <select
                id="project-evidence-filter"
                value={evidenceFilter}
                onChange={event => setEvidenceFilter(event.target.value)}
              >
                <option value="">All bindings</option>
                {bindings.map(binding => (
                  <option key={binding.id} value={binding.id}>
                    {binding.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {!visibleEvidence.length && (
          <p className="muted">Sync an active binding to import revision, issue, check, or file evidence.</p>
        )}
        {!!visibleEvidence.length && (
          <ul className="evidence-list">
            {visibleEvidence.map(item => (
              <li key={item.id} className="evidence-item">
                <div className="search-hit-header">
                  <span className="count-label">{item.kind}</span>
                  <span className="untrusted-badge">untrusted</span>
                  <strong>{item.title}</strong>
                  {item.state && <StatusBadge state={item.state} />}
                </div>
                <p>{item.summary}</p>
                <p className="metadata">
                  {item.revision ? `Revision ${item.revision.slice(0, 8)} · ` : ''}
                  {item.path ? `${item.path} · ` : ''}
                  {item.id}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </details>
  );
}
