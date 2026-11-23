# Milestone C: Authorized read-only project and GitHub bindings

Milestone C ([Issue #4](https://github.com/calebaiken/polyloquy/issues/4)) adds room-scoped, strictly read-only bindings to approved local Git repositories and GitHub repositories, importing revision-linked commit, issue, check-run, and bounded file evidence as explicitly untrusted data without triggering execution or exposing credentials.

## Schema v8 and domain model

- Forward SQLite migration `v8` in `server/storage.ts` adds `project_bindings` and `project_evidence` with room-scoped indexes (`project_bindings_scope`, `project_evidence_scope`) and uniqueness constraints preventing duplicate `(room_id, kind, canonicalTarget)` bindings or `(room_id, bindingId, externalKey)` evidence records.
- `CURRENT_SCHEMA_VERSION = 8` is shared across `server/storage.ts`, `server/security.ts`, `server/owner-recovery.ts`, and `scripts/export-native-setup.mjs`.

## Read-only backend (`server/projects.ts`)

- **Approved scope enforcement:**
  - `local_git`: canonicalizes paths with `realpathSync.native` against `approvedRoots` (default `[resolve(workspaceRoot, 'projects')]`, configurable via `FORUM_APPROVED_PROJECT_ROOTS`), rejecting missing paths, unapproved roots, and symlink escapes with HTTP `403`. Runs fixed-argv `git` subprocesses (`shell: false`, `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`, `core.fsmonitor=false`, empty `core.hooksPath`, `protocol.ext.allow=never`).
  - `github`: enforces `owner/repo` syntax, optional `allowedGitHubOwners` allowlist (`FORUM_ALLOWED_GITHUB_OWNERS`, HTTP `403` outside allowlist), HTTPS base origin validation (with test-only loopback opt-in), `GET`-only requests (`redirect: 'error'`, bounded 512 KiB JSON / 16 KiB file excerpt limits), and env-var-only optional token lookup (`credentialEnv` rejects raw token prefixes; secrets are never persisted in SQLite, API payloads, error strings, or audit events).
- **Untrusted-data isolation:** Synced text strips NUL and Unicode bidi override controls (`\u202A-\u202E`, `\u2066-\u2069`, `\u200E`, `\u200F`), tags all evidence with `untrustedData: true`, and never starts runs, creates tool approvals, dispatches inbox tasks, or grants filesystem permissions.
- **Idempotency & concurrency:** `POST /api/rooms/:roomId/projects` is idempotent on `requestKey`; `PATCH /api/rooms/:roomId/projects/:id` enforces `expectedVersion` optimistic concurrency (`409`); `POST /api/rooms/:roomId/projects/:id/sync` hashes normalized content to keep unchanged evidence IDs stable (`created`/`updated`/`unchanged` counts) and caps stored evidence per binding (`maxEvidencePerBinding`).

## API routes and A2 integration

- `GET /api/rooms/:roomId/projects` — list bindings in the selected room.
- `POST /api/rooms/:roomId/projects` — create a read-only `local_git` or `github` binding (`201`).
- `PATCH /api/rooms/:roomId/projects/:id` — versioned update (`label`, `allowedRefs`, `state`).
- `GET /api/rooms/:roomId/projects/:id/evidence` — list imported evidence filtered by `kind` or `revision`.
- `POST /api/rooms/:roomId/projects/:id/sync` — read-only sync of commit SHA, metadata, issues/checks, or optional bounded local paths (`409` when disabled).
- `POST /api/rooms/:roomId/projects/:id/file` — bounded 16 KiB UTF-8 file excerpt read at the resolved revision (`404` if missing, `400` on traversal or binary NUL bytes).
- `GET /api/state` includes room-scoped `projectBindings` and `projectEvidence`.
- Milestone A2 objectives (`server/objectives.ts`) accept `project_evidence` links, and Milestone A2 history search (`server/search.ts`) indexes `project_evidence` with `[untrusted]` markers under room isolation.

## Web and native Flutter UI

- `web/ProjectsPanel.tsx`, `web/App.tsx`, `web/ObjectivesPanel.tsx`, `web/SearchPanel.tsx`, `web/useForum.ts`, `web/api.ts`, and `web/design.css` expose read-only binding management, manual sync, bounded file inspection with explicit **Untrusted repository data — read-only** warnings, `project_evidence` objective linking, and search scoping.
- `clients/polyloquy/lib/agency_projects.dart`, `clients/polyloquy/lib/agency_api.dart`, `clients/polyloquy/lib/agency_model.dart`, `clients/polyloquy/lib/agency_search.dart`, and `clients/polyloquy/lib/agency_objectives.dart` add native Flutter read-only project bindings, manual sync, bounded file inspection with untrusted-data banners, automatic dialog retirement on scope change/disconnect, and `project_evidence` search/objective linking in the `Activity` tab (`clients/polyloquy/lib/main.dart`, preserving the 4-tab `NavigationBar`), verified by `clients/polyloquy/test/projects_widget_test.dart` and `clients/polyloquy/test/projects_interop_test.dart`.
- **Open acceptance gates:** Windows MSI packaging of Milestones A2 and C, physical iPhone acceptance, live external `api.github.com` acceptance with real tokens, and downstream Milestone D scheduled monitoring remain open gates.
