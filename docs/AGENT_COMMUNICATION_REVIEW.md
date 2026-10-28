# Independent durable communication review

Date: 2026-10-28. Reviewer: `alpha_security_reviewer`, separate from the implementation builder. Baseline: `2e29d2f7a65536e0a585fd33aec366326d69979a` plus the communication increment frozen by the current 54-entry verification manifest.

**PASS — 9.0/10 for the local-owner, mock-only durable communication increment. No blocking source findings remain.** This score covers code and evidence review. It does not establish the full private-cloud alpha, native Windows/iPhone delivery, implemented E1 authentication, Linux installation or production readiness. UI interaction review is separate.

## Method and evidence

The reviewer derived admission, provenance, scope, bounded activation and crash-recovery invariants independently of the builder's assertions, inspected the changed runtime/schema/API/types and regression tests, and analyzed adversarial failure windows. Builder-executed component checks were then read from raw receipts. The reviewer independently rehashed all 54 source/config/test manifest entries with zero mismatches; it did not run a redundant concurrent suite on the constrained host.

Fresh verification passed strict typecheck, all **85/85 tests**, frontend/backend builds and dependency audit. All five commands exited zero; no tests failed, skipped or cancelled, and the audit reported zero vulnerabilities. A targeted agent/inbox run also passed 14/14 cases. Raw local receipts are retained under `docs/local/verification-alpha-inbox-reviewed` and `docs/local/alpha-inbox-targeted.log`, with the detailed review in `docs/local/alpha-inbox-review.json`. Those ignored receipts contain machine-specific diagnostics and are not portable release artifacts.

## Findings repaired before acceptance

1. A committed run completion could survive a missed best-effort task-projection callback, stranding its task/result. Startup now reconciles tasks from authoritative runs in 100-row batches, and task reads also repair projections. The new missed-notification/reopen regression verifies one recovered response and one inference through repeated reads and reopen.
2. The exact eight-activation causal-lineage ceiling lacked a direct regression. Eight independent same-model agents now activate within one root, and a ninth descendant activation returns a conflict with no ninth run or invocation.
3. Invalid-input tests did not establish write atomicity. A new fault after staged run creation proves that run/jobs/prompt, task/delivery state and audit events roll back together; retry creates one execution.

The earlier artificial-v1 fixture failure and a later memory-limited typecheck failure remain retained as historical negative evidence. The fresh repaired-source pipeline supplies the current component result; those earlier failures were not erased or represented as successful checks.

## Accepted behavior and limits

Typed delivery/read remain passive. Only an explicit owner command activates an addressed saved agent; generated text cannot dispatch an agent or acquire tool authority. Server-resolved room/thread identities and completed saved-agent source provenance constrain relay. Activation is mock-only, one invocation, zero automatic retries/delegation, with the existing scheduler, budget and exact-action approval broker preserved. Per-delivery idempotency, causal depth/fan-out/lineage limits, cancellation, interruption and durable result links are covered by the reviewed cases.

The increment does not enable autonomous agent-to-agent activation or live-provider inbox execution. Paging is row-bounded; large-history byte/load validation remains a later gate. The recovery regression directly demonstrates reopen repair; isolated first repair by a task read without restart was inspected but not separately executed. Native secure storage, authenticated event access, actual client parity and isolated Linux recovery require their own executable evidence.
