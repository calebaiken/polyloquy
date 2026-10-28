# Provider adapters and verification boundary

The provider-neutral interface lives in `shared/types.ts`; the registry is `server/providers/index.ts`. Adapters use native `fetch`, fixed official HTTPS endpoints, backend environment credentials, bounded responses, cancellation, and normalized tool calls. No provider SDK or local model inference is required.

| Provider | API | Backend authentication | Verified in this foundation |
|---|---|---|---|
| Deterministic mock | In-process, no network | None | Streaming, selected instances, delegation plans, tool continuation, failure and loop markers |
| OpenAI | Responses `/v1/responses`; model listing `/v1/models` | `OPENAI_API_KEY` bearer API key | Stubbed wire contracts: streaming/non-streaming, tools, continuation, encrypted reasoning, image transport, usage, failures |
| Anthropic | Messages `/v1/messages`; model listing `/v1/models` | `ANTHROPIC_API_KEY`, API version `2023-06-01` | Stubbed wire contracts: streaming/non-streaming, partial tool JSON, thinking signatures, image transport, usage, failures |
| Gemini | `v1beta/models/...:streamGenerateContent?alt=sse` or `:generateContent` | `GEMINI_API_KEY` via `x-goog-api-key` | Stubbed wire contracts: streaming/non-streaming, function calls, thought signatures, image transport, visible plus thinking token usage |

**No live provider invocation was performed.** Valid credentials were absent at investigation. Contract tests intercept every native network request and use placeholder credentials. They verify transport and normalization, not model availability, real reasoning quality, image understanding, access entitlements, pricing, billing accuracy or live service compatibility. Live acceptance remains pending separately for each provider. OAuth/enterprise cloud flows (including Vertex AI and AWS Bedrock), subscription login reuse and arbitrary compatible base URLs are outside the current adapters.

## Configuration

Configure the actual provider model ID in the model registry, along with enabled state, declared capability limits and explicit per-million input/output prices. Astra, Sol, Terra and Luna may be configured as labels; no such API IDs, availability or prices are assumed. Remote providers are never selected by default. The environment variable can be overridden with a validated `credentialEnv` name for another API key variable; credential values are never returned by the API, written to model records or included in adapter errors.

Discovery returns IDs and labels from the first listing page. It is advisory and does not establish access to inference. Listing endpoints do not consistently expose all capabilities or prices, so the registry does not invent those fields. Configure capabilities from the chosen model's current official documentation and account access. An invalid or unsupported live setting returns a classified failure rather than silently downgrading the request. Image transport supports PNG, JPEG and WebP base64 inputs; the API and adapter enforce count/size/capability constraints. Multimodal tests cover encoding only.

Reasoning values must first appear in the model's declared `capabilities.reasoning` list:

- OpenAI: native `reasoning.effort`, using a value supported by the selected real model.
- Anthropic: `low`, `medium`, `high`, `xhigh`, or `max` maps to `output_config.effort`; `adaptive` maps to adaptive thinking; `budget:N` maps to enabled thinking with a numeric token budget of at least 1024 and below the output limit. Actual support varies by model.
- Gemini: `minimal`, `low`, `medium`, or `high` maps to `thinkingConfig.thinkingLevel`; `budget:N` maps to `thinkingBudget`, bounded by the output limit (`-1` requests the provider's automatic budget).

Tool names containing dots are encoded with double underscores on the wire and mapped back only to a tool present in the request. JSON arguments must decode to an object. The server broker separately validates the exact action schema, workspace boundary and human approval. Native assistant blocks are retained in durable server continuation so opaque thinking/signature fields survive tool result handoff. Tool IDs remain correlated with their native calls. Thinking text is not sent through visible text deltas. Normalized output text has a 256,000-byte ceiling; wire responses have a 2,000,000-byte ceiling.

## Deterministic testing and local demonstration

The latest user prompt controls these mock markers; markers from old turns do not affect a new run:

- `[tool:artifact]`: request an approved text artifact.
- `[tool:write]`: request an approved write to `mock-result.txt` inside the room tool workspace.
- `[tool:read]`: request an approved read of that room file.
- `[repeat]`: emit an identical status so the orchestrator's repetition stop can be exercised.
- `[delegate:nested]`: in delegation mode, request selected subleads while there is room below the configured task-depth ceiling. Four selected participants and depth three exercise root/sublead/sublead/worker and synthesis back through every level.
- `[mock:fail]`: return a nonretryable mock failure.
- `[mock:rate_limit]`: return a retryable rate limit; scheduler retry/invocation limits still apply.

After a tool result is present, the mock produces a final response instead of requesting the same tool again. Its normal response includes a bounded context excerpt and explicitly identifies itself as a deterministic mock. A delegation plan uses only worker IDs in trusted scheduler metadata. These markers provide development fixtures, not additional authority or a security boundary.

Run focused contracts with `node --import tsx --test --test-concurrency=1 tests/providers.test.ts`. The final combined suite passed **66/66 tests**, including all **21 provider contracts**, with no failures or skips. This includes per-message image limits with bounded historical image context (two images per user message, sixteen across a provider request). Whole-project strict typechecking passed with a 384MB heap; frontend and backend production builds also passed. Earlier resource failures remain in IMPLEMENTATION_LOG.md. See verification/summary.json and tests.log for current receipts.

## Extending the boundary

Implement `ProviderAdapter`, register it in `getAdapter`, add configuration validation for its provider ID, and add wire contract tests. The engine consumes `invoke` results without provider-specific orchestration logic. Honor the request signal, check declared capabilities, stream only visible text through `onDelta`, return actual token usage when reported, and otherwise leave usage undefined so the scheduler keeps a conservative estimate. Never turn unavailable credentials into a successful mock result. Return `ProviderError` with a sanitized code and retryability; do not attach untrusted response bodies or credentials. Persistent native continuation must be bounded and remain inside its room/run.

The SSE parser is tested for fragmented UTF-8, CRLF across reads, multiline data, EOF flushing, malformed JSON, output limits, cancellation of stalled readers and missing terminal events. Stream interruption is a failure, not a completed response.

## Primary protocol references

- [OpenAI Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events)
- [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- [Anthropic streaming Messages](https://platform.claude.com/docs/en/build-with-claude/streaming)
- [Anthropic effort controls](https://platform.claude.com/docs/en/build-with-claude/effort)
- [Gemini generateContent and streaming contract](https://ai.google.dev/api/generate-content)

Reviewed on 2026-10-27. Provider contracts and model support can change; live verification is required before relying on any particular model configuration.
