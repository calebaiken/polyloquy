# Foundation status — complete; awaiting Caleb's design direction

> Historical foundation acceptance. The user has since directed the first Crimson Archive visual iteration and Polyloquy's private GitHub publication/product expansion. See [current development status](STATUS.md) and [the design report](design/README.md); their evidence is separate from the foundation receipts below.

Contract: docs/USER_REQUEST.md, explicitly adopted by the user. See PRODUCT_CONTRACT.md and ACCEPTANCE.md. The technical foundation satisfies that contract, including its permitted pending-live-provider exception. The required report is ../FRONTEND_DESIGN_HANDOFF.md. Stop before substantial visual customization.

| Check | Final result | Evidence |
|---|---|---|
| Strict whole-project typecheck | PASS | verification/typecheck.log |
| Meaningful combined tests |66/66 PASS;0 fail,0 skip,0 cancel | verification/tests.log |
| Frontend/backend production builds | PASS | verification/frontend-build.log, backend-build.log |
| Dependency audit, including dev dependencies |0 reported vulnerabilities | verification/audit.log |
| Current source identity |40 SHA-256 entries;0 mismatches | verification/summary.json, final-audit.json |
| Actual production browser | Required workflows, streaming/control/persistence/isolation; depth 3 and terminal approvals refreshed | verification/browser.json, browser-nested.json, browser-nested-ui.json, browser-terminal-approval.json |
| Independent whole-foundation review |9.0/10; no unresolved P1/P2 finding | verification/independent-foundation-review.md |
| Live provider calls | PENDING;3 standard API keys absent | verification/credential-presence.json |
| Crimson Workbench | Application root registered; Build mode read back | verification/crimson-mode.json |

The66 cases comprise9 foundation/API/workflow cases,1 owned-process crash,1 actual-backend React integration,21 provider contracts,15 security cases,2 HTTP/SSE/tool cases,11 nested-delegation cases,2 transaction/accounting recovery regressions and 4 terminal-approval regressions. Read raw tests.log for exact names and outcomes.

Strict TS, React/Vite, Fastify/Zod, SQLite WAL/migrations, durable scheduler, model registry/routing, project context, immutable snapshots, provider adapters, room-scoped tools, approval broker, usage/reservations and event replay are integrated. All 5 modes are implemented; selected subleads reach task-depth 3 and return synthesis through each parent. No model mention grants dispatch authority.

Actual browser work used only deterministic mocks and separate ../../work/browser-qa-data storage. It created rooms/threads, streamed selected responses, completed panel/roundtable/delegation, approved an artifact and opened its result, edited/restored metadata, exercised pause/resume/cancel, retained18 then-current messages across reload and confirmed room isolation. Refreshed final-build evidence shows7 completed depth 3 jobs, readable desktop columns, focusable mobile table scrolling without page overflow, no console errors, and a budget-blocked run with denied unexecuted approval/cancelled jobs. Temporary price/budget/concurrency settings were restored.

The screenshot-backed preview listens at http://127.0.0.1:4317 while its task-owned server remains running. README.md documents a normal launch using Node24.x, npm ci, npm run build and npm start. Default data is data/forum.sqlite; it is separate from browser QA data. Do not launch a second owner against the same database/port.

Live OpenAI/Anthropic/Gemini inference, access/model reasoning/image quality and billing remain unverified. API IDs/prices/capabilities are configured explicitly. Tool actions remain confined to a room workspace; broader shell/network/deployment tooling is absent. The application targets one local OS user, not public multi-user hosting. Human escalation after bounded retry does not silently add paid models.

Initial memory failures and subsequent repairs remain in IMPLEMENTATION_LOG.md. Final verification used serial capped Node processes (384MB whole-project typecheck;128MB tests/frontend;256MB backend). No unrelated process was terminated. The supplied source request was retained. No commit, push, deployment or publication is claimed.

Crimson registration used the explicitly selected application source root and configured plugin data directory. Fresh readback confirms Build mode; Nocturne theme, continuity focus, module visibility and 50MiB cache are preserved. The receipt includes rollback. No Crimson job/model call was started by the mode change.

Next work requires Caleb's direct design participation. No autonomous aesthetic implementation or new design Goal follows this handoff.
