import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Run } from '../shared/types.js';

interface Props { runs: Run[]; busy: boolean; request: (runId: string, tool: string, args: Record<string, unknown>) => Promise<boolean> }
export function ToolsPanel({ runs, busy, request }: Props) {
  const [runId, setRunId] = useState('');
  const [tool, setTool] = useState('artifact.create');
  const [name, setName] = useState('result.txt');
  const [content, setContent] = useState('');
  const eligibleRuns = runs.filter(run => ['queued', 'running', 'paused', 'waiting_approval'].includes(run.state));
  const currentRunId = eligibleRuns.some(run => run.id === runId) ? runId : eligibleRuns.at(-1)?.id ?? '';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const args = tool === 'artifact.create' ? { name, content } : tool === 'workspace.read_file' ? { path: name } : { path: name, content };
    if (await request(currentRunId, tool, args)) setContent('');
  };
  return <details className="panel"><summary>Request a scoped tool action</summary><form onSubmit={event => { void submit(event); }}><p>Every action requires a separate exact-action approval. Files are confined to the selected room’s tool directory. Use a paused run when more time is needed to review an action.</p><fieldset disabled={busy || !eligibleRuns.length}><legend>Tool action</legend>
    <label htmlFor="tool-run">Related active run</label><select id="tool-run" value={currentRunId} onChange={event => setRunId(event.target.value)}>{eligibleRuns.map(run => <option key={run.id} value={run.id}>{run.mode} · {run.state} · {run.id}</option>)}</select>
    <label htmlFor="tool-kind">Tool</label><select id="tool-kind" value={tool} onChange={event => setTool(event.target.value)}><option value="artifact.create">Create artifact</option><option value="workspace.read_file">Read room file</option><option value="workspace.write_file">Write room file</option></select>
    <label htmlFor="tool-name">{tool === 'artifact.create' ? 'Artifact name' : 'Relative file path'}</label><input id="tool-name" value={name} maxLength={240} onChange={event => setName(event.target.value)} required />
    {tool !== 'workspace.read_file' && <><label htmlFor="tool-content">Content</label><textarea id="tool-content" value={content} rows={4} maxLength={100_000} onChange={event => setContent(event.target.value)} required /></>}
    <button disabled={!currentRunId || !name.trim()}>Request approval</button>
  </fieldset>{!eligibleRuns.length && <p>An active or paused run is required. Completed and cancelled runs cannot receive new tool actions.</p>}</form></details>;
}
