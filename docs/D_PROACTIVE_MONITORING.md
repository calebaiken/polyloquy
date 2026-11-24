# Milestone D: Bounded proactive project monitoring

Milestone D ([Issue #5](https://github.com/calebaiken/polyloquy/issues/5)) adds strictly bounded, read-only, quiet-by-default proactive monitoring on top of Milestone C project bindings (`server/projects.ts`) and Milestone B passive agent Inbox delivery (`server/communications.ts`). Monitors observe approved local Git or GitHub bindings, stay silent when nothing has changed, enforce cooldown/rate/budget gates, and only emit passive proposals requiring explicit human operator approval before delivering a `work_request` to a target agent's Inbox.

## Schema v9 and domain model

- Forward SQLite migration `v9` in `server/storage.ts` adds `project_monitors` (with `project_monitors_scope` and `project_monitors_due` indexes) and `monitor_proposals` (with `monitor_proposals_scope` and unique `monitor_proposals_dedupe` index on `(room_id, monitorId, dedupeKey)`).
- `CURRENT_SCHEMA_VERSION = 9` is shared across `server/storage.ts`, `server/security.ts`, `server/owner-recovery.ts`, and `scripts/export-native-setup.mjs`.
- `shared/types.ts` defines `MonitorState`, `MonitorProposalState`, `MonitorOutcome`, `ProjectMonitor`, `MonitorProposal`, and `MonitorCheckResult`.

## Bounded monitoring backend (`server/monitors.ts`)

- **Admission & validation:** `MonitorDirectory.create` requires a room-scoped `ProjectBinding`, `Thread`, and `Agent`, validates `intervalSeconds` (`15..86400`), `cooldownSeconds` (`0..86400`), `maxProposalsPerDay` (`1..50`), `maxBudgetUsdPerDay` (`0..100`), and IANA `timezone` strings via `Intl.DateTimeFormat`, enforces `approvalPolicy: 'human_approval'`, and supports `requestKey` idempotency (`409` on parameter mismatch).
- **Quiet-by-default & deduplication:** Unchanged repository digests return `outcome: 'quiet'`, increment `consecutiveQuietChecks`, and emit zero proposals. Changes generate a deterministic `dedupeKey`, sanitize untrusted text (stripping NUL/bidi controls and setting `untrustedData: true`), and prevent duplicate proposals if the same `dedupeKey` has already been proposed, delivered, or dismissed.
- **Cooldown, daily rate cap, and 24h budget gate:** Back-to-back changes within `cooldownSeconds` return `outcome: 'cooldown'` without overwriting `lastDigest` (allowing deferred changes to surface once cooldown expires). Reaching `maxProposalsPerDay` in the trailing 24 hours returns `outcome: 'rate_limited'`; trailing 24-hour room `usage` cost meeting or exceeding `maxBudgetUsdPerDay` returns `outcome: 'budget_limited'`.
- **Single-step bounded catch-up:** Overdue monitors (`nextCheckAt <= now`) run at most one check per tick and advance `nextCheckAt` into the future (`catchUpBounded: true`), never replaying missed intervals across restarts.
- **Explicit operator gate:** Proposals never create runs, jobs, tool approvals, or communications automatically. Operators explicitly decide proposals (`deliver` sends one passive Milestone B `work_request` via `Communications.send`; `dismiss` silences that `dedupeKey`) using `expectedVersion` optimistic concurrency (`409` on stale version or repeat decision).

## API routes, Web UI, and Native Flutter UI

- `GET /api/rooms/:roomId/monitors` — list monitors in the selected room.
- `POST /api/rooms/:roomId/monitors` — create a proactive monitor (`201`).
- `PATCH /api/rooms/:roomId/monitors/:id` — versioned update (`label`, `intervalSeconds`, `cooldownSeconds`, `timezone`, `maxProposalsPerDay`, `maxBudgetUsdPerDay`, `state`: `'active' | 'paused' | 'disabled'`).
- `POST /api/rooms/:roomId/monitors/:id/check` — run one bounded monitor check immediately (`409` if monitor or underlying binding is not active).
- `GET /api/rooms/:roomId/monitor-proposals` — list proposals in the selected room.
- `POST /api/rooms/:roomId/monitor-proposals/:id/decide` — explicit operator `deliver` or `dismiss` decision (`409` on stale version or prior decision).
- `GET /api/state` and SSE live stream (`web/useForum.ts`) synchronize `projectMonitors` and `monitorProposals` (`monitor.created`, `monitor.updated`, `monitor.proposed`, `monitor.proposal_updated`).
- `web/MonitorsPanel.tsx`, `web/App.tsx`, `web/api.ts`, `web/useForum.ts`, and `web/design.css` expose monitor creation, manual checks, versioned Pause/Resume/Disable controls, and explicit **Send proposal to Inbox** / **Dismiss proposal** actions.
- `clients/polyloquy/lib/agency_monitors.dart`, `clients/polyloquy/lib/agency_api.dart`, `clients/polyloquy/lib/agency_model.dart`, and `clients/polyloquy/lib/main.dart` expose the same bounded proactive monitors, manual checks, versioned state updates, and explicit Inbox-delivery/dismissal proposal decisions natively inside the Flutter `Activity` tab (`AgencyMonitorsSection`).
- Milestone A2 objectives (`server/objectives.ts`, `web/ObjectivesPanel.tsx`, `clients/polyloquy/lib/agency_objectives.dart`) accept `monitor_proposal` evidence links, and Milestone A2 history search (`server/search.ts`, `web/SearchPanel.tsx`, `clients/polyloquy/lib/agency_search.dart`) indexes `monitor_proposals` (`scope=monitor_proposals`) with explicit `[untrusted]` markers under room/thread/agent isolation.

## Verification & open gates

- Covered on Node/React by `tests/monitors.test.ts` (quiet checks, bounded single-step catch-up across restart, commit-triggered untrusted proposals, deduplication, cooldown/rate/budget gates, explicit passive delivery vs dismissal, pause/disable state checks, `v8 -> v9` migration, and OIDC auth boundary) and `tests/monitors-ui.test.ts` (`MonitorsPanel` form submission, check outcomes, proposal decisions, and versioned Pause/Resume controls).
- Covered on native Flutter by `clients/polyloquy/test/monitors_widget_test.dart` (`AgencyMonitorsSection` creation dialog with `requestKey`, manual check notice, Inbox delivery/dismissal, versioned Pause/Resume/Disable with `409` handling, and automatic dialog retirement on scope change) and `clients/polyloquy/test/monitors_interop_test.dart` (OIDC loopback interop with real `local_git` commits, quiet checks, passive `work_request` creation, and multi-device concurrency).
- **Remaining open acceptance gates:** Long-running external `api.github.com` soak acceptance, signed production distribution, and physical iPhone acceptance remain open outside this PR.
