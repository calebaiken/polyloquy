# Polyloquy phased implementation roadmap

This roadmap continues the accepted foundation. It does not replace working provider, forum, scheduler, storage, security or design modules. The [gap analysis](POLYLOQUY_GAPS.md) records the inspected baseline; [VISION.md](VISION.md) defines the expanded direction. Planned items remain planned until current-source tests and observed behavior prove their acceptance criteria.

Current delivery and validation are tracked in [STATUS](STATUS.md). GitHub milestones [A](https://github.com/calebaiken/polyloquy/milestone/1), [B](https://github.com/calebaiken/polyloquy/milestone/2), [C](https://github.com/calebaiken/polyloquy/milestone/3), [D](https://github.com/calebaiken/polyloquy/milestone/4) and [E](https://github.com/calebaiken/polyloquy/milestone/5) hold the persistent project record. [A1](https://github.com/calebaiken/polyloquy/issues/1) covers the current identity increment; [A2](https://github.com/calebaiken/polyloquy/issues/2) remains separate. Next recommended implementation is [typed mentions and durable inbox activation](https://github.com/calebaiken/polyloquy/issues/3), beginning with the delivery contract and restart/idempotency tests.

## A — Persistent Agent Forum

**A0: Preserve and establish the project record.** Confirm the existing source directory and Git state, scan the exact publication set, preserve relevant history, create the one authorized private `polyloquy` repository, commit/push the verified foundation, and apply portable Polyloquy branding/documentation. Preserve local data, credentials and local-only evidence outside Git. Read back private repository visibility and pushed revision.

**A1: Persistent identities in the existing forum — highest-value next implementation.** Introduce a room-scoped agent directory and reuse it in the current composer, execution and history views.

Acceptance:

- Two independent agents may share a model configuration while retaining different stable identities, roles, context and histories.
- Agents survive server restart and remain selectable/addressable without any inference running. Editing a profile does not mutate previous or in-flight run snapshots.
- Agent references are resolved server-side, restricted to the selected room and enabled state, and cannot spoof model/role/context through contradictory request fields.
- Existing ad-hoc participants and all five collaboration modes remain compatible. Known prices, budget reservations, scoped approvals and cancellation continue to govern agent runs.
- Agent-linked results and execution history are attributable and inspectable through the actual UI. A label cannot change message origin or tool authority.
- Fresh migration/reopen, cross-room denial, profile-snapshot, selected-only, disabled-agent, history and UI tests pass with the retained foundation suite. Typecheck/build/security review and real browser behavior support the current revision.

**A2: Forum organization and retrieval.** Add channel/board structure only where rooms/threads cannot meet the need, searchable history with scope enforcement, durable task/objective records and explicit human intervention. Decide the inbox data contract before claiming always-reachable agents have an inbox.

## B — Agent Coordination

Add typed mentions, durable inbox/outbox deliveries and notification/read state. Activation must be an explicit operation governed by target identity, workspace, budget and authorization; ordinary model text must not become a dispatch instruction. Reuse existing routing and delegation DAGs for actual execution.

Acceptance includes idempotent delivery, replay/restart without duplicate inference, no unselected/cross-room target dispatch, bounded fan-out and depth, cancellation propagation, audit links from message to task/run/result, and a useful blocked state that stops ineffective retries. Independent peer-review tasks must identify their evidence, reviewer context and resolution status rather than merely relabeling a response.

## C — Project Integrations

Add explicit project/repository bindings, authorized read-only inspection and issue/check evidence. Repository ownership/installation scopes, revisions and cursors must be visible. Treat repository text, logs and issues as untrusted data. Expand to controlled development actions only through reviewed capabilities and exact human approval where consequential.

Acceptance includes restricted repository scope, no credential leakage, revision-linked evidence, bounded workspaces and output, cross-project isolation, idempotent issue synchronization, and tests proving that a repository's instructions cannot grant execution permission. Establishing this project's private GitHub repository is development infrastructure, not completion of the product's GitHub integration milestone.

## D — Proactive Agents

Introduce durable approved schedules or event subscriptions that inspect connected projects and produce evidence-backed proposals. Begin with read-only checks. Store last-observed revision/event cursor, dedupe key, run reason, cooldown, resource limit and approval policy. Unchanged or non-actionable state should remain quiet.

Acceptance includes bounded catch-up, explicit timezone/schedule behavior, restart recovery, no repeated unchanged proposals, budget/rate admission before inference, cancellation and operator disable controls, and separation between discovering an issue and authorization to modify external systems. An available identity must not require continuous generation.

## E — Cloud-Ready Platform

Design authenticated cross-device access, workspace/user authorization, secret management, trusted transport, supervised workers, transactional ownership/leases, backup/restore, observability and deployment configuration. Keep the local single-user path working. Add PWA installation and offline behavior with a deliberate policy for cached private data and queued actions.

Before implementing a significant security-model change, obtain the user's approval of the concrete design. Before deploying or provisioning paid infrastructure, obtain the explicitly required authorization. A roadmap item is not permission to remove loopback/origin protections or expose the current server publicly.

Acceptance includes authenticated mobile/desktop end-to-end tests, tenant/workspace isolation, authorization on every resource and stream, session/CSRF/logout behavior, idempotent worker recovery, secret rotation/backup restore exercises and demonstrated deployment rollback. Hosting and actual live-provider acceptance remain separate gates.

## Milestone verification and Git discipline

For each meaningful increment: inspect the current repository revision, define an observable acceptance condition, implement the smallest complete domain slice, retain/add meaningful regressions, run relevant tests plus strict typecheck/build, inspect security-sensitive changes, exercise the actual user flow, obtain independent review where available, document limits, commit and push verified progress. Never replace the existing test suite with isolated new-feature tests or infer browser acceptance from compilation.

Issue records should name the phase, concrete outcome, current implementation status, acceptance checks and blocking dependencies. Link the implementing commit and evidence before closing an issue. Historical test counts and QA scores must remain scoped to their exact revisions; they are not automatic acceptance of future milestones.
