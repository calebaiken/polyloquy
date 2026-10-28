# Independent BYO-VPS architecture and E0 review

Review date: 2026-10-28 (America/New_York).

**PASS — 9.0/10 for the architecture clarification and bounded E0 transport/runtime increment.** No unresolved blocking finding remains in the reviewed source or contracts. The reviewer did not author these changes. This score accepts the architecture as a development contract and E0 as a process-level proof; it does not establish native-client, remote-security, packaging or production deployment acceptance.

## Architecture contract

The revised vision correctly makes a user-chosen, user-paid VPS the authority for the persistent AI R&D agency. One installed desktop/mobile product connects to that same state. The contracts give both platforms the full authorized owner functionality and distinguish client presentation/cache/drafts from server-held credentials, execution, memory, approvals and budgets. Telegram/Discord are optional integrations rather than core dependencies.

The design preserves the existing TypeScript runtime, SQLite owner, scheduler, stable agents, model adapters and exact-action approval broker. It does not introduce a second scheduler or per-device agency memory. Separate workers require leases and fencing. Closing every client is explicitly independent of server work; uncertain server-side provider calls retain the foundation's deliberate recovery semantics.

The synchronization contract includes ordered durable events with allowed room-specific cursor gaps, snapshot watermarks, idempotent run commands, explicit edit conflicts, scope checks, replay, stale offline reading and local drafts. The future cache namespace includes agency/restore epoch/account/workspace/thread identity rather than URL alone. It documents missing production identity envelopes, mutation idempotency, retention/reset semantics and secure cache handling instead of claiming them implemented.

The pairing proposal separates owner bootstrap, trusted setup, normal HTTPS verification, native system-browser authorization/PKCE, device sessions, revocation and server-held model keys. It remains a proposal requiring the agreed security-model approval before implementation. No public bind, wildcard CORS, tunnel, provider-key distribution or expansion of tool authority is included in this increment.

Flutter is a provisional candidate supported by an explicit comparison with React Native/Expo and Tauri. The evaluation records the Dart/new-UI cost, limited direct React reuse, native integration tests and macOS/iOS toolchain requirements. Final framework selection depends on a real Windows/iPhone spike. The current React interface remains a development/admin interface and design reference.

## Implemented local transport increment

The new JSON replay endpoint validates a bounded strict query, requires an existing room, reads at most limit plus one events and returns a versioned ordered page with an explicit next cursor and lookahead flag. A future cursor returns 409. Empty pages preserve the supplied cursor. Repeated reads do not mutate delivery state. The current single-process synchronous read path avoids an asynchronous snapshot/replay race; distributed ownership remains a separate design gate.

The endpoint inherits existing Host/Origin/cross-site controls. The production entry point, provider transports, broker, budget admission and scheduler authority are unchanged. Its room-scoped local-owner access is accurately distinguished from future multi-user authorization.

## Verification examined

The reviewer independently rehashed all **50** current source/config/test manifest entries: **zero mismatches**. The raw current receipt records **77/77 tests passing**, zero failures/cancellations/skips, and all five verification steps exiting successfully: strict typecheck, full suite, frontend build, backend build and full dependency audit. Audit reports zero vulnerabilities. The accepted 74-test A1 suite remains; three new cases extend it.

The reviewer read the actual separate-runtime server/client fixtures and their current raw diagnostic. They launch the real Fastify/SQLite/scheduler app and two independent transport consumers in separate owned processes. Both initial clients exit before the server reports completion. At completion, the server records **zero HTTP connections and one invocation**. Fresh consumers then read identical completed state and attributed results. Six replay pages return 17 ordered scoped events. Distinct persisted drafts survive consumer restart, a simulated lost-response retry resolves to the same run without a second prompt/invocation/usage record, and an unavailable server leaves a stale cached read and local draft available.

The response-loss fixture deliberately discards a received response; this proves persisted-key retry behavior, not an actual TCP-loss or native-app transport implementation. Plain test cache files are fixture behavior, not a shipped secure native cache. Cleanup is confined to owned child processes and validated temporary directories. Fixture environments exclude provider credentials and execution uses deterministic mocks.

The two replay regressions additionally cover more than 500 interleaved durable events, full pagination, strict ordering with gaps, room isolation, repeatable reads, empty pages, unsafe/malformed/future cursors and the retained local-origin boundary.

Read-only GitHub inspection confirms milestone E is now **BYO-VPS Runtime and Unified Clients**, with E0/E1/E2/E3 tracked as issues 7/6/8/9. A1 remains closed; later delivery gates remain separate.

## Acceptance limits

- Real installed Windows/iOS clients, complete mobile UX and actual desktop/iPhone device parity remain unverified.
- TLS, authentication, owner bootstrap, pairing, device revocation, secure native credential/cache storage and remote stream authorization remain proposed rather than implemented.
- A process-level simulation is not an OS sandbox, container/VM network boundary, separate physical machine, Linux packaging test, supervised production service or rented VPS deployment.
- Durable inbox activation, general tasks/memory, project monitoring and multi-process workers retain their separate roadmap increments.
- Live provider access, semantic collaboration quality and provider billing remain unverified.
- The separately named original specification remains unread; this review makes no conformance claim against it.

Final source identity and tests are scoped to the current local verification receipt. Staging/publication hygiene and pushed-revision readback are separate final checks by the coordinating agent. Raw runtime receipts and caches remain local and ignored; portable contracts, findings and reproducible tests belong in Git.
