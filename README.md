# Polyloquy

**Your AI R&D agency, always online.**

Polyloquy is being built as **one unified desktop/mobile application connected to a persistent AI R&D agency on a user-provided VPS**. The user chooses and pays the hosting provider directly. The VPS owns agency state and authorized execution; closing every client must not stop its work. Polyloquy's integrated discussions and agency controls are the primary interface, with no required Telegram/Discord dependency.

The existing local-first harness is the preserved server/runtime foundation: provider adapters, bounded scheduler, SQLite history, persistent agent identities, approvals and budgets. The current React **Crimson Archive / Observatory Dark** interface remains a development/admin interface and design reference. Today's server runs locally and keeps its loopback security boundary; authenticated remote access and installed native clients are not yet delivered. The executable isolated transport proof checks server/client independence with mocks, not actual native-device acceptance.

The private development repository is [calebaiken/polyloquy](https://github.com/calebaiken/polyloquy). See [current status](docs/STATUS.md), [expanded vision](docs/VISION.md), [architecture and gaps](docs/POLYLOQUY_GAPS.md), and [A–E roadmap](docs/POLYLOQUY_ROADMAP.md). Historical design reports and local-only evidence remain distinct from current verification.

The clarified architecture is in [ADR-003](docs/ADR-003.md), with [shared-state synchronization](docs/SYNC_CONTRACT.md), [setup/device pairing](docs/SETUP_AND_PAIRING.md), [native framework evaluation](docs/CLIENT_FRAMEWORKS.md) and the [separate-runtime proof](docs/AGENCY_POC.md). The [private-cloud alpha record](docs/ALPHA_PROGRESS.md) tracks the ongoing goal. [E1's concrete security design](docs/ALPHA_SECURITY_DESIGN.md) has [owner approval for local implementation/testing](docs/E1_APPROVAL.md). Its backend and [native authentication component](docs/NATIVE_AUTH.md) are implementation increments; operational remote security and installed-device acceptance remain open. Flutter is the leading native-client candidate; the React admin interface remains available.

## Launch on Windows

Requires Node **24.13 or later in the 24.x line** and npm. Verified host runtime: Node 24.17.0. `node:sqlite` may print Node's experimental warning; the application does not suppress it.

```powershell
cd polyloquy
$env:NODE_OPTIONS='--max-old-space-size=384'
npm ci --prefer-offline --no-audit --no-fund
npm run build
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). One backend process serves the production frontend and APIs. Create a room and thread, add two mock model instances, and send a panel run. No separate database or queue service is required. Stop with Ctrl+C. Re-launching uses the same `data/forum.sqlite` file.

For a fresh checkout, clone the private repository first with `git clone https://github.com/calebaiken/polyloquy.git`. In the existing installation, keep the current `forum-harness` folder and run the commands there; no second checkout or data migration is required. The internal package name, environment variables and database path are retained for compatibility.

## Persistent agent identities

Open **Agent directory** in a room to create a reusable agent with a configured model, name, role, responsibilities and working context. Two independent profiles can use the same model. Add saved agents in the composer, then submit a run using any existing conversation mode. Ad-hoc model instances remain available.

The server resolves each agent reference, verifies its room and enabled state, and freezes the current profile/version into the run. Edits and disabling affect new selections; previous and in-flight executions keep their original identity, model and context. History remains available for disabled agents. Each saved identity may participate once in one run; use separate profiles for independent identities.

Profiles inherit the existing room/tool approval boundary and grant no additional permissions. [Durable inboxes and typed communication](docs/AGENT_COMMUNICATION.md) now support passive delivery, explicit mock-task activation and linked asynchronous results through **Agent communication** below the composer. Generated mentions never activate agents. Scheduling/proactive monitoring and live-provider inbox activation remain separate work. Agent context is untrusted task data and participates in the existing context and budget admission checks. Do not use it to store API credentials. History returns at most 50 runs/500 agent messages with a truncation label; scalable SQL pagination/search remains planned.

Development uses `npm run dev` and, in a second terminal, `npm run dev:ui`; open [http://127.0.0.1:5173](http://127.0.0.1:5173). Production mode uses less memory. `FORUM_PORT` changes the backend port. `FORUM_DATA_DIR` sets the data directory before startup; use a local disk, not a network/cloud-synchronized SQLite file.

## Verify

```powershell
npm run typecheck
npm test
npm run build
npm audit
npm run verify:agency
```

The test suite uses temporary databases and mocked contracts, never paid provider calls. See [implementation log](docs/IMPLEMENTATION_LOG.md), [current roadmap](docs/POLYLOQUY_ROADMAP.md), [API](docs/API.md) and [test plan](docs/TEST_PLAN.md) for current evidence and remaining gates. A successful compilation alone does not establish application acceptance. On Windows, the filesystem security test must be allowed to create its temporary hardlink/junction fixtures; a sandbox permission failure is an incomplete check, not a reason to skip it.

## Credentials and models

Default models are deterministic mocks. To enable a remote provider, set its API key in the **backend terminal environment** before startup (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`). No credentials are entered in the UI, committed, logged, or sent to the browser. Subscription login sessions in Codex/ChatGPT/Claude are not borrowed as API credentials. Do not copy session tokens into the harness.

Configure exact provider model IDs, supported capabilities, reasoning options and current prices in Model registry. OpenAI labels such as Astra, Sol, Terra and Luna can be configured with the IDs your API account actually supports. Model discovery lists account-accessible IDs where supported; it does not invent prices or infer undocumented capabilities. Unknown prices block scheduling. A credential environment-variable name can be configured for a model; it must be an uppercase name ending in API_KEY or TOKEN. Adapters send it only to the selected provider's fixed official endpoint.

## Execution behavior

- Panel and manual modes invoke selected instances once. Manual selection overrides routing preferences. Instances of the same model have separate server-assigned provenance.
- Roundtable has barrier-separated bounded rounds. Debate adds evidence-focused opposing roles and a verdict.
- Delegation supports selected subleads up to the configured task-depth ceiling (1 by default, at most 3). Each lead emits validated assignments; `delegate:true` requests a bounded sublead. Self/ancestor targets are rejected. A parent synthesizes only after each child subtree has synthesized. All levels share the same run budget, invocation and concurrency limits.
- Automatic routing chooses from enabled models using declared capability, tier, cost, latency and quality metadata. High-risk/verification routes require a separate reviewer. In panel/manual automatic verification, that reviewer receives the primary result as a dependent verification job. Delegation lead/workers are selected manually.
- Pause allows an already-running invocation to finish but stops new scheduling. Cancel aborts active fetches and prevents future jobs. Hard timeouts settle the job even if an adapter fails to honor cancellation.
- Reservations conservatively use UTF-8 byte estimates plus the output ceiling and configured prices. Returned usage replaces estimates when available. Missing usage and uncertain crash attempts retain a charged estimate. Local ceilings cannot reverse provider-side charges or guarantee a provider reports billing identically.
- Retryable provider errors retry within the configured ceiling; missing credentials, denied actions and invalid delegation are never bypassed. Final failures stop dependent jobs and expose an inspectable blocker. Escalation is human review and a new explicitly configured run; the engine never silently adds a more expensive provider.
- Restart marks in-flight work interrupted and preserves history/partial output/uncertain usage. Resume is explicit, because the original remote call may already have executed.

## Tool boundary

Only `workspace.read_file`, `workspace.write_file` and `artifact.create` are registered. All require human approval of exact arguments and digest. Files are confined to `data/workspaces/<room-id>/`; absolute paths, traversal, Windows devices, symbolic links/junctions and hardlinks are rejected. No arbitrary shell, browser, outbound HTTP, payments, Git push or deployment tool is installed. An interrupted approved filesystem operation is marked uncertain and will not be automatically repeated. Inspect files before creating a new request.

The app is intended for a single local operating-system user. It binds loopback and rejects foreign Host/Origin and cross-site requests. It does not provide Internet-facing multi-user authentication; do not expose it through a public tunnel. Its data directory inherits your operating-system account's storage protections and is not encrypted by the application.

## Project structure

- `shared/types.ts`: provider-neutral contracts and forum entities.
- `server/storage.ts`: WAL database, migrations, immutable snapshots and durable events.
- `server/registry.ts`: model configuration and deterministic routing.
- `server/agents.ts`: room-scoped versioned profiles, server-owned participant resolution and agent history.
- `server/orchestration.ts`: plans, durable jobs, bounded execution and accounting.
- `server/providers/`: mock and native provider adapters.
- `server/tools.ts`: centralized scoped tool permissions and exact-action approvals.
- `server/app.ts`: validated API, local-origin protection and SSE replay.
- `web/`: plain accessible React components; see [frontend structure](docs/FRONTEND.md).
- `tests/`: deterministic foundation, security and provider contract coverage.

Further visual direction remains collaborative. The existing design is preserved during this product expansion. Private Git pushes are now explicitly authorized; public publication, paid infrastructure, deployment, destructive operations and significant security-model changes still require the user's approval.

Raw local screenshots/logs and runtime conversations are excluded from Git. Historical reports may reference those local files; a fresh clone includes portable documentation and reproducible tests. The original separately named specification has not been read. The adopted pasted foundation contract and the expanded Polyloquy vision do not establish conformance to that unavailable document.
