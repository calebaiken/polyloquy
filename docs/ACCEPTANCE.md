# Foundation acceptance audit

> This audit records the accepted foundation revision. The subsequent user-directed visual pass has its own current source manifest, checks and independent review under [docs/design](design/README.md).

The complete authoritative contract is docs/USER_REQUEST.md, adopted explicitly by the user. PRODUCT_CONTRACT.md records that decision. The unavailable separate Library file is a historical reference and no longer an acceptance gate. This audit preserves every requirement in the adopted request.

## Final acceptance criteria

| Criterion | Authoritative evidence inspected | Decision |
|---|---|---|
| 1. Starts locally through documented commands | README production commands and package scripts; strict compilation and both production-build logs; current compiled main entry listening on loopback4317 and serving the rendered UI | PASS |
| 2. Actual frontend/backend integration | frontend.test.ts uses real Fastify/SQLite/SSE; browser.json and refreshed browser receipts use the production application | PASS |
| 3. Persistence and recovery | WAL/migrations/immutable snapshots/reopen tests; crash.test.ts terminates an owned child and verifies stale-lock/partial-output/uncertain-cost recovery and explicit resume; transaction regressions | PASS |
| 4. Model selection and participant configuration | Selected-only/multiple-instance/provenance/capability tests; rendered two-instance panel, four-instance nesting and editable/restored model metadata | PASS |
| 5. Provider architecture | ProviderAdapter contract, native OpenAI/Anthropic/Gemini adapters, deterministic mocks; all 21 wire contracts pass | PASS for implementation and mocked contracts |
| 6. Required mock workflows | Panel, roundtable, delegation through engine tests and browser; depth-three hierarchy with 7 completed plan/worker/synthesis jobs; debate and manual also pass | PASS |
| 7. Live integrations where valid access exists | credential-presence.json records all 3 standard backend API keys absent without storing values; no inference was substituted or fabricated | Permitted exception: live verification pending for all 3 providers |
| 8. Streaming, cancellation and status | Real HTTP SSE/replay/Last-Event-ID tests; visibly partial responses and pause/resume/cancel UI; no duplicate message concatenation | PASS |
| 9. Security and budgets |15 security tests, exact-action broker, loopback/origin/host restrictions, links/traversal/default-deny, positive-price reservations and uncertain retries; nested ceilings; terminal approval cleanup tested and rendered | PASS within single-local-user boundary |
| 10. Checks and documented limits |66/66 tests,0 fail/skip/cancel; strict typecheck; frontend/backend builds; audit0vulnerabilities;40-source SHA-256 manifest independently rehashed | PASS |
| 11. Ready for collaborative frontend design | Adaptable React modules, labelled controls/focus, simultaneous response cards,390px/desktop checks, contained focusable job-table scrolling, screenshots and design handoff | PASS; aesthetic decisions reserved for Caleb |

## Complete request coverage

| Request section | Delivered implementation and verification |
|---|---|
| 1. Investigation and durable plan | New project identified, user content preserved, instructions checked, ROADMAP/IMPLEMENTATION_LOG/ADR maintained. User adoption resolved unavailable specification; original request retained unchanged. |
| 2. Modular low-resource architecture | Strict TS/React/Vite/Fastify/Zod; separate domain/contracts, scheduler, providers, registry, context, broker, storage, events and usage. SQLite WAL+migrations; one process/no local inference. Serial128MB tests and capped builds succeeded on this laptop. |
| 3. Provider-neutral integration | OpenAI configurable aliases, Anthropic, Gemini, deterministic mock and documented extension contract. Exact IDs/prices/capabilities configured; ID discovery; reasoning, images, stream/tools/usage; backend-only API keys and sanitized errors. |
| 4. Deterministic collaboration | All 5 modes, roles, attributed task requests/results/synthesis/replies/references; selected subleads through depth 3; strict participant/concurrency/round/depth/invocation limits and cancellation. Mentions never dispatch. |
| 5. Hierarchical cost-aware routing | Task/tier/capability/cost/latency/quality/risk policy, persistent editable weights, separate dependent verifier and actual routed-run tests. Explicit participant choice overrides routing. |
| 6. Durable forum and recovery | Rooms/threads/instances/messages/runs/jobs/artifacts/usage, server-owned provenance/replies, immutable reference snapshots, room isolation, explicit work states, crash recovery and replayable event cursors. |
| 7. Safety and reliability | Exact argument/digest human approvals, room-only tools, reservations/estimates/ceilings, timeout/abort, classified errors, bounded retries, human escalation, idempotent requests, repetitive-output termination and structured persisted audit events. Terminal runs close pending work; interrupted runs retain explicit-resume semantics. |
| 8. Functional scaffold | Rooms/threads/prompts/model instances/modes/streaming/discussions/jobs/control/spend/approvals/artifacts work against backend. Basic accessible responsive styling; no significant visual customization. |
| 9. Independent milestone verification | Meaningful66-test suite plus raw static/build/audit receipts and actual production browser checks. Independent whole-foundation review9.0/10; no remaining P1/P2 finding. Component tests are not treated as release acceptance. |
| 10. Autonomous execution policy | Repairs and limitations retained in log; resource failures investigated with bounded processes, no unowned process termination; no push/deploy/publication. |
| 11. Foundation acceptance | All 11 criteria above demonstrated, with the expressly permitted no-credentials live-provider exception. |
| 12. Mandatory handoff | FRONTEND_DESIGN_HANDOFF.md delivered with implementation, limitations, tests, launch, component map, screenshots and collaborative design choices. Stop at this boundary; no automatic design Goal. |

## Evidence integrity and practical limits

verification/summary.json binds all 40 current source/config/test files to the completed checks. verification/final-audit.json revalidates those hashes and the raw outcomes. verification/independent-foundation-review.md separately assesses the whole foundation at 9.0/10, above the8.5 gate. Browser receipts are observed application behavior, not merely a test-DOM result. Earlier browser scenarios remain identified by their observation times; nested-table and terminal-approval behavior was refreshed after the final production build.

Live model access, reasoning quality, multimodal understanding and provider billing are not verified. This foundation serves one local OS user, with no Internet-facing multi-user authentication. Capabilities/prices require real account-specific configuration; discovery is advisory/first-page. Only room-confined file/artifact tools exist. Retry escalation is inspect-and-configure a new run, without silently switching to a more expensive model. Estimates retain uncertain charges conservatively and cannot guarantee remote billing precision. Substantial visual customization remains deliberately unstarted.

The foundation acceptance decision covers the adopted request, not hosted deployment, commercial readiness or live-provider release acceptance.
