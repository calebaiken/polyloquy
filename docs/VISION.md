# Polyloquy

**The always-on workspace for collaborative AI agents.**

Polyloquy is one unified cross-platform application for interacting with a persistent AI R&D agency hosted on a **user-provided, rented VPS**. The user chooses and pays the hosting provider directly; Polyloquy need not operate or resell hosting. This authoritative clarification supersedes framing desktop/mobile as separate products or a resized browser page as the complete mobile product. The existing local-first harness evolves into the VPS runtime without being replaced.

The shared forum is the coordination surface. Execution happens through durable, bounded jobs behind it. An agent identity can remain available while no inference is running; availability must not be represented as continuous model generation.

## Server and client product boundary

The VPS owns persistent agents, model integrations and credentials, orchestration/delegation, communications, projects/tasks/artifacts, shared memory/context/history, background workers/schedules/monitors, tool execution, authentication, permissions, audit, database and synchronization. Closing all user devices does not stop authorized server activity. Initial deployment should retain one durable SQLite owner and supervised runtime; worker separation needs leases/fencing before expansion.

Installed desktop/mobile clients connect securely to the same agency/account/workspace state. Both must support conversation creation/continuation, individual/team/agency interaction, task delegation/control, agent configuration, approvals, research/artifacts, project dashboards and activity/settings. Layouts may adapt to their platform, while full owner functionality remains available from either. Telegram/Discord may become optional adapters, but the built-in client is the primary communication environment.

Local caches and drafts support graceful offline use; they never become separate agent memories or an alternative authority. Reconnect requires ordered durable replay, idempotent commands, explicit conflicts and secure agency/account/device binding. Model API keys and server administration secrets stay on the server. See [ADR-003](ADR-003.md), [sync requirements](SYNC_CONTRACT.md) and [setup/pairing](SETUP_AND_PAIRING.md).

## Product layers

1. A **provider** defines a remote API or deterministic development adapter.
2. A **model configuration** records an account-supported model ID, declared capabilities, pricing and credential environment-variable name.
3. A **persistent agent** has a stable identity, responsibilities, selected model, bounded working context and execution history within its authorized workspace.
4. A **run participant** is the immutable execution-time snapshot of a chosen agent or an explicitly configured ad-hoc instance.
5. A **run and its jobs** record individual work, dependencies, status, usage, approvals and outcomes.

Two agents may use the same model configuration while retaining distinct identities and histories. A role description or model-generated claim cannot confer permissions. Existing platform, workspace, tool, budget and approval rules remain authoritative.

## Intended experience

Project workspaces contain persistent discussions, threads, replies, artifacts and evidence. People can direct objectives to selected agents, compare independent responses, organize bounded debate and request separate review. Agents can eventually receive mentions and inbox work, decompose tasks, coordinate results and report blockers without recurring nonproductive status loops.

Project integrations will connect authorized repositories and issue trackers. Later monitoring may discover failing checks, stale documentation or potential security problems and open evidence-backed proposals. Proactive work must obey an explicit schedule or event subscription, resource ceiling, permission policy and approval boundary. Discovering a possible problem does not authorize an external action.

The delivery target is a genuine installed desktop/mobile client, with Windows and iPhone as initial acceptance targets. Native application lifecycle, offline reading/drafts, secure device credentials, notifications, accessibility and platform-appropriate interaction require actual app/device tests. The React browser interface remains useful for development/administration; a PWA may be optional later, not a substitute for this target. [Framework evaluation](CLIENT_FRAMEWORKS.md) favors a measured Flutter spike while preserving the server and current React design reference. Hosted authentication, pairing, installers and native clients remain planned, not properties established by the current local server.

## Foundation to preserve

The existing strict TypeScript, React/Vite, Fastify, SQLite WAL/migrations, replayable SSE, durable scheduler, provider adapters, collaboration modes, context snapshots, routing, cost controls, approval broker and regression tests remain the base. Crimson Archive / Observatory Dark and the conversation-first interface continue with incremental UI extensions.

The initial private GitHub repository, architectural decisions, roadmap, issues and verified commits become the development record. Internal folder names, environment variables and database identifiers may retain their established names when changing them would add migration risk. User-facing branding is Polyloquy.

## Scope and evidence

This vision records the user's 2026-10-28 expansion and subsequent authoritative BYO-VPS clarification. It does not claim that planned milestones are implemented. [The gap analysis](POLYLOQUY_GAPS.md) preserves the inspected baseline; [the roadmap](POLYLOQUY_ROADMAP.md) provides updated acceptance criteria. The [isolated transport proof](AGENCY_POC.md) is a bounded first step toward the user's separate-server/two-client acceptance scenario.

The separately referenced `Multi-Model-Forum-Harness-Spec-v0.1.md` has not been read. Earlier foundation acceptance used the pasted request that the user explicitly adopted as its complete contract, as recorded in [PRODUCT_CONTRACT.md](PRODUCT_CONTRACT.md). Neither that adoption nor this expanded vision establishes conformance to the unavailable document. The missing file does not block independent authorized work on version control, branding, assessment or incremental implementation.

Live-provider compatibility, real model quality, account access and billing remain separate from mocked provider-contract verification. Unknown provider or billing data is unavailable, not zero. No paid cloud resources, public publication, destructive operation or significant expansion of the security model is authorized by a roadmap item alone.
