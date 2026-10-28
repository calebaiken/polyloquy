# FRONTEND DESIGN HANDOFF — AWAITING CALEB

> Historical foundation report. Caleb subsequently requested a Crimson Archive design pass and selected the balanced workspace. Current design work and its separate verification are recorded in [docs/design/README.md](docs/design/README.md).

The technical foundation is complete against the pasted request you explicitly adopted as the complete specification. The local application is ready for collaborative frontend design. Substantial styling, branding and aesthetic decisions have stopped at this handoff.

## Implemented and verified

- Integrated strict TypeScript, React/Vite, Fastify/Zod and SQLite WAL application, with migrations, persistent rooms/threads/instances/messages, immutable context snapshots, artifacts, usage records and replayable SSE.
- Deterministic durable scheduler with panel, roundtable, debate, manual and structured delegation. Selected subleads work through task-depth 3; each parent waits for child synthesis. Reply links, provenance, task instructions and job lineage remain inspectable.
- Configurable OpenAI Responses, Anthropic Messages, Gemini and deterministic mock adapters. Model IDs, account access, capabilities, reasoning controls, context limits and prices are explicit configuration. No assumed Astra/Sol/Terra/Luna API availability is embedded.
- Cost/capability/latency/quality/risk routing, separate reviewers, manual override, reservations and uncertain-usage accounting; bounded invocation/concurrency/round/depth limits, retries/timeouts, repetition stopping, pause/cancel and explicit restart recovery.
- Backend-only credentials, validated local APIs, scoped tools and exact-action human approval. Blocked/failed/cancelled runs close pending actions without executing them; restart repairs old stranded terminal work.
- A functional accessible scaffold for room/thread navigation, model instances, prompts/images, modes, simultaneous streamed responses, discussions, jobs, run controls, spending, approvals and artifacts.

## Verification and remaining limits

The final combined run passed **66/66 tests, with 0 failures,0 skips and 0 cancellations**. Strict whole-project typechecking, frontend production build and backend compilation passed. Dependency audit reported **0 vulnerabilities**, including development dependencies. All 40 source/config/test hashes matched the receipt. The independent **whole-foundation review scored 9.0/10**, with no unresolved P1/P2 finding. See [acceptance audit](docs/ACCEPTANCE.md), [independent review](docs/verification/independent-foundation-review.md) and [raw test results](docs/verification/tests.log).

Real browser checks used the compiled frontend and actual Fastify/SQLite/SSE backend, with deterministic mocks. They demonstrated two selected streamed responses, bounded roundtable, delegation, exact approval/artifact opening, pause/resume/cancel, retained history, room isolation and desktop/mobile behavior. Final refresh confirmed 7 completed depth 3 jobs and a zero-budget run whose pending approval became denied with an explicit not-executed reason. Job-table scrolling stays inside a labelled focusable region on 390px screens. Test-DOM integration and rendered browser acceptance are recorded separately.

**Live OpenAI, Anthropic and Gemini verification remains pending:** all 3 standard backend API keys were absent at the final check. Mocked HTTP contracts passed; they do not establish live access, model quality, image understanding, current provider compatibility or billing accuracy. The adopted request expressly permits this pending status. No API credits were spent on verification.

The foundation targets one local OS user and one database owner. It has no public multi-user authentication and stores local data under the OS account's protections. Tools are limited to approved room-confined file reads/writes and text artifacts; arbitrary shell/browser/network/push/deploy tools are unavailable. Unknown prices block scheduling; uncertain calls retain conservative estimates. Exhausted retries escalate to human inspection and a newly configured run. Model discovery lists IDs from the first page without inventing capabilities/prices. Broader authentication flows and subscription-session reuse are outside the adapters.

Visual identity, branding, refined layouts, typography, color, animation and product-specific component styling remain intentionally incomplete for our collaboration. This acceptance is for the technical foundation; it is not a live-provider, hosted-release or commercial-readiness claim.

## Launch locally

Use Node **24.13 or later in 24.x** and npm (verified here on 24.17.0). From PowerShell:

```powershell
cd '<local-checkout>'
$env:NODE_OPTIONS='--max-old-space-size=384'
npm ci --prefer-offline --no-audit --no-fund
npm run build
npm start
```

Open [the local forum](http://127.0.0.1:4317). One server serves the frontend and API. Create a room and thread, add two mock instances, choose panel, and send a prompt. No key or external database is needed. Stop with Ctrl+C; restart preserves data/forum.sqlite. Node may show its experimental SQLite warning.

The current preview uses separate work/browser-qa-data storage and already contains verification threads. Its server must stop before a normal launch on the same port. FORUM_PORT and FORUM_DATA_DIR can select another local port/data directory. Keep SQLite on a local disk. For development, run npm run dev and npm run dev:ui in separate terminals, then open http://127.0.0.1:5173. Full details and credential/model setup are in [README](README.md) and [provider guide](docs/PROVIDERS.md).

## Frontend structure for customization

| File | Responsibility and design surface |
|---|---|
| web/App.tsx | Application composition, selection and feedback |
| web/Sidebar.tsx | Room/thread navigation and creation |
| web/Composer.tsx | Participant instances, modes, reasoning, routing, image input and execution limits |
| web/Conversation.tsx | Simultaneous response cards, threaded replies, references and provenance |
| web/RunInspector.tsx | Run/job lineage, states, controls, usage, approvals and artifact results |
| web/ModelRegistry.tsx | Model/provider configuration and metadata |
| web/RoutingPanel.tsx | Route policy editing and previews |
| web/ToolsPanel.tsx | Scoped exact-action requests |
| web/RoomContext.tsx | Project context editor |
| web/useForum.ts and web/api.ts | Authoritative state, room-scoped stream/reconnect and JSON transport |
| web/style.css | Basic layout, spacing, focus and responsive rules |

See [component and accessibility notes](docs/FRONTEND.md). Credentials and execution authority remain in the backend while the interface evolves.

## Screenshots and preview

[Open the running local preview](http://127.0.0.1:4317). It remains available while the task-owned preview process is running.

![Current simultaneous response cards](docs/verification/forum-preview.jpg)

Additional saved views: [nested job table](docs/verification/nested-preview.jpg), [artifact and execution view](docs/verification/desktop-preview.jpg), [mobile scaffold](docs/verification/mobile-preview.jpg) and [terminal approval check](docs/verification/terminal-approval-preview.jpg). The first and nested views were refreshed after the final build; earlier observation times remain in their browser receipts.

## Decisions for our next design session

1. Choose the main information density: research reading space, concurrent model comparison, and how much execution detail stays open.
2. Decide how responses, threaded replies and delegation trees relate visually, including comparison columns versus a unified discussion.
3. Set room/thread navigation and persistent project-context placement, with mobile priorities.
4. Define the visual hierarchy of active work, blockers, budget estimates, human approvals and artifacts.
5. Choose typography, colors, spacing, identity and component patterns together, then validate keyboard/accessibility behavior in the chosen layout.

Crimson Workbench is registered for this application source folder in **Build** mode. Existing theme/focus/module/cache preferences were preserved; [the mode receipt](docs/verification/crimson-mode.json) includes rollback. No Crimson jobs or paid model calls were started.

No push, deployment or publication occurred. No new frontend design Goal was created. Autonomous implementation stops here and awaits Caleb's review and design direction.
