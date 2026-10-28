import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderId, ProviderRequest, ProviderResult } from '../shared/types.js';
import { getAdapter, ProviderError } from '../server/providers/index.js';
import { MAX_OUTPUT_BYTES, sse } from '../server/providers/common.js';

const tool = { name: 'artifact.create', description: 'Save artifact', parameters: { type: 'object', properties: { name: { type: 'string' }, content: { type: 'string' } }, required: ['name', 'content'], additionalProperties: false } };
function request(provider: ProviderId, streaming = true): ProviderRequest {
  return { model: { id: 'test-model', label: 'Contract model', provider, model: 'configured-model-id', enabled: true, tier: 'balanced', capabilities: { contextTokens: 64000, maxOutputTokens: 4096, streaming, tools: true, images: true, reasoning: ['low', 'adaptive', 'budget:2048'], usage: true }, pricing: null, latencyMs: 0, quality: 5 }, messages: [{ role: 'system', content: 'Trusted test identity' }, { role: 'user', content: 'Evaluate the evidence' }], maxOutputTokens: 4096, tools: [tool], signal: new AbortController().signal, onDelta: () => {}, metadata: { phase: 'response', participantId: 'alpha', workerIds: ['worker-b'], instruction: 'Response round 1' } };
}
type Captured = { url: string; body: Record<string, unknown>; headers: Headers };
async function stub<T>(respond: (captured: Captured) => Response | Promise<Response>, run: (captured: Captured[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch, previous = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].map(name => [name, process.env[name]] as const), captured: Captured[] = [];
  for (const [name] of previous) process.env[name] = 'contract-test-placeholder';
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => { const item = { url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}, headers: new Headers(init?.headers) }; captured.push(item); return respond(item); }) as typeof fetch;
  try { return await run(captured); } finally { globalThis.fetch = original; for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
function events(items: unknown[], crlf = false, finalBlank = true): Response {
  const newline = crlf ? '\r\n' : '\n'; const text = items.map(item => `data: ${JSON.stringify(item)}`).join(newline + newline) + (finalBlank ? newline + newline : '');
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
}
const openaiResponse = (text = 'Hello evidence') => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 21, output_tokens: 9 } });
const anthropicResponse = (text = 'Hello evidence') => ({ type: 'message', content: [{ type: 'text', text }], usage: { input_tokens: 21, output_tokens: 9 } });
const geminiResponse = (text = 'Hello evidence') => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 9 } });

test('mock deterministically streams, delegates only to selected worker IDs, and reports usage', async () => {
  const req = request('mock'); const chunks: string[] = []; req.onDelta = value => chunks.push(value);
  const first = await getAdapter('mock').invoke(req), second = await getAdapter('mock').invoke(req);
  assert.equal(first.text, second.text); assert.equal(chunks.slice(0, chunks.length / 2).join(''), first.text); assert.ok(first.text.includes('alpha')); assert.ok(first.usage);
  const plan = await getAdapter('mock').invoke({ ...req, metadata: { ...req.metadata, phase: 'plan' } });
  assert.deepEqual(JSON.parse(plan.text).assignments.map((a: { participantId: string }) => a.participantId), ['worker-b']);
});

test('mock markers apply only to current user message and approved tool continuation terminates', async () => {
  const req = request('mock'); req.messages.splice(1, 0, { role: 'user', content: '[tool:artifact] [mock:fail] [repeat]' });
  const result = await getAdapter('mock').invoke(req); assert.equal(result.toolCalls.length, 0); assert.notEqual(result.text, 'No progress. Still waiting.');
  req.messages.push({ role: 'user', content: '[tool:artifact]' }); const call = await getAdapter('mock').invoke(req); assert.equal(call.toolCalls[0]?.name, 'artifact.create');
  req.messages.push({ role: 'assistant', content: '', toolCalls: call.toolCalls }, { role: 'tool', content: 'Approved artifact saved', toolCallId: call.toolCalls[0]!.id });
  assert.equal((await getAdapter('mock').invoke(req)).toolCalls.length, 0);
});

test('SSE parser preserves fragmented UTF-8, CRLF, multiline data and final EOF event', async () => {
  const raw = 'event: data\r\ndata: {"text":\r\ndata: "café 🧪"}\r\n\r\ndata: {"end":true}'; const bytes = new TextEncoder().encode(raw);
  const response = new Response(new ReadableStream<Uint8Array>({ start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); } }));
  const parsed = []; for await (const event of sse(response, new AbortController().signal)) parsed.push(event);
  assert.deepEqual(parsed, [{ text: 'café 🧪' }, { end: true }]);
});

test('OpenAI Responses streaming maps tools, deltas, reasoning and usage without exposing credential in body', async () => {
  const req = request('openai'); req.reasoning = 'low'; const chunks: string[] = []; req.onDelta = delta => chunks.push(delta);
  const final = { ...openaiResponse('Hello'), output: [...openaiResponse('Hello').output, { type: 'function_call', call_id: 'call-1', name: 'artifact__create', arguments: '{"name":"Report","content":"Evidence"}' }, { type: 'reasoning', encrypted_content: 'opaque-reasoning' }] };
  await stub(() => events([{ type: 'response.output_text.delta', delta: 'Hel' }, { type: 'response.output_text.delta', delta: 'lo' }, { type: 'response.completed', response: final }], true, false), async captured => {
    const result = await getAdapter('openai').invoke(req); assert.equal(result.text, 'Hello'); assert.equal(chunks.join(''), 'Hello'); assert.deepEqual(result.usage, { inputTokens: 21, outputTokens: 9 });
    assert.equal(result.toolCalls[0]?.name, 'artifact.create'); assert.equal(result.toolCalls[0]?.id, 'call-1'); assert.equal(result.native?.blocks.length, 1);
    assert.equal(captured[0]?.url, 'https://api.openai.com/v1/responses'); assert.equal(captured[0]?.body.store, false); assert.deepEqual(captured[0]?.body.reasoning, { effort: 'low' });
    assert.equal(JSON.stringify(captured[0]?.body).includes('contract-test-placeholder'), false); assert.ok(captured[0]?.headers.get('authorization')?.startsWith('Bearer '));
  });
});

test('OpenAI continuation encodes call/output correlation and keeps encrypted reasoning', async () => {
  const req = request('openai', false); req.messages.push({ role: 'assistant', content: 'Request artifact', toolCalls: [{ id: 'approval-call', name: tool.name, arguments: { name: 'Report', content: 'Evidence' } }], native: { provider: 'openai', blocks: [{ type: 'reasoning', encrypted_content: 'opaque' }] } }, { role: 'tool', toolCallId: 'approval-call', content: 'Approved' });
  await stub(() => json(openaiResponse()), async captured => { await getAdapter('openai').invoke(req); const input = captured[0]?.body.input as Array<Record<string, unknown>>; assert.ok(input.some(i => i.type === 'reasoning')); assert.ok(input.some(i => i.type === 'function_call' && i.call_id === 'approval-call' && i.name === 'artifact__create')); assert.ok(input.some(i => i.type === 'function_call_output' && i.call_id === 'approval-call')); });
});

test('Anthropic stream assembles partial tool JSON, preserves thinking signatures and accumulates usage', async () => {
  const req = request('anthropic'), deltas: string[] = []; req.onDelta = delta => deltas.push(delta);
  await stub(() => events([
    { type: 'message_start', message: { usage: { input_tokens: 33, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private reasoning' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque-signature' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Evidence' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tool-1', name: 'artifact__create', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"name":"Report",' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"content":"Evidence"}' } },
    { type: 'content_block_stop', index: 2 }, { type: 'message_delta', usage: { output_tokens: 17 } }, { type: 'message_stop' }
  ]), async captured => { const result = await getAdapter('anthropic').invoke(req); assert.deepEqual(deltas, ['Evidence']); assert.equal(result.text, 'Evidence'); assert.deepEqual(result.usage, { inputTokens: 33, outputTokens: 17 }); assert.equal(result.toolCalls[0]?.arguments.content, 'Evidence'); assert.equal((result.native?.blocks[0] as Record<string, unknown>).signature, 'opaque-signature'); assert.equal(captured[0]?.headers.get('anthropic-version'), '2023-06-01'); });
});

test('Anthropic continuation retains thinking blocks and correlates native tool IDs with results', async () => {
  const req = request('anthropic', false); req.reasoning = 'budget:2048';
  req.messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'new-id', name: tool.name, arguments: { name: 'r', content: 'c' } }], native: { provider: 'anthropic', blocks: [{ type: 'thinking', thinking: '', signature: 'opaque' }, { type: 'tool_use', id: 'old-id', name: 'artifact__create', input: {} }] } }, { role: 'tool', toolCallId: 'new-id', content: 'Done' });
  await stub(() => json(anthropicResponse()), async captured => { await getAdapter('anthropic').invoke(req); const body = captured[0]!.body; assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 2048 }); const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>; assert.equal(messages[1]?.content[0]?.signature, 'opaque'); assert.equal(messages[1]?.content[1]?.id, 'new-id'); assert.equal(messages[2]?.content[0]?.tool_use_id, 'new-id'); });
});

test('Gemini stream maps tools and thought signatures, omits thought text and counts thinking cost', async () => {
  const req = request('gemini'), deltas: string[] = []; req.reasoning = 'low'; req.onDelta = delta => deltas.push(delta);
  await stub(() => events([
    { candidates: [{ content: { parts: [{ thought: true, text: 'Do not stream private reasoning' }, { text: 'Evidence' }] } }] },
    { candidates: [{ content: { parts: [{ functionCall: { id: 'gemini-call', name: 'artifact__create', args: { name: 'r', content: 'c' } }, thoughtSignature: 'opaque' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 7, thoughtsTokenCount: 11 } }
  ]), async captured => { const result = await getAdapter('gemini').invoke(req); assert.equal(result.text, 'Evidence'); assert.deepEqual(deltas, ['Evidence']); assert.deepEqual(result.usage, { inputTokens: 15, outputTokens: 18 }); assert.equal(result.toolCalls[0]?.name, 'artifact.create'); assert.equal((result.native?.blocks.at(-1) as Record<string, unknown>).thoughtSignature, 'opaque'); assert.ok(captured[0]?.url.endsWith(':streamGenerateContent?alt=sse')); assert.deepEqual((captured[0]?.body.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingLevel: 'low' }); });
});

test('Gemini continuation retains thoughtSignature with native function call and result correlation', async () => {
  const req = request('gemini', false); req.messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'new-id', name: tool.name, arguments: { name: 'r', content: 'c' } }], native: { provider: 'gemini', blocks: [{ functionCall: { name: 'artifact__create', args: {} }, thoughtSignature: 'opaque' }] } }, { role: 'tool', toolCallId: 'new-id', content: 'Done' });
  await stub(() => json(geminiResponse()), async captured => { await getAdapter('gemini').invoke(req); const contents = captured[0]?.body.contents as Array<{ parts: Array<Record<string, unknown>> }>; assert.equal(contents[1]?.parts[0]?.thoughtSignature, 'opaque'); assert.equal((contents[1]?.parts[0]?.functionCall as Record<string, unknown>).id, 'new-id'); assert.equal((contents[2]?.parts[0]?.functionResponse as Record<string, unknown>).name, 'artifact__create'); });
});

test('all native providers honor non-streaming capability and never fabricate absent usage', async () => {
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    const req = request(provider, false), deltas: string[] = []; req.onDelta = delta => deltas.push(delta);
    const resultBody = provider === 'openai' ? openaiResponse() : provider === 'anthropic' ? anthropicResponse() : geminiResponse(); delete (resultBody as Record<string, unknown>).usage; delete (resultBody as Record<string, unknown>).usageMetadata;
    await stub(() => json(resultBody), async captured => { const result = await getAdapter(provider).invoke(req); assert.equal(result.text, 'Hello evidence'); assert.equal(result.usage, undefined); assert.equal(deltas.join(''), result.text); if (provider !== 'gemini') assert.equal(captured[0]?.body.stream, false); else assert.ok(captured[0]?.url.endsWith(':generateContent')); });
  }
});

test('OpenAI image transport uses native input_image with configured capability', async () => {
  const req = request('openai', false); req.messages[1]!.images = [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
  await stub(() => json(openaiResponse()), async captured => { await getAdapter('openai').invoke(req); const input = captured[0]?.body.input as Array<{ content: Array<Record<string, unknown>> }>; assert.deepEqual(input[1]?.content[1], { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }); });
});

test('Anthropic image transport uses base64 image source', async () => {
  const req = request('anthropic', false); req.messages[1]!.images = [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
  await stub(() => json(anthropicResponse()), async captured => { await getAdapter('anthropic').invoke(req); const messages = captured[0]?.body.messages as Array<{ content: Array<Record<string, unknown>> }>; assert.deepEqual(messages[0]?.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }); });
});

test('Gemini image transport uses inlineData; disabled image capability rejects before network', async () => {
  const req = request('gemini', false); req.messages[1]!.images = [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }];
  await stub(() => json(geminiResponse()), async captured => { await getAdapter('gemini').invoke(req); const contents = captured[0]?.body.contents as Array<{ parts: Array<Record<string, unknown>> }>; assert.deepEqual(contents[0]?.parts[1], { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }); });
  req.model.capabilities.images = false; await assert.rejects(getAdapter('gemini').invoke(req), /unsupported_images/);
});

test('image limits apply per user message while allowing bounded historical image context', async () => {
  const req = request('openai', false); const image = { mimeType: 'image/png' as const, data: 'iVBORw0KGgo=' };
  req.messages[1]!.images = [image, image]; req.messages.push({ role: 'assistant', content: 'First result' }, { role: 'user', content: 'Compare another image', images: [image] });
  await stub(() => json(openaiResponse()), async captured => { await getAdapter('openai').invoke(req); const input = captured[0]?.body.input as Array<{ content: unknown }>; assert.equal((input[1]?.content as unknown[]).length, 3); assert.equal((input[3]?.content as unknown[]).length, 2); });
  req.messages.at(-1)!.images = [image, image, image]; await assert.rejects(getAdapter('openai').invoke(req), /invalid_images/);
  req.messages = Array.from({ length: 17 }, () => ({ role: 'user' as const, content: 'Historical image', images: [image] })); await assert.rejects(getAdapter('openai').invoke(req), /invalid_images/);
});

test('provider HTTP errors are classified and sanitized without response text or credentials', async () => {
  for (const [status, code, retryable] of [[401, 'authentication', false], [403, 'authentication', false], [429, 'rate_limit', true], [500, 'upstream_unavailable', true], [400, 'invalid_request', false], [408, 'timeout', true]] as const) {
    await stub(() => json({ error: 'private upstream details and secret key' }, status), async () => { await assert.rejects(getAdapter('openai').invoke(request('openai')), error => error instanceof ProviderError && error.code === code && error.retryable === retryable && !error.message.includes('secret')); });
  }
});

test('missing credentials stop before transport; unsupported reasoning/tools are rejected locally', async () => {
  const previous = process.env.OPENAI_API_KEY; delete process.env.OPENAI_API_KEY;
  try { await assert.rejects(getAdapter('openai').invoke(request('openai')), error => error instanceof ProviderError && error.code === 'credentials_unavailable'); }
  finally { if (previous !== undefined) process.env.OPENAI_API_KEY = previous; }
  const req = request('mock'); req.reasoning = 'undeclared'; await assert.rejects(getAdapter('mock').invoke(req), /unsupported_reasoning/); delete req.reasoning; req.model.capabilities.tools = false; await assert.rejects(getAdapter('mock').invoke(req), /unsupported_tools/);
});

test('malformed tool arguments and unknown tool names cannot become executable tool calls', async () => {
  for (const [name, args] of [['artifact__create', '{broken'], ['artifact__create', '[]'], ['shell__execute', '{}']] as const) {
    await stub(() => json({ ...openaiResponse(''), output: [{ type: 'function_call', call_id: 'call', name, arguments: args }] }), async () => { await assert.rejects(getAdapter('openai').invoke(request('openai', false)), error => error instanceof ProviderError && ['invalid_tool_arguments', 'invalid_tool_call'].includes(error.code)); });
  }
});

test('incomplete streams fail instead of reporting successful completion', async () => {
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) await stub(() => events([]), async () => { await assert.rejects(getAdapter(provider).invoke(request(provider)), error => error instanceof ProviderError && error.code === 'truncated_stream'); });
});

test('provider output has a hard byte ceiling and malformed SSE fails safely', async () => {
  await stub(() => events([{ type: 'response.output_text.delta', delta: 'x'.repeat(MAX_OUTPUT_BYTES + 1) }]), async () => { await assert.rejects(getAdapter('openai').invoke(request('openai')), /output_limit/); });
  const response = new Response('data: {invalid}\n\n'); await assert.rejects(async () => { for await (const _event of sse(response, new AbortController().signal)) { /* consume */ } }, /invalid_stream/);
});

test('aborting a stalled SSE body cancels its reader and terminates', async () => {
  const ac = new AbortController(); let cancelled = false; const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const pending = (async () => { for await (const _event of sse(response, ac.signal)) { /* consume */ } })();
  ac.abort(); await assert.rejects(pending, /cancelled/); assert.equal(cancelled, true);
});

test('model discovery returns configured account IDs without inferring capabilities or pricing', async () => {
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) await stub(() => json(provider === 'gemini' ? { models: [{ name: 'models/account-model', displayName: 'Account model' }] } : { data: [{ id: 'account-model', display_name: 'Account model' }] }), async () => { const discovered = await getAdapter(provider).discover!(new AbortController().signal); assert.equal(discovered[0]?.id, 'account-model'); assert.equal('capabilities' in discovered[0]!, false); assert.equal('pricing' in discovered[0]!, false); });
});

// Compile-time assertion of the neutral result contract, including durable opaque native blocks.
const resultContract: ProviderResult = { text: '', toolCalls: [], native: { provider: 'mock', blocks: [] } }; void resultContract;
