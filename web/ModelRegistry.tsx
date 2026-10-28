import { useState } from 'react';
import type { FormEvent } from 'react';
import type { ModelConfig, ProviderId } from '../shared/types.js';
import { api } from './api.js';
import type { BrowserModel } from './api.js';

const template = (): ModelConfig => ({
  id: '', label: '', provider: 'openai', model: '', enabled: false, tier: 'balanced',
  capabilities: { contextTokens: 32_768, maxOutputTokens: 4096, streaming: true, tools: false, images: false, reasoning: [], usage: true },
  pricing: null, latencyMs: 1000, quality: 5, credentialEnv: 'OPENAI_API_KEY',
});
interface Props { models: BrowserModel[]; busy: boolean; save: (config: ModelConfig) => Promise<boolean> }

export function ModelRegistry({ models, busy, save }: Props) {
  const [config, setConfig] = useState<ModelConfig>(template);
  const [editingId, setEditingId] = useState('');
  const [reasoning, setReasoning] = useState('');
  const [discovered, setDiscovered] = useState<Array<{ id: string; label: string }>>([]);
  const [discoveryStatus, setDiscoveryStatus] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const edit = (model: BrowserModel) => {
    const { credentialConfigured: _configured, ...metadata } = model;
    setEditingId(model.id); setConfig(metadata); setReasoning(metadata.capabilities.reasoning.join(', '));
    setDiscovered([]); setDiscoveryStatus('');
  };
  const change = (patch: Partial<ModelConfig>) => setConfig(current => ({ ...current, ...patch }));
  const capability = (patch: Partial<ModelConfig['capabilities']>) => setConfig(current => ({ ...current, capabilities: { ...current.capabilities, ...patch } }));
  const reset = () => { setEditingId(''); setConfig(template()); setReasoning(''); setDiscovered([]); setDiscoveryStatus(''); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = { ...config, capabilities: { ...config.capabilities, reasoning: reasoning.split(',').map(item => item.trim()).filter(Boolean) } };
    if (await save(value)) { setEditingId(value.id); setConfig(value); }
  };
  const discover = async () => {
    setDiscovering(true); setDiscoveryStatus(''); setDiscovered([]);
    try {
      const result = await api<Array<{ id: string; label: string }>>(`/providers/${config.provider}/discover`);
      setDiscovered(result); setDiscoveryStatus(`Returned ${result.length} model IDs. Configure capabilities and pricing separately.`);
    } catch (cause) { setDiscoveryStatus(cause instanceof Error ? cause.message : 'Model discovery failed'); }
    finally { setDiscovering(false); }
  };

  return <details className="panel"><summary>Model registry and provider configuration</summary>
    <p>API keys belong in the backend environment. This form stores model metadata and environment-variable names only. Capability limits and prices are configured values; discovery lists model IDs without inferring support or pricing.</p>
    <div className="table-wrap"><table><caption>Configured models</caption><thead><tr><th scope="col">Label / ID</th><th scope="col">Provider / model</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead><tbody>{models.map(model => <tr key={model.id}><td>{model.label}<br /><small>{model.id}</small></td><td>{model.provider}<br /><small>{model.model}</small></td><td>{model.enabled ? 'Enabled' : 'Disabled'}{model.provider !== 'mock' ? ` · key ${model.credentialConfigured ? 'configured' : 'not configured'}` : ' · deterministic'}</td><td><button type="button" onClick={() => edit(model)}>Edit {model.label}</button></td></tr>)}</tbody></table></div>
    <div className="button-row"><button type="button" onClick={reset}>New model configuration</button></div>
    <form onSubmit={event => { void submit(event); }}>
      <fieldset disabled={busy}><legend>{editingId ? `Edit ${editingId}` : 'New model metadata'}</legend><div className="field-grid">
        <label>Registry ID<input value={config.id} pattern="[A-Za-z0-9_-]+" maxLength={80} onChange={event => change({ id: event.target.value })} required disabled={!!editingId} /></label>
        <label>Display label<input value={config.label} maxLength={100} onChange={event => change({ label: event.target.value })} required /></label>
        <label>Provider<select value={config.provider} onChange={event => { const provider = event.target.value as ProviderId; change({ provider, credentialEnv: provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : provider === 'gemini' ? 'GEMINI_API_KEY' : provider === 'openai' ? 'OPENAI_API_KEY' : undefined }); setDiscovered([]); setDiscoveryStatus(''); }}><option value="mock">Deterministic mock</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Gemini</option></select></label>
        <label>Provider model ID<input value={config.model} maxLength={160} onChange={event => change({ model: event.target.value })} list="discovered-model-ids" required /><datalist id="discovered-model-ids">{discovered.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</datalist></label>
        <label>Routing tier<select value={config.tier} onChange={event => change({ tier: event.target.value as ModelConfig['tier'] })}>{['economical', 'balanced', 'coding', 'reasoning', 'reviewer'].map(value => <option key={value}>{value}</option>)}</select></label>
        {config.provider !== 'mock' && <label>Backend credential environment variable<input value={config.credentialEnv ?? ''} pattern="[A-Z][A-Z0-9_]*(API_KEY|TOKEN)" maxLength={100} onChange={event => change({ credentialEnv: event.target.value })} required /><small>Name must end with API_KEY or TOKEN. Never enter the credential value.</small></label>}
        <label>Context token limit<input type="number" min={256} max={4_000_000} value={config.capabilities.contextTokens} onChange={event => capability({ contextTokens: Number(event.target.value) })} required /></label>
        <label>Maximum output tokens<input type="number" min={1} max={128_000} value={config.capabilities.maxOutputTokens} onChange={event => capability({ maxOutputTokens: Number(event.target.value) })} required /></label>
        <label>Supported reasoning values, comma separated<input value={reasoning} maxLength={500} onChange={event => setReasoning(event.target.value)} placeholder="Use provider-supported values" /></label>
        <label>Expected latency in milliseconds<input type="number" min={0} max={300_000} value={config.latencyMs} onChange={event => change({ latencyMs: Number(event.target.value) })} required /></label>
        <label>Routing quality score<input type="number" min={0} max={10} step={0.1} value={config.quality} onChange={event => change({ quality: Number(event.target.value) })} required /></label>
      </div>
      <div className="check-row">
        <label><input type="checkbox" checked={config.enabled} onChange={event => change({ enabled: event.target.checked })} />Enabled</label>
        <label><input type="checkbox" checked={config.capabilities.streaming} onChange={event => capability({ streaming: event.target.checked })} />Streaming</label>
        <label><input type="checkbox" checked={config.capabilities.tools} onChange={event => capability({ tools: event.target.checked })} />Tools</label>
        <label><input type="checkbox" checked={config.capabilities.images} onChange={event => capability({ images: event.target.checked })} />Image inputs</label>
        <label><input type="checkbox" checked={config.capabilities.usage} onChange={event => capability({ usage: event.target.checked })} />Usage reporting</label>
        <label><input type="checkbox" checked={config.pricing !== null} onChange={event => change({ pricing: event.target.checked ? { inputPerMillion: 0, outputPerMillion: 0 } : null })} />Pricing configured</label>
      </div>
      {config.pricing && <div className="field-grid"><label>Input USD per million tokens<input type="number" min={0} max={10_000} step="any" value={config.pricing.inputPerMillion} onChange={event => change({ pricing: { inputPerMillion: Number(event.target.value), outputPerMillion: config.pricing?.outputPerMillion ?? 0 } })} required /></label><label>Output USD per million tokens<input type="number" min={0} max={10_000} step="any" value={config.pricing.outputPerMillion} onChange={event => change({ pricing: { outputPerMillion: Number(event.target.value), inputPerMillion: config.pricing?.inputPerMillion ?? 0 } })} required /></label></div>}
      <div className="button-row"><button disabled={!config.id.trim() || !config.model.trim()}>Save model metadata</button>{config.provider !== 'mock' && <button type="button" disabled={discovering} onClick={() => { void discover(); }}>{discovering ? 'Discovering…' : 'Discover available model IDs'}</button>}</div>
      <p role="status">{discoveryStatus}</p>
      </fieldset>
    </form>
  </details>;
}
