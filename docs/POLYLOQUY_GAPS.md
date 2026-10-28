# Polyloquy architecture and gap analysis

Assessment date: 2026-10-28 (America/New_York).

Current update: A1 now adds persistent profiles, frozen run provenance/context and the directory/history UI described in [ADR-002](ADR-002.md). The table below deliberately preserves the pre-A1 assessment. Read [STATUS](STATUS.md) for current acceptance and [the roadmap](POLYLOQUY_ROADMAP.md) for remaining work.

Authoritative target clarification: the server/runtime will live on a user-provided VPS, independently of all devices; one genuine installed desktop/mobile product consumes the same agency state. The historical responsive-browser/PWA framing below is a baseline capability, not native-client acceptance. [ADR-003](ADR-003.md), [the synchronization contract](SYNC_CONTRACT.md), [setup/pairing proposal](SETUP_AND_PAIRING.md) and [framework evaluation](CLIENT_FRAMEWORKS.md) define the corrected boundaries. Current local code is not exposed publicly.

This assessment inspects the existing `forum-harness` application before the persistent-agent extension. It is a baseline for implementation, not a claim that the expanded vision is already complete. The previously reported 66 passing tests and independent 9.0/10 review belong to their recorded source revisions; fresh checks and delivered milestone status must be recorded separately.

## Existing architecture

```mermaid
flowchart LR
  UI[React forum and controls] --> API[Fastify and Zod local API]
  API --> Registry[Model registry and routing]
  API --> Engine[Durable bounded scheduler]
  Engine --> Context[Immutable context references]
  Engine --> Adapters[Mock / OpenAI / Anthropic / Gemini]
  Engine --> Broker[Scoped tools and exact approvals]
  API --> Store[SQLite WAL and migrations]
  Engine --> Store
  Broker --> Store
  Store --> Events[Durable audit events and SSE replay]
  Events --> UI
```

`shared/types.ts` separates provider, model configuration, participant, message, run, job, snapshot, usage, approval and artifact entities. `server/storage.ts` persists those entities and events; `server/orchestration.ts` executes the workflow; `server/registry.ts` selects declared model configurations; `server/tools.ts` remains the permission boundary. The UI consumes authoritative snapshots and accumulated-message events through `web/useForum.ts` and `web/api.ts`.

The main missing domain layer is a persistent **Agent** between a reusable model configuration and a particular run participant. Current participants have durable history inside runs but are configured anew in the composer. They do not yet form an independent workspace directory or inbox.

## Fifteen required areas

| Area | Inspected baseline status | Existing evidence | Increment still needed |
|---|---|---|---|
| 1. Persistent agent identities versus model calls | **Not implemented as a separate domain entity.** Per-run instances are implemented. | `Participant`, frozen `Run.participants`/`Run.models`, composer instance editing. | Stable room-scoped agent records, reusable profiles, independent provenance and history across runs. |
| 2. Persistent multi-agent conversations | **Implemented within the current room/thread model; partial relative to the broader forum vision.** | SQLite messages and replies; panel, roundtable, debate, delegation and manual modes; actual-backend and browser tests. | Persistent agent membership, boards/channels if needed, searchable history and richer task discussion. Preserve existing rooms and threads. |
| 3. Mentions and asynchronous routing | **Not implemented.** Displayed references and explicit routing already work. | Structured message references, route API, SSE, and intentional rule that text mentions never schedule work. | Typed mentions, durable inbox deliveries, deduplication, activation policy, notification/read state and explicit dispatch authorization. |
| 4. Agent-to-agent delegation | **Implemented for selected run participants.** | Validated assignment JSON, selected-target/ancestor exclusion, bounded depth-three subleads and subtree synthesis; delegation/transaction tests. | Reuse persistent identities and later typed cross-run task messages. Do not replace the existing DAG or allow arbitrary mentioned targets. |
| 5. Independent peer review | **Implemented within runs; partial as a persistent workflow.** | Separate eligible reviewer routing; dependent verdict jobs; debate review and synthesis. | Review requests and evidence status attached to durable tasks/agents across threads; resolution/re-review lifecycle. A different agent identity alone is not proof of independent reasoning. |
| 6. Project-specific workspaces | **Partially implemented.** | Rooms isolate thread history and project context; broker confines files to each room's tool directory. | Explicit project/repository bindings, channels, memberships and integration scopes. A room is not yet a connected repository. |
| 7. Background execution | **Implemented for explicitly submitted runs while the local server runs.** | Asynchronous scheduler, persisted jobs, active-state reporting, restart interruption and explicit resume. | Agent inbox activation, scheduling/outbox semantics and eventually supervised independent workers. No inference continues when the server is stopped. |
| 8. Proactive project monitoring | **Not implemented.** | Existing limits/broker/events can be reused as controls, not treated as a monitor. | Approved project bindings, read-only checks, schedules/events, cursors, evidence-backed proposals, dedupe, quiet unchanged state and bounded activation budgets. |
| 9. Durable task queues | **Implemented for run jobs; partial for a general task system.** | Jobs, dependencies, retry availability, terminal states, transactional DAG expansion, crash/accounting recovery tests. | Persistent objectives/tasks outside one run, inbox/outbox delivery, worker leases and operator reconciliation before any multi-process execution. |
| 10. Cloud readiness | **Architecture can evolve; cloud service is not implemented or deployment-ready.** | Modular API/domain/adapters, persistent storage, environment credentials and configurable local paths. | Authentication, tenancy, transport security, secret management, worker ownership, backups/restore, health/operations and deployment configuration. Current loopback protection must not simply be removed. |
| 11. Mobile access | **Implemented for the local responsive browser UI; partial for cross-device delivery.** | Observatory Dark responsive layout, navigation drawer, keyboard/focus behavior and 390px/1280px design evidence. | PWA manifest/install behavior, appropriate service-worker/offline policy and authenticated remote access. A responsive localhost page is not an iPhone-accessible cloud service. |
| 12. Multi-user authentication and permissions | **Not implemented.** Current single-local-user boundary is deliberate. | Loopback bind, foreign Host/Origin rejection, same-origin API, CSP and exact tool approvals. | User/session model, workspace authorization, role/agent capabilities, audit identity, CSRF/session policy and administration. Significant changes require the user's approval. |
| 13. Long-term memory and context | **Partially implemented.** | Room context plus immutable per-job message references; contexts are isolated and bounded by declared model limits. | Per-agent bounded context, curated memory lifecycle, provenance/retrieval, retention/export/deletion policy and scalable search. Current storage does not establish semantic recall. |
| 14. Agent execution isolation | **Partially implemented at the data/tool boundary.** | Room-context checks, frozen participants, default-deny scoped file/artifact broker, separate run/job IDs and abort signals. | Worker/process isolation, integration-specific boundaries and resource enforcement before untrusted repository tooling or multi-tenant execution. No per-agent OS sandbox currently exists. |
| 15. Budgets, rates and runaway loops | **Implemented per-run bounds; partial for account/agent-wide policy.** | Positive-cost reservations, unknown-price blocking, conservative uncertain usage, invocation/concurrency/round/depth ceilings, bounded retry/timeouts and repetition stop. | Provider-aware pacing, cumulative workspace/agent/day ceilings, admission control across workers and remote billing reconciliation. Provider HTTP rate-limit classification is not a global rate limiter. |

No major requested persistent-agent feature is merely hidden behind an already-complete backend API. Existing state/event/job primitives support the extension, but identities, inboxes, project monitors and cloud authentication need actual domain behavior and tests.

## Incremental target architecture

```mermaid
flowchart TB
  Human[Human forum interaction] --> Forum[Existing rooms / threads / artifacts]
  Forum --> Agents[Persistent agent directory]
  Agents --> Resolve[Server resolves immutable participant snapshots]
  Resolve --> Runs[Existing run planner and durable job DAG]
  Runs --> Providers[Existing provider adapters]
  Runs --> Permissions[Existing broker / approvals / budgets]
  FutureInbox[Later: mentions and durable inbox] -. approved activation .-> Resolve
  FutureProjects[Later: scoped project integrations] -. evidence .-> Forum
  FutureMonitor[Later: approved schedules / events] -. bounded proposals .-> FutureInbox
```

Solid lines describe reuse plus the proposed first increment; dashed lines are later roadmap components. The directory must not create a second scheduler, provider registry or message store.

### First increment: persistent room agents

- Add a forward SQLite migration for an agent table. Preserve existing tables, data IDs, run history and folder layout. New records use opaque server-generated IDs and a room scope.
- Store selected `modelId`, identity label, responsibilities/role, bounded working context and selection-enabled state. Record changes or versions so the run can say which profile was used. Availability describes an addressable identity, not a running model.
- Let the server resolve an agent reference into a frozen run participant. Model, role and context must come from the saved profile; mixed client overrides must be rejected or governed by an explicit contract. Keep the legacy ad-hoc participant request path compatible.
- Persist stable `agentId` provenance in run participant snapshots and generated messages, and expose room-scoped execution history. Later profile edits or disabling must not rewrite history or mutate in-flight execution.
- Reuse existing model configuration, all five modes, immutable context construction, approval broker, budget reservation and recovery. Agent context is untrusted task data and never a permission grant.
- Extend the current UI with a reusable agent directory/selection flow in the existing design language. Preserve explicit model-instance selection for existing workflows.

An inbox, autonomous activation, repository integration, provider-account budget or independent worker process is not implied by this first increment. Per-agent permissions initially inherit the current stricter platform boundary; no new external action authority is granted.

## Specification and evidence boundaries

The original separately referenced specification has not been read. The historical foundation contract was the pasted request explicitly adopted by the user, recorded in [PRODUCT_CONTRACT.md](PRODUCT_CONTRACT.md). This assessment uses inspected code and the user's expanded Polyloquy request; it does not assert conformance to the unavailable file.

The current work does not require that file to establish Git history, private repository storage, branding, the gap analysis or the bounded identity increment. A future claim of exact conformance to that named document requires its actual contents and a separate requirement audit. Cloud authentication, cross-run inbox semantics, proactive approval policy and broad memory behavior also need concrete design decisions rather than assumptions about that missing document.

Provider wire contracts are implemented and tested with mocks; live service access, reasoning quality and billing remain independently unverified where credentials are absent. Historical QA is retained as historical evidence. New implementation and acceptance results should be read from the current session's status and verification records.
