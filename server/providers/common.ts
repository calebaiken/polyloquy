import type { ProviderRequest, ToolCall } from '../../shared/types.js';

export class ProviderError extends Error {
  constructor(readonly code: string, readonly retryable = false) {
    super(`Provider failure: ${code}`); this.name = 'ProviderError';
  }
}
export const MAX_OUTPUT_BYTES = 256000;
const MAX_WIRE_BYTES = 2_000_000;
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProviderError('invalid_response');
  return value as Record<string, unknown>;
}
export function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function str(value: unknown): string { return typeof value === 'string' ? value : ''; }
export function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
export function usage(input: unknown, output: unknown): { inputTokens: number; outputTokens: number } | undefined {
  const inputTokens = tokens(input), outputTokens = tokens(output);
  return inputTokens !== undefined && outputTokens !== undefined ? { inputTokens, outputTokens } : undefined;
}
export function parseObject(text: string): Record<string, unknown> {
  try { return record(JSON.parse(text)); } catch { throw new ProviderError('invalid_tool_arguments'); }
}
export function wireName(name: string): string { return name.replaceAll('.', '__'); }
export function toolCall(id: unknown, name: unknown, args: unknown, request: ProviderRequest): ToolCall {
  const tool = request.tools.find(t => wireName(t.name) === name || t.name === name);
  if (!tool || typeof id !== 'string' || !id || id.length > 200) throw new ProviderError('invalid_tool_call');
  const argumentsObject = typeof args === 'string' ? parseObject(args) : record(args);
  if (Buffer.byteLength(JSON.stringify(argumentsObject)) > MAX_OUTPUT_BYTES) throw new ProviderError('output_limit');
  return { id, name: tool.name, arguments: argumentsObject };
}
export function checkRequest(request: ProviderRequest) {
  if (request.signal.aborted) throw new ProviderError('cancelled');
  if (request.reasoning && !request.model.capabilities.reasoning.includes(request.reasoning)) throw new ProviderError('unsupported_reasoning');
  if (request.tools.length && !request.model.capabilities.tools) throw new ProviderError('unsupported_tools');
  if (request.maxOutputTokens > request.model.capabilities.maxOutputTokens) throw new ProviderError('output_limit');
  const images = request.messages.flatMap(message => message.images ?? []);
  if (images.length && !request.model.capabilities.images) throw new ProviderError('unsupported_images');
  if (request.messages.some(message => message.images?.length && message.role !== 'user')) throw new ProviderError('invalid_images');
  if (images.length > 16 || request.messages.some(message => (message.images?.length ?? 0) > 2) || images.some(image => !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) || image.data.length > 700000 || !image.data.length || image.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))) throw new ProviderError('invalid_images');
}
export function credential(defaultName: string, override?: string): string {
  const value = process.env[override ?? defaultName];
  if (!value) throw new ProviderError('credentials_unavailable');
  return value;
}
export async function http(url: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, { ...init, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) throw new ProviderError('authentication');
      if (response.status === 429) throw new ProviderError('rate_limit', true);
      if (response.status === 408) throw new ProviderError('timeout', true);
      if (response.status >= 500) throw new ProviderError('upstream_unavailable', true);
      throw new ProviderError('invalid_request');
    }
    return response;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (init.signal?.aborted) throw new ProviderError('cancelled');
    throw new ProviderError('network', true);
  }
}
export async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new ProviderError('invalid_response');
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let text = '', total = 0;
  try {
    for (;;) { const chunk = await reader.read(); if (chunk.done) break; total += chunk.value.byteLength;
      if (total > MAX_WIRE_BYTES) throw new ProviderError('response_limit'); text += decoder.decode(chunk.value, { stream: true }); }
    text += decoder.decode();
    try { return record(JSON.parse(text)); } catch { throw new ProviderError('invalid_response'); }
  } catch (error) { if (error instanceof ProviderError) throw error; throw new ProviderError('network', true); }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
/** Bounded SSE parser. Handles UTF-8, multiline data, CRLF split across reads, and EOF without a blank line. */
export async function* sse(response: Response, signal: AbortSignal): AsyncGenerator<Record<string, unknown>> {
  if (!response.body) throw new ProviderError('invalid_response');
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '', total = 0; let data: string[] = [];
  const onAbort = () => { void reader.cancel().catch(() => {}); }; signal.addEventListener('abort', onAbort, { once: true });
  const event = () => { const raw = data.join('\n'); data = []; if (!raw || raw === '[DONE]') return undefined;
    try { return record(JSON.parse(raw)); } catch { throw new ProviderError('invalid_stream'); } };
  const line = (value: string) => { if (value === '') return event(); if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, '')); return undefined; };
  try {
    for (;;) {
      signal.throwIfAborted(); const chunk = await reader.read();
      if (chunk.done) { buffer += decoder.decode(); break; }
      total += chunk.value.byteLength; if (total > MAX_WIRE_BYTES) throw new ProviderError('response_limit');
      buffer += decoder.decode(chunk.value, { stream: true });
      for (;;) {
        const match = /\r\n|\r|\n/.exec(buffer); if (!match || match[0] === '\r' && match.index === buffer.length - 1) break;
        const value = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length); const item = line(value); if (item) yield item;
      }
    }
    signal.throwIfAborted();
    for (const value of buffer.split(/\r\n|\r|\n/)) { const item = line(value); if (item) yield item; }
    const final = event(); if (final) yield final;
  } catch (error) { if (signal.aborted) throw new ProviderError('cancelled'); if (error instanceof ProviderError) throw error; throw new ProviderError('network', true); }
  finally { signal.removeEventListener('abort', onAbort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export class Output {
  text = ''; private bytes = 0;
  constructor(readonly request: ProviderRequest) {}
  add(value: string) { this.bytes += Buffer.byteLength(value); if (this.bytes > MAX_OUTPUT_BYTES) throw new ProviderError('output_limit'); this.text += value; if (value) this.request.onDelta(value); }
}
