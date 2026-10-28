# Polyloquy — current development status

Updated: 2026-10-28 (America/New_York).

Authoritative target: **one unified installed desktop/mobile application connected to one persistent AI R&D agency on a user-provided VPS**. The VPS owns state, credentials and authorized execution independently of all clients. The user chooses/pays the hosting provider. React remains the local development/admin interface and design reference; responsive browser evidence is not native-client acceptance.

Current increment: [ADR-003](ADR-003.md), [sync contract](SYNC_CONTRACT.md), [setup/pairing proposal](SETUP_AND_PAIRING.md), [native framework evaluation](CLIENT_FRAMEWORKS.md) and [E0 proof](AGENCY_POC.md). Bounded JSON catch-up and the separate-runtime/two-client proof pass, along with the full 77-test suite, typecheck, both builds and audit. [Independent architecture/E0 review](BYOVPS_REVIEW.md) passes at 9.0/10 with no blocking finding. Flutter is the preferred candidate for a measured Windows/iOS spike; no native SDK or client rewrite is installed.

The application continues in the existing `forum-harness` checkout. The private repository is [calebaiken/polyloquy](https://github.com/calebaiken/polyloquy). The preserved foundation is `6ba8409`; A1 is `381d9c1` ([issue1](https://github.com/calebaiken/polyloquy/issues/1)). [E0 issue7](https://github.com/calebaiken/polyloquy/issues/7) records this architecture/transport increment's delivery revision and acceptance.

| Work | Evidence-backed status |
|---|---|
| Existing foundation | Retained and freshly verified66/66 before the initial private push |
| Polyloquy branding | Exact project name/tagline applied; Observatory Dark and conversation-first layout retained |
| A1 persistent identities | Implemented: versioned room profiles, reusable run selection, frozen context/model/identity snapshots and attributed history |
| Accepted A1 checks |74/74 tests passed at381d9c1; all retained in the current suite |
| Current E0 checks |77/77 tests pass; 0 failures/skips/cancellations; strict typecheck, both production builds and full dependency audit pass; audit 0 vulnerabilities; 50 source hashes matched |
| Separate-runtime proof | Two client processes exit before the server completes with 0 HTTP connections and 1 invocation; fresh clients recover identical state; 17 events replay across 6 pages; idempotent retry and stale cached reading/drafts pass |
| Retained A1 compiled UI evidence | Same-model independent agents, create/edit/disable/reload, two completed panel runs, old/new profile history and two-tab stale-draft recovery verified; web UI unchanged by E0 |
| Retained local-browser checks |1280px desktop and390px mobile; drawer navigation, history heading focus, no horizontal overflow, no captured console errors; not native-device acceptance |
| Independent acceptance | [Architecture/E0 review](BYOVPS_REVIEW.md): 9.0/10, no blocking finding; [A1 review](AGENT_REVIEW.md) and historical design scores remain separately scoped |
| Git publication | Exact staged blobs reviewed; runtime data, credentials and machine-specific evidence excluded |
| Crimson Workbench | Existing Build preferences retained; registration predates Git initialization, so its cached Git identity was not treated as fresh |
| VPS/native delivery | Architecture and acceptance defined; authentication/pairing, installed clients and provider-neutral installer remain planned |
| Inbox and proactive systems | Planned; not implemented or deployed |

## Current architecture

React forum -> Fastify/Zod API -> room-scoped AgentDirectory -> frozen Run/Participant snapshots -> existing bounded scheduler and job DAG -> existing provider adapters. SQLite WAL persists profiles, history and audit events; room-scoped SSE refreshes the UI. The existing approval broker and context/budget admission checks govern agent executions. [ADR-002](ADR-002.md) distinguishes provider, model configuration, persistent agent, run participant and execution job.

The corrected target places this runtime and authoritative database on the VPS, behind the future authenticated API/sync boundary. One installed client product supplies desktop/mobile presentation, cache/drafts and device sessions. Neither client embeds another scheduler or separate agency memory. [ADR-003](ADR-003.md) records that separation and its implementation gates.

The additive v2 migration preserves legacy data. Stable agents may share a model while keeping separate identities and context. Edits affect future runs; active/queued and completed executions keep their original snapshots. Tools inherit exact-action human approval; profiles grant no additional access. Automatic model routing and legacy ad-hoc instances remain supported.

## Roadmap and next task

- **A — Persistent Agent Forum:** A0/A1 delivered; [A2](https://github.com/calebaiken/polyloquy/issues/2) covers searchable history and durable objectives.
- **B — Agent Coordination:** [typed mentions and durable inbox activation](https://github.com/calebaiken/polyloquy/issues/3) is the recommended next increment. Define delivery/activation semantics, then prove idempotent restart and bounded dispatch before adding inference activation.
- **C — Project Integrations:** [authorized project/GitHub bindings](https://github.com/calebaiken/polyloquy/issues/4), initially read-only.
- **D — Proactive Agents:** [bounded schedules/event monitors](https://github.com/calebaiken/polyloquy/issues/5), evidence-backed proposals and quiet unchanged state.
- **E — BYO-VPS Runtime and Unified Clients:** [E0 shared-state proof](https://github.com/calebaiken/polyloquy/issues/7), [E1 security/pairing](https://github.com/calebaiken/polyloquy/issues/6), [E2 native Windows/iPhone spike](https://github.com/calebaiken/polyloquy/issues/8), [E3 provider-neutral packaging](https://github.com/calebaiken/polyloquy/issues/9). E0 moves forward now; B remains the next runtime-domain increment. PWA is optional future delivery, not the native-mobile target.

See the [fifteen-area baseline gap analysis](POLYLOQUY_GAPS.md), [expanded vision](VISION.md) and [full acceptance roadmap](POLYLOQUY_ROADMAP.md). Creating this development repository does not implement the product's GitHub integration.

## Evidence and practical limits

The retained66 cases plus7 A1 API/domain/migration cases and1 UI regression case form the accepted74-test baseline. A1 tests cover frozen in-flight/queued profiles, stale409/no partial writes, mixed/foreign/disabled references, independent provenance, migration/reopen, context/budget admission, missing credentials, preserved stale drafts, explicit reload and history focus/races. The current increment adds 2 scoped replay cases and 1 separate-process shared-state proof, for 77 tests without removing a baseline case.

Historical A1 verification first passed73 tests but sandbox EPERM prevented creation of the required hardlink fixture. That unchanged full suite then passed outside the sandbox. The A1 browser renderer/server interruption was recovered against retained QA data. These negative receipts remain visible. Current E0 verification passes all 77 cases, including the filesystem security test, without a skip. Only owned temporary fixture processes were stopped.

Current E0 raw logs/source hashes are under ignored `docs/local/verification-byovps/`; the structured process proof is `docs/local/byovps-poc-receipt.json`. A1 logs remain under `docs/local/verification-current/`, with the historical sandbox receipt under `docs/local/verification-sandbox-attempt/`. A1 browser receipts and five hashed JPEGs remain local. Fresh clones contain portable documentation and reproducible tests, without runtime conversations, credentials or raw machine-specific evidence.

Live provider inference, quality and billing remain unverified without valid API credentials. The app remains a single-user loopback service, with no authenticated remote access, inbox, proactive monitoring, PWA installation or per-agent OS sandbox. History responses cap50runs/500messages but still load room records before filtering; scalable SQL pagination remains follow-up work. Historical Inter600 font-probe uncertainty is not a new font acceptance claim.

The original separately named specification has not been read. The user adopted the pasted foundation request as the complete foundation contract; the expanded request and authoritative BYO-VPS clarification do not prove conformance to the unavailable document. Exact original-document conformance needs its contents; live provider acceptance needs backend API credentials. Native iOS acceptance needs appropriate macOS/signing/device access. Significant security-model implementation requires approval of the concrete pairing/security proposal; paid infrastructure, public publication and destructive actions retain their explicit approval boundary.
