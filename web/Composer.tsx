import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Agent, ImageInput, Mode, Participant, RunLimits } from '../shared/types.js';
import type { BrowserModel } from './api.js';
import { Icon } from './Icons.js';

export const defaultLimits: RunLimits = { maxConcurrent: 2, maxInvocations: 16, rounds: 2, maxDepth: 1, maxOutputTokens: 1024, timeoutMs: 30_000, maxRetries: 1, budgetUsd: 0.1 };
export interface RoutingDraft {
  task: 'routine' | 'general' | 'coding' | 'science'; risk: 'low' | 'high';
  needsTools?: boolean; needsImages?: boolean; verification?: boolean;
}
export interface RunDraft {
  prompt: string; mode: Mode; participants: Array<Participant | { id: string; agentId: string }>; limits: RunLimits; requestKey: string;
  selection: 'manual' | 'automatic'; routing?: RoutingDraft; images?: ImageInput[];
}
interface Props { models: BrowserModel[]; agents: Agent[]; busy: boolean; enabled: boolean; send: (draft: RunDraft) => Promise<boolean> }

const descriptions: Record<Mode, string> = {
  panel: 'Every selected instance responds independently to the same prompt.',
  roundtable: 'Selected instances discuss previous contributions through the configured rounds.',
  debate: 'Selected instances examine opposing positions and a final reviewer provides a conclusion.',
  delegation: 'The first instance is the lead. It assigns bounded work or subleads to selected instances within the depth limit, then synthesizes completed child results.',
  manual: 'Send explicitly invokes the selected instances once. Choose one instance for one-at-a-time control. Mentions never schedule work.',
};

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
function readImage(file: File): Promise<ImageInput> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('An image could not be read. Select the files again.'));
    reader.onload = () => {
      const data = typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined;
      if (!data || data.length > 700_000) { reject(new Error('An image exceeds the encoded size limit.')); return; }
      resolve({ mimeType: file.type as ImageInput['mimeType'], data });
    };
    reader.readAsDataURL(file);
  });
}

export function Composer({ models, agents, busy, enabled, send }: Props) {
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<Mode>('panel');
  const [selection, setSelection] = useState<'manual' | 'automatic'>('manual');
  const [routing, setRouting] = useState<RoutingDraft>({ task: 'general', risk: 'low', needsTools: false, needsImages: false, verification: false });
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [limits, setLimits] = useState(defaultLimits);
  const [images, setImages] = useState<ImageInput[]>([]);
  const [imageError, setImageError] = useState('');
  const [readingImages, setReadingImages] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const imageRead = useRef(0);
  const request = useRef({ fingerprint: '', key: crypto.randomUUID() });
  const enabledModels = models.filter(model => model.enabled);
  const availableAgents = agents.filter(agent => agent.enabled && enabledModels.some(model => model.id === agent.modelId));
  const automaticDelegation = selection === 'automatic' && mode === 'delegation';
  const unsupportedImageModels = selection === 'manual' && images.length ? participants.filter(instance => !models.find(model => model.id === instance.modelId)?.capabilities.images) : [];
  useEffect(() => {
    setParticipants(current => current.flatMap(instance => {
      if (!instance.agentId) return models.some(model => model.id === instance.modelId && model.enabled) ? [instance] : [];
      const agent = agents.find(candidate => candidate.id === instance.agentId && candidate.enabled);
      if (!agent || !models.some(model => model.id === agent.modelId && model.enabled)) return [];
      return [{ ...instance, modelId: agent.modelId, label: agent.label, role: agent.role, reasoning: agent.reasoning, agentVersion: agent.version }];
    }));
  }, [models, agents]);
  useEffect(() => () => { imageRead.current++; }, []);

  const removeImages = () => {
    imageRead.current++; setImages([]); setImageError(''); setReadingImages(false);
    if (imageInput.current) imageInput.current.value = '';
  };
  const selectImages = async (files: File[]) => {
    if (!files.length) return;
    const readId = ++imageRead.current;
    setImages([]); setImageError('');
    if (files.length > 2) { setImageError('Choose no more than 2 images.'); setReadingImages(false); return; }
    if (files.some(file => !imageTypes.has(file.type))) { setImageError('Only PNG, JPEG and WebP images are supported.'); setReadingImages(false); return; }
    if (files.some(file => !file.size || file.size > 512 * 1024)) { setImageError('Each image must be nonempty and no larger than 512 KiB.'); setReadingImages(false); return; }
    setReadingImages(true);
    try {
      const selectedImages = await Promise.all(files.map(readImage));
      if (imageRead.current !== readId) return;
      setImages(selectedImages); setRouting(current => ({ ...current, needsImages: true }));
    } catch (cause) {
      if (imageRead.current === readId) setImageError(cause instanceof Error ? cause.message : 'The images could not be read.');
    } finally { if (imageRead.current === readId) setReadingImages(false); }
  };

  const change = (id: string, patch: Partial<Participant>) => setParticipants(current => current.map(instance => instance.id === id ? { ...instance, ...patch } : instance));
  const add = (model: BrowserModel) => setParticipants(current => {
    const number = current.filter(instance => instance.modelId === model.id).length + 1;
    return [...current, { id: crypto.randomUUID(), modelId: model.id, label: `${model.label} ${number}`, role: 'Collaborator' }];
  });
  const addAgent = (agent: Agent) => setParticipants(current => current.some(instance => instance.agentId === agent.id) ? current : [...current, { id: crypto.randomUUID(), agentId: agent.id, agentVersion: agent.version, modelId: agent.modelId, label: agent.label, role: agent.role, reasoning: agent.reasoning }]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim() || automaticDelegation || readingImages || imageError || unsupportedImageModels.length || (selection === 'manual' && !participants.length)) return;
    const payload = { prompt: prompt.trim(), mode, participants: selection === 'manual' ? participants.map(instance => instance.agentId ? { id: instance.id, agentId: instance.agentId } : instance) : [], limits, selection, ...(selection === 'automatic' ? { routing: { ...routing, needsImages: !!routing.needsImages || images.length > 0 } } : {}), ...(images.length ? { images } : {}) };
    const fingerprint = JSON.stringify(payload);
    if (request.current.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    const result = await send({ ...payload, requestKey: request.current.key });
    if (result) { setPrompt(''); removeImages(); request.current = { fingerprint: '', key: crypto.randomUUID() }; }
  };

  return <section aria-labelledby="composer-heading" className="panel composer-panel">
    <div className="section-heading"><div><p className="eyebrow">Next contribution</p><h2 id="composer-heading">Compose a run</h2></div><span className="muted">{selection === 'manual' ? `${participants.length} selected` : 'Automatic routing'}</span></div>
    <form onSubmit={event => { void submit(event); }}>
      <fieldset className="compose-main" disabled={!enabled || busy}>
        <legend className="sr-only">Conversation and participants</legend>
        <div className="mode-fields"><div>
        <label htmlFor="mode">Conversation mode</label>
        <select id="mode" aria-describedby="mode-description" value={mode} onChange={event => setMode(event.target.value as Mode)}>{Object.keys(descriptions).map(value => <option key={value} value={value}>{value[0]?.toUpperCase()}{value.slice(1)}</option>)}</select>
        </div><div>
        <label htmlFor="participant-selection">Participant selection</label>
        <select id="participant-selection" value={selection} onChange={event => setSelection(event.target.value as 'manual' | 'automatic')}>
          <option value="manual">Manual — use my selected instances</option><option value="automatic">Automatic — route this task</option>
        </select>
        </div></div>
        <p id="mode-description" className="muted mode-description">{descriptions[mode]}</p>
        {selection === 'automatic' ? <>
          <p>The server selects a primary model using your routing preferences. High risk or independent verification also selects a separate reviewer. Actual participants appear in the run’s execution details.</p>
          {automaticDelegation && <p role="alert" className="error">Automatic selection does not support delegation. Choose manual participant selection to designate a lead and workers, or choose another conversation mode.</p>}
          <div className="field-grid">
            <label htmlFor="run-routing-task">Task type<select id="run-routing-task" value={routing.task} onChange={event => setRouting(current => ({ ...current, task: event.target.value as RoutingDraft['task'] }))}><option value="routine">Routine extraction or repetition</option><option value="general">General or moderate task</option><option value="coding">Software engineering</option><option value="science">Scientific reasoning</option></select></label>
            <label htmlFor="run-routing-risk">Task risk<select id="run-routing-risk" value={routing.risk} onChange={event => setRouting(current => ({ ...current, risk: event.target.value as RoutingDraft['risk'] }))}><option value="low">Low</option><option value="high">High — separate reviewer required</option></select></label>
          </div>
          <div className="check-row">
            <label><input type="checkbox" checked={routing.needsTools ?? false} onChange={event => setRouting(current => ({ ...current, needsTools: event.target.checked }))} />Requires tool support</label>
            <label><input type="checkbox" checked={!!routing.needsImages || images.length > 0} disabled={images.length > 0} onChange={event => setRouting(current => ({ ...current, needsImages: event.target.checked }))} />Requires image capability{images.length ? ' (required by attachments)' : ''}</label>
            <label><input type="checkbox" checked={routing.verification ?? false} onChange={event => setRouting(current => ({ ...current, verification: event.target.checked }))} />Independent verification</label>
          </div>
          {!enabledModels.length && <p>No enabled models. Configure one under Model registry.</p>}
        </> : <>
        <div className="saved-agent-picker"><p className="eyebrow">Saved room agents</p><div className="button-row" aria-label="Available persistent agents">{availableAgents.map(agent => <button type="button" key={agent.id} aria-label={`Add ${agent.label} agent`} disabled={participants.length >= 8 || participants.some(instance => instance.agentId === agent.id)} onClick={() => addAgent(agent)}><Icon name="plus" size={14} />{agent.label}</button>)}</div>{!availableAgents.length && <p className="selection-guidance">No enabled saved agents in this room. Create one in <a href="#agent-directory" onClick={() => { const panel = document.querySelector<HTMLDetailsElement>('#agent-directory'); if (panel) panel.open = true; }}>Agent directory</a>, or add a model instance below.</p>}</div>
        <p className="eyebrow">Ad-hoc model instances</p>
        <div className="button-row model-picker" aria-label="Available models">{enabledModels.map(model => <button type="button" key={model.id} aria-label={`Add ${model.label} instance`} disabled={participants.length >= 8} onClick={() => add(model)}><Icon name="plus" size={14} />{model.label}</button>)}</div>
        {!enabledModels.length && <p>No enabled models. Configure one under Model registry.</p>}
        {!participants.length && <p className="selection-guidance">Select saved agents or add model instances above. Up to 8 participants.</p>}
        <ol className="participant-list">{participants.map((instance, index) => {
          const model = models.find(candidate => candidate.id === instance.modelId);
          return <li key={instance.id} className="participant-row">
            <div className="participant-chip"><strong>{instance.label}{mode === 'delegation' && index === 0 ? ' · lead' : ''}</strong><button className="icon-button" type="button" aria-label={`Remove instance ${index + 1}`} title={`Remove ${instance.label}`} onClick={() => setParticipants(current => current.filter(candidate => candidate.id !== instance.id))}><Icon name="close" size={14} /></button></div>
            <details className="instance-settings"><summary>{instance.agentId ? `Saved agent details ${index + 1}` : `Edit instance ${index + 1}`}</summary><small>{model?.label ?? instance.modelId} · {instance.id}</small>
            {instance.agentId ? <><p className="muted">{instance.role} · profile v{instance.agentVersion}</p><p className="metadata">Agent {instance.agentId}</p><a className="quiet-link" href="#agent-directory" onClick={() => { const panel = document.querySelector<HTMLDetailsElement>('#agent-directory'); if (panel) panel.open = true; }}>Edit the saved profile</a><p className="muted">The server resolves this profile when the run is created. Earlier executions retain their own snapshot.</p></> : <>
            <label>Instance label<input aria-label={`Instance ${index + 1} label`} value={instance.label} maxLength={80} onChange={event => change(instance.id, { label: event.target.value })} required /></label>
            <label>Role<input aria-label={`Instance ${index + 1} role`} value={instance.role} maxLength={160} onChange={event => change(instance.id, { role: event.target.value })} required /></label>
            {!!model?.capabilities.reasoning.length && <label>Reasoning<select aria-label={`Instance ${index + 1} reasoning`} value={instance.reasoning ?? ''} onChange={event => change(instance.id, { reasoning: event.target.value || undefined })}><option value="">Provider default</option>{model.capabilities.reasoning.map(value => <option key={value}>{value}</option>)}</select></label>}</>}
            {index > 0 && <button type="button" onClick={() => setParticipants(current => [instance, ...current.filter(candidate => candidate.id !== instance.id)])}>Move instance {index + 1} first</button>}</details>
          </li>;
        })}</ol>
        </>}
        <label htmlFor="prompt">Message</label><textarea id="prompt" value={prompt} rows={3} maxLength={16_000} onChange={event => setPrompt(event.target.value)} required placeholder="What shall we work through?" />
        <details className="attachment-settings"><summary>Image attachments{images.length ? ` · ${images.length} selected` : ''}</summary>
        <label htmlFor="prompt-images">Attach images</label><input ref={imageInput} id="prompt-images" type="file" accept="image/png,image/jpeg,image/webp" multiple aria-describedby="image-guidance" onChange={event => { void selectImages(Array.from(event.target.files ?? [])); }} />
        <p id="image-guidance">Up to 2 PNG, JPEG or WebP images, at most 512 KiB each. Selecting files replaces attachments. Images are sent with the run and stored in this room’s conversation.</p>
        {readingImages && <p role="status">Reading selected images…</p>}
        {imageError && <p role="alert" className="error">{imageError}</p>}
        {!!images.length && <div className="image-attachments">{images.map((image, index) => <img key={index} className="image-thumbnail" src={`data:${image.mimeType};base64,${image.data}`} alt={`Selected attachment ${index + 1}`} />)}</div>}
        {(images.length > 0 || !!imageError || readingImages) && <button type="button" onClick={removeImages}>Remove image attachments</button>}
        {!!unsupportedImageModels.length && <p role="alert" className="error">Image support is not configured for: {unsupportedImageModels.map(instance => instance.label).join(', ')}. Remove those instances, remove the images, or use automatic participant selection with image capability. Default mock models do not support images.</p>}
        </details>
      </fieldset>
      <details className="execution-settings"><summary>Execution and budget limits <span className="limit-preview">{limits.maxInvocations} calls · ${limits.budgetUsd.toFixed(2)} ceiling</span></summary><fieldset disabled={!enabled || busy}><legend>Server-enforced bounds</legend><div className="field-grid">
        <label>Concurrent invocations<input type="number" min={1} max={4} value={limits.maxConcurrent} onChange={event => setLimits({ ...limits, maxConcurrent: Number(event.target.value) })} required /></label>
        <label>Maximum invocations<input type="number" min={1} max={64} value={limits.maxInvocations} onChange={event => setLimits({ ...limits, maxInvocations: Number(event.target.value) })} required /></label>
        <label>Discussion rounds<input type="number" min={1} max={5} value={limits.rounds} onChange={event => setLimits({ ...limits, rounds: Number(event.target.value) })} required /></label>
        <label>Delegation depth<input type="number" min={0} max={3} value={limits.maxDepth} onChange={event => setLimits({ ...limits, maxDepth: Number(event.target.value) })} required /></label>
        <label>Output token ceiling<input type="number" min={16} max={16_384} value={limits.maxOutputTokens} onChange={event => setLimits({ ...limits, maxOutputTokens: Number(event.target.value) })} required /></label>
        <label>Timeout in milliseconds<input type="number" min={100} max={120_000} step={100} value={limits.timeoutMs} onChange={event => setLimits({ ...limits, timeoutMs: Number(event.target.value) })} required /></label>
        <label>Retry limit<input type="number" min={0} max={2} value={limits.maxRetries} onChange={event => setLimits({ ...limits, maxRetries: Number(event.target.value) })} required /></label>
        <label>Run budget in USD<input type="number" min={0} max={100} step="any" value={limits.budgetUsd} onChange={event => setLimits({ ...limits, budgetUsd: Number(event.target.value) })} required /></label>
      </div><p>Configured prices determine reservations. Unknown pricing or an exhausted budget can block scheduling. Mock models use no API credits.</p></fieldset></details>
      <div className="compose-footer"><span className="muted">{selection === 'manual' && participants.length && participants.every(instance => models.find(model => model.id === instance.modelId)?.provider === 'mock') ? 'Mock models · no external inference' : 'Bounded execution · approvals enforced'}</span><button className="primary-button" disabled={!enabled || busy || !prompt.trim() || automaticDelegation || readingImages || !!imageError || !!unsupportedImageModels.length || (selection === 'manual' ? !participants.length : !enabledModels.length)}><Icon name="arrow" size={16} />{busy ? 'Submitting…' : selection === 'automatic' ? 'Route and send' : 'Send to selected instances'}</button></div>
      {!enabled && <p>Select or create a thread to send a message.</p>}
    </form>
  </section>;
}
