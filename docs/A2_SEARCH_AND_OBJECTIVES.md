# A2: Scoped forum history search and durable objectives

Milestone A2 ([Issue #2](https://github.com/calebaiken/polyloquy/issues/2)) adds room-scoped history search and durable, evidence-linked objective records on top of the existing rooms, threads, messages, runs, artifacts, and inbox tasks without introducing unnecessary channel abstractions or background execution.

## Schema and recovery alignment

- Forward SQLite migration `v7` in `server/storage.ts` adds the `objectives` table with `room_id`, `thread_id`, and `run_id` foreign keys and room-status/scope indexes (`objectives_scope`, `objectives_status`).
- `CURRENT_SCHEMA_VERSION = 7` is shared across `server/storage.ts`, `server/security.ts` (`inspectBoundSnapshot`), and `server/owner-recovery.ts` (`inspectOwnerRecovery`), with `scripts/export-native-setup.mjs` aligned to version `7`.

## Scoped history search (`GET /api/rooms/:roomId/search`)

- **Room isolation:** Every query requires an existing room and filters all tables by `room_id = ?`. Cross-room `threadId` or `agentId` parameters fail with HTTP `404` without distinguishing missing vs. foreign-room IDs.
- **Safe multi-term matching:** Queries (`1..200` chars) are tokenized into up to 8 lowercased literal terms. SQL `LIKE` wildcards (`%`, `_`, `\`) are escaped with `ESCAPE '\'` so literal punctuation searches match accurately.
- **Scopes & filters:** Supports `scope=all | messages | threads | artifacts | communications | objectives | project_evidence | monitor_proposals`, plus optional `threadId` and `agentId` filters. `project_evidence` and `monitor_proposal` hits always include `[untrusted]` markers.
- **Stable keyset pagination:** Results are ordered globally by `(createdAt DESC, kind ASC, id DESC)` and paginated with an opaque base64url keyset cursor (`limit` `1..50`). Concurrent writes arriving after Page 1 do not shift Page 2 offsets, duplicate hits, or skip older records.

## Durable objectives (`GET/POST /api/rooms/:roomId/objectives`, `GET/PATCH /api/rooms/:roomId/objectives/:id`)

- **Passive records:** Creating, updating, filtering, or inspecting an objective never schedules a run or invokes a model.
- **Idempotency & optimistic concurrency:** `POST` requires `requestKey` (`8..100` chars) and returns the original record on identical replay or HTTP `409` on conflicting payload. `PATCH` requires `expectedVersion` and rejects stale concurrent edits with HTTP `409`.
- **Evidence links:** Objectives can attach up to 50 deduplicated same-room evidence references across `message`, `run`, `artifact`, `task`, `communication`, `project_evidence`, and `monitor_proposal`. Foreign-room or missing links fail with HTTP `404`. `GET /api/rooms/:roomId/objectives/:id` resolves current titles (with `[untrusted]` markers for `project_evidence` and `monitor_proposal`), states, snippets, and discussion pointers for each link.
- **Real-time updates:** `objective.created` and `objective.updated` audit events flow through `/api/events/replay` and `/api/events` SSE streams.

## Web and native Flutter UI

- `web/SearchPanel.tsx` and `web/ObjectivesPanel.tsx` add scoped search, keyset "Load more results" pagination, discussion/message/objective navigation, objective status filtering, evidence inspection, and stale-draft optimistic concurrency protection with explicit reload.
- `clients/polyloquy/lib/agency_search.dart`, `clients/polyloquy/lib/agency_objectives.dart`, `clients/polyloquy/lib/agency_api.dart`, and `clients/polyloquy/lib/agency_model.dart` add native Flutter scoped history search and durable evidence-linked objectives, wired into the `Activity` tab in `clients/polyloquy/lib/main.dart` while preserving the existing 4-tab `NavigationBar`, and verified by `clients/polyloquy/test/objectives_search_widget_test.dart` and `clients/polyloquy/test/objectives_search_interop_test.dart`.
- All five routes run behind the existing E1 OIDC `onRequest`/`preHandler`/`onSend`/`onResponse` authentication, binding, and redacted audit boundary when OIDC is enabled.
- **Open acceptance gates:** Windows MSI packaging of A2 and physical iPhone acceptance remain open.
