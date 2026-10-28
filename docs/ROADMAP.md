# Foundation roadmap

Historical foundation record. Later user-directed design work and authorized private GitHub publication supersede the original handoff stop below. Read [current Polyloquy status](STATUS.md) and [the expanded A–E roadmap](POLYLOQUY_ROADMAP.md) for active development.

Product contract: the user adopted docs/USER_REQUEST.md as the complete specification. See PRODUCT_CONTRACT.md.

| Milestone | Independently verifiable acceptance | State |
|---|---|---|
| M1 Architecture and storage | Strict TS, migrations/WAL, room isolation, immutable reference snapshots, restart/crash recovery | PASS |
| M2 Provider boundary | Mock and 3 native adapters,21 wire contracts, secret-safe errors, capability registry | PASS for contracts; live credentials absent |
| M3 Scheduler/workflows | All 5 modes, actual depth 3 subtree synthesis, atomic recovery, bounded budget/concurrency/retry/cancel | PASS |
| M4 Security/API | Loopback/origin/host, validation/dedupe, scoped exact-action approvals, terminal cleanup, HTTP/SSE replay | PASS |
| M5 Functional frontend | Rooms/threads/instances, simultaneous stream, jobs/control/spend/approvals/artifacts, desktop/mobile | PASS in integration and rendered browser checks |
| M6 Acceptance/handoff | Full66 tests, strict typecheck, both production builds, audit, independent review, report and preview | PASS;9.0/10 whole-foundation review |

Foundation work stops at **FRONTEND DESIGN HANDOFF — AWAITING CALEB**. See ../FRONTEND_DESIGN_HANDOFF.md, ACCEPTANCE.md and verification/final-audit.json. No push, deployment, publication or substantial visual design occurred. No new design Goal is created.
