import { setTimeout as delay } from 'node:timers/promises';
import type { ProviderAdapter, ProviderRequest, ProviderResult } from '../../shared/types.js';
import { checkRequest, Output, ProviderError } from './common.js';

export const mock: ProviderAdapter = {
  id: 'mock',
  async discover() { return ['mock-alpha', 'mock-beta', 'mock-lead', 'mock-reviewer'].map(id => ({ id, label: id })); },
  async invoke(request: ProviderRequest): Promise<ProviderResult> {
    checkRequest(request); const { metadata } = request;
    const input = request.messages.map(m => m.content).join('\n');
    const currentPrompt = request.messages.filter(m => m.role === 'user').at(-1)?.content ?? '';
    try { await delay(Math.min(request.model.latencyMs, 2000), undefined, { signal: request.signal }); }
    catch { throw new ProviderError('cancelled'); }
    if (currentPrompt.includes('[mock:fail]')) throw new ProviderError('mock_failure');
    if (currentPrompt.includes('[mock:rate_limit]')) throw new ProviderError('rate_limit', true);
    if (!request.messages.some(m => m.role === 'tool')) {
      const name = currentPrompt.includes('[tool:artifact]') ? 'artifact.create' : currentPrompt.includes('[tool:write]') ? 'workspace.write_file' : currentPrompt.includes('[tool:read]') ? 'workspace.read_file' : undefined;
      if (name && request.tools.some(t => t.name === name)) {
        const args = name === 'artifact.create' ? { name: 'Mock task artifact', content: 'Deterministic mock artifact result.' } : name === 'workspace.write_file' ? { path: 'mock-result.txt', content: 'Deterministic approved mock result.' } : { path: 'mock-result.txt' };
        return { text: '', toolCalls: [{ id: 'mock-tool-1', name, arguments: args }], usage: { inputTokens: Math.ceil(input.length / 4), outputTokens: 30 } };
      }
    }
    const nested = currentPrompt.includes('[delegate:nested]') && metadata.workerIds.length >= 2 && (metadata.depth ?? 0) + 1 < (metadata.maxDepth ?? 1);
    const text = metadata.phase === 'plan'
      ? JSON.stringify({ assignments: nested ? [{ participantId: metadata.workerIds[0], instruction: 'Plan a bounded deeper analysis, collect child results, and synthesize for the assigning lead.', delegate: true }] : metadata.workerIds.map(participantId => ({ participantId, instruction: `Investigate the requested topic independently for ${participantId}; report evidence and uncertainty.` })) })
      : currentPrompt.includes('[repeat]') ? 'No progress. Still waiting.'
      : `${metadata.participantId} (${request.model.label}) — ${metadata.phase}: ${metadata.instruction}\nContext: ${input.slice(-1500)}\nDeterministic mock result; no external model inference occurred.`;
    const output = new Output(request);
    if (request.model.capabilities.streaming) for (const chunk of text.match(/.{1,48}/gs) ?? []) { request.signal.throwIfAborted(); output.add(chunk); await delay(2, undefined, { signal: request.signal }); }
    else output.add(text);
    return { text: output.text, toolCalls: [], usage: { inputTokens: Math.ceil(input.length / 4), outputTokens: Math.ceil(text.length / 4) } };
  }
};
