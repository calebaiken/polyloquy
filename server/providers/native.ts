import { randomUUID } from 'node:crypto';
import type { ProviderAdapter, ProviderId, ProviderMessage, ProviderRequest, ProviderResult, ToolCall } from '../../shared/types.js';
import { array, checkRequest, credential, http, jsonBody, Output, ProviderError, record, sse, str, toolCall, usage, wireName } from './common.js';

type Native = { provider: ProviderId; blocks: unknown[] };
type NativeMessage = ProviderMessage & { native?: Native };
type NativeResult = ProviderResult & { native?: Native };
const optionalRecord = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const nativeBlocks = (message: ProviderMessage, provider: ProviderId): unknown[] => (message as NativeMessage).native?.provider === provider ? (message as NativeMessage).native!.blocks : [];
const headers = (extra: Record<string, string>) => ({ 'content-type': 'application/json', ...extra });

function openaiInput(messages: ProviderMessage[]): unknown[] {
  return messages.flatMap(message => {
    if (message.role === 'tool') return [{ type: 'function_call_output', call_id: message.toolCallId, output: message.content }];
    const items: unknown[] = nativeBlocks(message, 'openai').filter(item => optionalRecord(item).type === 'reasoning');
    if (message.content || message.images?.length) items.push({ role: message.role, content: message.images?.length ? [{ type: 'input_text', text: message.content }, ...message.images.map(image => ({ type: 'input_image', image_url: `data:${image.mimeType};base64,${image.data}` }))] : message.content });
    for (const call of message.toolCalls ?? []) items.push({ type: 'function_call', call_id: call.id, name: wireName(call.name), arguments: JSON.stringify(call.arguments) });
    return items;
  });
}
function openaiOutput(data: Record<string, unknown>, request: ProviderRequest, output: Output): NativeResult {
  const calls: ToolCall[] = [], blocks = array(data.output);
  for (const raw of blocks) {
    const item = record(raw);
    if (item.type === 'message') for (const rawContent of array(item.content)) {
      const content = record(rawContent); if (content.type === 'output_text') output.add(str(content.text));
      else if (content.type === 'refusal') output.add(str(content.refusal));
    }
    else if (item.type === 'function_call') calls.push(toolCall(item.call_id, item.name, item.arguments, request));
  }
  const u = optionalRecord(data.usage);
  return { text: output.text, toolCalls: calls, usage: usage(u.input_tokens, u.output_tokens), native: { provider: 'openai', blocks: blocks.filter(item => optionalRecord(item).type === 'reasoning') } };
}
export const openai: ProviderAdapter = {
  id: 'openai',
  async discover(signal, credentialEnv) {
    const data = await jsonBody(await http('https://api.openai.com/v1/models', { signal, headers: headers({ authorization: `Bearer ${credential('OPENAI_API_KEY', credentialEnv)}` }) }));
    return array(data.data).map(record).filter(m => typeof m.id === 'string').map(m => ({ id: str(m.id), label: str(m.id) }));
  },
  async invoke(request): Promise<NativeResult> {
    checkRequest(request); const output = new Output(request), streaming = request.model.capabilities.streaming;
    const response = await http('https://api.openai.com/v1/responses', { method: 'POST', signal: request.signal,
      headers: headers({ authorization: `Bearer ${credential('OPENAI_API_KEY', request.model.credentialEnv)}` }),
      body: JSON.stringify({ model: request.model.model, input: openaiInput(request.messages), max_output_tokens: request.maxOutputTokens, stream: streaming, store: false,
        ...(request.reasoning ? { reasoning: { effort: request.reasoning }, include: ['reasoning.encrypted_content'] } : {}),
        ...(request.tools.length ? { tools: request.tools.map(t => ({ type: 'function', name: wireName(t.name), description: t.description, parameters: t.parameters, strict: false })) } : {}) }) });
    if (!streaming) { const data = await jsonBody(response); if (data.error || data.status === 'failed' || data.status === 'incomplete') throw new ProviderError('incomplete_response'); return openaiOutput(data, request, output); }
    let completed: Record<string, unknown> | undefined; const byId = new Map<string, Record<string, unknown>>();
    for await (const item of sse(response, request.signal)) {
      if (item.type === 'response.output_text.delta' || item.type === 'response.refusal.delta') output.add(str(item.delta));
      if (item.type === 'response.output_item.added' || item.type === 'response.output_item.done') { const block = record(item.item); byId.set(str(block.id), block); }
      if (item.type === 'response.function_call_arguments.done') { const block = byId.get(str(item.item_id)); if (block) block.arguments = str(item.arguments); }
      if (item.type === 'response.completed') completed = record(item.response);
      if (['error', 'response.failed', 'response.incomplete'].includes(str(item.type))) throw new ProviderError('incomplete_response');
    }
    if (!completed) throw new ProviderError('truncated_stream', true);
    const finalOutput = new Output({ ...request, onDelta: () => {} }); const result = openaiOutput(completed, request, finalOutput);
    if (output.text !== result.text) { if (!output.text && result.text) output.add(result.text); else throw new ProviderError('stream_integrity'); }
    return result;
  }
};

function anthropicMessages(messages: ProviderMessage[]): unknown[] {
  const result: Array<{ role: string; content: unknown[] }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user'; const content: unknown[] = [];
    if (message.role === 'tool') content.push({ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content });
    else {
      const blocks = nativeBlocks(message, 'anthropic');
      if (blocks.length) { let callIndex = 0; for (const raw of blocks) { const block = record(raw); if (block.type === 'tool_use') { const call = message.toolCalls?.[callIndex++]; if (!call) throw new ProviderError('invalid_tool_history'); content.push({ ...block, id: call.id, name: wireName(call.name), input: call.arguments }); } else content.push(block); } }
      else { if (message.content) content.push({ type: 'text', text: message.content }); for (const image of message.images ?? []) content.push({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } }); for (const call of message.toolCalls ?? []) content.push({ type: 'tool_use', id: call.id, name: wireName(call.name), input: call.arguments }); }
    }
    if (!content.length) continue;
    const previous = result.at(-1); if (previous?.role === role) previous.content.push(...content); else result.push({ role, content });
  }
  return result;
}
function anthropicReasoning(request: ProviderRequest): Record<string, unknown> {
  if (!request.reasoning) return {};
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(request.reasoning)) return { output_config: { effort: request.reasoning } };
  if (request.reasoning === 'adaptive') return { thinking: { type: 'adaptive' } };
  const match = /^budget:(\d+)$/.exec(request.reasoning); const budget = Number(match?.[1]);
  if (!match || budget < 1024 || budget >= request.maxOutputTokens) throw new ProviderError('unsupported_reasoning');
  return { thinking: { type: 'enabled', budget_tokens: budget } };
}
function anthropicOutput(data: Record<string, unknown>, request: ProviderRequest, output: Output): NativeResult {
  const blocks = array(data.content), calls: ToolCall[] = [];
  for (const raw of blocks) { const block = record(raw); if (block.type === 'text') output.add(str(block.text)); else if (block.type === 'tool_use') calls.push(toolCall(block.id, block.name, block.input, request)); }
  const u = optionalRecord(data.usage);
  return { text: output.text, toolCalls: calls, usage: usage(u.input_tokens, u.output_tokens), native: { provider: 'anthropic', blocks } };
}
export const anthropic: ProviderAdapter = {
  id: 'anthropic',
  async discover(signal, credentialEnv) {
    const data = await jsonBody(await http('https://api.anthropic.com/v1/models', { signal, headers: headers({ 'x-api-key': credential('ANTHROPIC_API_KEY', credentialEnv), 'anthropic-version': '2023-06-01' }) }));
    return array(data.data).map(record).filter(m => typeof m.id === 'string').map(m => ({ id: str(m.id), label: str(m.display_name) || str(m.id) }));
  },
  async invoke(request): Promise<NativeResult> {
    checkRequest(request); const output = new Output(request), streaming = request.model.capabilities.streaming;
    const response = await http('https://api.anthropic.com/v1/messages', { method: 'POST', signal: request.signal,
      headers: headers({ 'x-api-key': credential('ANTHROPIC_API_KEY', request.model.credentialEnv), 'anthropic-version': '2023-06-01' }),
      body: JSON.stringify({ model: request.model.model, max_tokens: request.maxOutputTokens, stream: streaming, system: request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n'), messages: anthropicMessages(request.messages), ...anthropicReasoning(request),
        ...(request.tools.length ? { tools: request.tools.map(t => ({ name: wireName(t.name), description: t.description, input_schema: t.parameters })) } : {}) }) });
    if (!streaming) { const data = await jsonBody(response); if (data.type === 'error') throw new ProviderError('upstream_error'); return anthropicOutput(data, request, output); }
    const blocks = new Map<number, Record<string, unknown>>(), partial = new Map<number, string>(); let inputTokens: unknown, outputTokens: unknown; let stopped = false;
    for await (const event of sse(response, request.signal)) {
      const index = typeof event.index === 'number' ? event.index : 0;
      if (event.type === 'message_start') { const u = optionalRecord(optionalRecord(event.message).usage); inputTokens = u.input_tokens; outputTokens = u.output_tokens; }
      if (event.type === 'content_block_start') blocks.set(index, record(event.content_block));
      if (event.type === 'content_block_delta') {
        const delta = record(event.delta), block = blocks.get(index); if (!block) throw new ProviderError('invalid_stream');
        if (delta.type === 'text_delta') { block.text = str(block.text) + str(delta.text); output.add(str(delta.text)); }
        if (delta.type === 'input_json_delta') partial.set(index, (partial.get(index) ?? '') + str(delta.partial_json));
        if (delta.type === 'thinking_delta') block.thinking = str(block.thinking) + str(delta.thinking);
        if (delta.type === 'signature_delta') block.signature = str(block.signature) + str(delta.signature);
      }
      if (event.type === 'content_block_stop' && partial.has(index)) { const block = blocks.get(index)!; try { block.input = record(JSON.parse(partial.get(index)!)); } catch { throw new ProviderError('invalid_tool_arguments'); } }
      if (event.type === 'message_delta') { const u = optionalRecord(event.usage); if (u.output_tokens !== undefined) outputTokens = u.output_tokens; }
      if (event.type === 'message_stop') stopped = true;
      if (event.type === 'error') throw new ProviderError('upstream_error');
    }
    if (!stopped) throw new ProviderError('truncated_stream', true);
    const finalOutput = new Output({ ...request, onDelta: () => {} });
    const result = anthropicOutput({ content: [...blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block), usage: { input_tokens: inputTokens, output_tokens: outputTokens } }, request, finalOutput);
    if (output.text !== result.text) { if (!output.text && result.text) output.add(result.text); else throw new ProviderError('stream_integrity'); }
    return result;
  }
};

function geminiContents(messages: ProviderMessage[]): unknown[] {
  const calls = new Map(messages.flatMap(m => (m.toolCalls ?? []).map(c => [c.id, wireName(c.name)] as const)));
  const result: Array<{ role: string; parts: unknown[] }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role = message.role === 'assistant' ? 'model' : 'user'; const parts: unknown[] = [];
    if (message.role === 'tool') { const name = calls.get(message.toolCallId ?? ''); if (!name) throw new ProviderError('invalid_tool_history'); parts.push({ functionResponse: { id: message.toolCallId, name, response: { result: message.content } } }); }
    else {
      const blocks = nativeBlocks(message, 'gemini');
      if (blocks.length) { let i = 0; for (const raw of blocks) { const part = record(raw); if (part.functionCall) { const call = message.toolCalls?.[i++]; if (!call) throw new ProviderError('invalid_tool_history'); parts.push({ ...part, functionCall: { ...record(part.functionCall), id: call.id, name: wireName(call.name), args: call.arguments } }); } else parts.push(part); } }
      else { if (message.content) parts.push({ text: message.content }); for (const image of message.images ?? []) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } }); for (const call of message.toolCalls ?? []) parts.push({ functionCall: { id: call.id, name: wireName(call.name), args: call.arguments } }); }
    }
    if (!parts.length) continue;
    const previous = result.at(-1); if (previous?.role === role) previous.parts.push(...parts); else result.push({ role, parts });
  }
  return result;
}
function geminiThinking(request: ProviderRequest): Record<string, unknown> {
  if (!request.reasoning) return {};
  if (['minimal', 'low', 'medium', 'high'].includes(request.reasoning)) return { thinkingConfig: { thinkingLevel: request.reasoning } };
  const match = /^budget:(-?\d+)$/.exec(request.reasoning), budget = Number(match?.[1]);
  if (!match || budget < -1 || budget > request.maxOutputTokens) throw new ProviderError('unsupported_reasoning');
  return { thinkingConfig: { thinkingBudget: budget } };
}
function geminiParts(data: Record<string, unknown>): unknown[] {
  if (optionalRecord(data.promptFeedback).blockReason) throw new ProviderError('content_blocked');
  const candidate = optionalRecord(array(data.candidates)[0]);
  const finish = str(candidate.finishReason); if (finish && !['STOP', 'MAX_TOKENS'].includes(finish)) throw new ProviderError('content_blocked');
  return array(optionalRecord(candidate.content).parts);
}
export const gemini: ProviderAdapter = {
  id: 'gemini',
  async discover(signal, credentialEnv) {
    const data = await jsonBody(await http('https://generativelanguage.googleapis.com/v1beta/models', { signal, headers: headers({ 'x-goog-api-key': credential('GEMINI_API_KEY', credentialEnv) }) }));
    return array(data.models).map(record).filter(m => typeof m.name === 'string').map(m => ({ id: str(m.name).replace(/^models\//, ''), label: str(m.displayName) || str(m.name) }));
  },
  async invoke(request): Promise<NativeResult> {
    checkRequest(request); const output = new Output(request), streaming = request.model.capabilities.streaming;
    const model = request.model.model.replace(/^models\//, ''); if (!/^[a-zA-Z0-9._-]+$/.test(model)) throw new ProviderError('invalid_model_id');
    const response = await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${streaming ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, { method: 'POST', signal: request.signal,
      headers: headers({ 'x-goog-api-key': credential('GEMINI_API_KEY', request.model.credentialEnv) }),
      body: JSON.stringify({ contents: geminiContents(request.messages), systemInstruction: { parts: [{ text: request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n') }] }, generationConfig: { maxOutputTokens: request.maxOutputTokens, ...geminiThinking(request) },
        ...(request.tools.length ? { tools: [{ functionDeclarations: request.tools.map(t => ({ name: wireName(t.name), description: t.description, parameters: t.parameters })) }] } : {}) }) });
    const parts: unknown[] = [], calls: ToolCall[] = []; let u: Record<string, unknown> = {}, finished = false;
    const accept = (data: Record<string, unknown>) => {
      if (data.error) throw new ProviderError('upstream_error');
      for (const raw of geminiParts(data)) { const part = record(raw); parts.push(part); if (part.text && part.thought !== true) output.add(str(part.text));
        if (part.functionCall) { const call = record(part.functionCall); calls.push(toolCall(str(call.id) || randomUUID(), call.name, call.args ?? {}, request)); } }
      const candidate = optionalRecord(array(data.candidates)[0]); if (candidate.finishReason) finished = true;
      if (data.usageMetadata) u = record(data.usageMetadata);
    };
    if (streaming) { for await (const event of sse(response, request.signal)) accept(event); if (!finished) throw new ProviderError('truncated_stream', true); }
    else accept(await jsonBody(response));
    const input = typeof u.promptTokenCount === 'number' ? u.promptTokenCount : undefined;
    const visible = typeof u.candidatesTokenCount === 'number' ? u.candidatesTokenCount : undefined;
    const thinking = typeof u.thoughtsTokenCount === 'number' ? u.thoughtsTokenCount : 0;
    return { text: output.text, toolCalls: calls, usage: usage(input, visible === undefined ? undefined : visible + thinking), native: { provider: 'gemini', blocks: parts } };
  }
};
