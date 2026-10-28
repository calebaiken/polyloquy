# Local Model Forum - technical foundation

A local-first multi-provider forum and bounded orchestration harness. The frontend now has a user-directed **Crimson Archive / Observatory Dark** first design pass, using the selected balanced, conversation-first layout. No API credits are used by the default deterministic mock models. See [current design notes and verification](docs/design/README.md); the original [foundation handoff](FRONTEND_DESIGN_HANDOFF.md) remains a historical acceptance record.

## Launch on Windows

Requires Node **24.13 or later in the 24.x line** and npm. Verified host runtime: Node 24.17.0. `node:sqlite` may print Node's experimental warning; the application does not suppress it.

```powershell
cd '<local-checkout>'
$env:NODE_OPTIONS='--max-old-space-size=384'
npm ci --prefer-offline --no-audit --no-fund
npm run build
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). One backend process serves the production frontend and APIs. Create a room and thread, add two mock model instances, and send a panel run. No separate database or queue service is required. Stop with Ctrl+C. Re-launching uses the same `data/forum.sqlite` file.

Development uses `npm run dev` and, in a second terminal, `npm run dev:ui`; open [http://127.0.0.1:5173](http://127.0.0.1:5173). Production mode uses less memory. `FORUM_PORT` changes the backend port. `FORUM_DATA_DIR` sets the data directory before startup; use a local disk, not a network/cloud-synchronized SQLite file.

## Verify

```powershell
npm run typecheck
npm test
npm run build
npm audit
```

The test suite uses temporary databases and mocked contracts, never paid provider calls. See [implementation log](docs/IMPLEMENTATION_LOG.md), [roadmap](docs/ROADMAP.md), [API](docs/API.md) and [test plan](docs/TEST_PLAN.md) for current evidence and remaining gates. A successful compilation alone does not establish application acceptance.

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
- `server/orchestration.ts`: plans, durable jobs, bounded execution and accounting.
- `server/providers/`: mock and native provider adapters.
- `server/tools.ts`: centralized scoped tool permissions and exact-action approvals.
- `server/app.ts`: validated API, local-origin protection and SSE replay.
- `web/`: plain accessible React components; see [frontend structure](docs/FRONTEND.md).
- `tests/`: deterministic foundation, security and provider contract coverage.

Further visual direction remains collaborative with Caleb. The current pass was explicitly requested through crimson-archive-design; no new design Goal, push, deployment or publication was created.
