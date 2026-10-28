# Verification strategy and evidence map

Tests must exercise authoritative behavior, including persisted records and actual HTTP/browser interactions. No paid provider invocation is part of development tests.

| Area | Required evidence | Test layer |
|---|---|---|
| Storage | WAL, migrations, transaction rollback, immutable snapshots, single owner, reopened history | SQLite integration |
| Selection | Exact participant instances invoked; model mentions cannot schedule others; provenance assigned server-side | engine + browser |
| Context | Room isolation; only completed immutable dependency messages; project context frozen per job | engine |
| Workflows | Panel, manual, bounded roundtable, debate verdict, validated lead/worker/synthesis with replies | engine + browser |
| Routing | Manual override, capability filters, tier/cost/latency/quality policy, independent reviewer, actual routed run | unit + engine + browser |
| Reliability | Bounded retry, classified failure, timeout, pause, cancellation, repetition stop | engine |
| Budget | Atomic reservations with concurrency; ceiling stops scheduling; unknown price blocks; uncertain crash cost retained | engine |
| Recovery | Reopen SQLite; running -> interrupted; partial output retained; explicit resume | persistence integration + process |
| Provider APIs | OpenAI Responses, Anthropic Messages, Gemini streaming shapes, tool/usage normalization, abort, malformed events, redacted errors | mocked HTTP contract |
| Security | Foreign origins/hosts, cross-site, credential redaction, exact-action approvals, traversal/links/default-deny, stale cancellation | API + broker |
| Streaming | Chunked output, monotonic numeric live cursors, Last-Event-ID room replay, final message integrity | HTTP SSE + browser |
| UI | Room/thread creation, selected responses, discussion/delegation, jobs/control, approval/results, responsive plain layout | real browser |
| Supply chain | Strict typecheck, production build, dependency audit, lockfile | static/tooling |

Live provider verification is pending absent valid API credentials. The user explicitly adopted USER_REQUEST.md as the complete contract; see PRODUCT_CONTRACT.md. Bounded nested-delegation, ancestor exclusion, subtree synthesis ordering and atomic expansion/accounting recovery tests supplement the cases above. Terminal-approval tests cover budget blocking, sibling failure, legacy final-state reconciliation and preservation of interrupted continuations for explicit resume. The final suite passed 66 tests with zero failures or skips; actual browser receipts separately cover nested depth and denied terminal approvals. Test results are recorded after execution, not inferred from this plan.
