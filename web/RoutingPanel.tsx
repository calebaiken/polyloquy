import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from './api.js';
import type { BrowserModel } from './api.js';

interface Weights { costWeight: number; latencyWeight: number; qualityWeight: number }
interface Route { modelId: string; reviewerModelId?: string; reason: string }
interface Props { models: BrowserModel[]; busy: boolean; saveWeights: (value: Weights) => Promise<boolean> }

export function RoutingPanel({ models, busy, saveWeights }: Props) {
  const [weights, setWeights] = useState<Weights>({ costWeight: 1, latencyWeight: 1, qualityWeight: 1 });
  const [task, setTask] = useState('general');
  const [risk, setRisk] = useState('low');
  const [needsTools, setNeedsTools] = useState(false);
  const [needsImages, setNeedsImages] = useState(false);
  const [verification, setVerification] = useState(false);
  const [manualModelId, setManualModelId] = useState('');
  const [result, setResult] = useState<Route | undefined>();
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<Weights>('/routing', undefined, 'GET', controller.signal).then(setWeights).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Unable to load routing preferences'); });
    return () => controller.abort();
  }, []);
  const preview = async (event: FormEvent) => {
    event.preventDefault(); setPreviewing(true); setError(''); setResult(undefined);
    try { setResult(await api<Route>('/route', { task, risk, needsTools, needsImages, verification, ...(manualModelId ? { manualModelId } : {}) })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Routing preview failed'); }
    finally { setPreviewing(false); }
  };
  return <details className="panel"><summary>Routing preferences and preview</summary>
    <form onSubmit={event => { event.preventDefault(); void saveWeights(weights); }}><fieldset disabled={busy}><legend>Persistent routing weights</legend><div className="field-grid">{(['costWeight', 'latencyWeight', 'qualityWeight'] as const).map(key => <label key={key}>{key.replace('Weight', ' weight')}<input type="number" min={0} max={10} step={0.1} value={weights[key]} onChange={event => setWeights(current => ({ ...current, [key]: Number(event.target.value) }))} required /></label>)}</div><button>Save routing preferences</button></fieldset></form>
    <form onSubmit={event => { void preview(event); }}><fieldset disabled={previewing}><legend>Preview a selection without invoking a model</legend><div className="field-grid"><label>Task<select value={task} onChange={event => setTask(event.target.value)}>{['routine', 'general', 'coding', 'science'].map(value => <option key={value}>{value}</option>)}</select></label><label>Risk<select value={risk} onChange={event => setRisk(event.target.value)}><option value="low">Low</option><option value="high">High</option></select></label><label>Manual override<select value={manualModelId} onChange={event => setManualModelId(event.target.value)}><option value="">Automatic</option>{models.filter(model => model.enabled).map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label></div><div className="check-row"><label><input type="checkbox" checked={needsTools} onChange={event => setNeedsTools(event.target.checked)} />Requires tools</label><label><input type="checkbox" checked={needsImages} onChange={event => setNeedsImages(event.target.checked)} />Requires images</label><label><input type="checkbox" checked={verification} onChange={event => setVerification(event.target.checked)} />Independent reviewer</label></div><button>{previewing ? 'Selecting…' : 'Preview route'}</button></fieldset></form>
    {error && <p role="alert" className="error">{error}</p>}{result && <p role="status">Selected: <strong>{models.find(model => model.id === result.modelId)?.label ?? result.modelId}</strong>{result.reviewerModelId ? ` · Reviewer: ${models.find(model => model.id === result.reviewerModelId)?.label ?? result.reviewerModelId}` : ''}<br />{result.reason}</p>}
    <p>Use the suggested model in the composer. Participant selection there remains explicit; routing never bypasses permissions.</p>
  </details>;
}
