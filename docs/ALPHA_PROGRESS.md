# Private-cloud alpha development record

Authoritative request: user-pasted first-functional-private-cloud-alpha goal, 2026-10-28. Existing private repository and history remain authoritative. Starting revision: `2e29d2f7a65536e0a585fd33aec366326d69979a`; local tree clean and remote main matched at inspection. No separate project is created.

## Execution order and gates

1. Refresh foundation verification and retain raw resource/test failures separately from historical 77-test success.
2. [E1 design approved](E1_APPROVAL.md) by the owner for local implementation/isolated testing after independent9.1/10 approval-readiness review. Authentication remains unimplemented. Public exposure/paid/tool-authority gates are separate.
3. Implement a complete bounded durable inbox/task increment using deterministic mocks, existing stable agents, scheduler, approvals and budgets. Text mentions are data, not dispatch permission; delivery and explicit activation remain separate.
4. Probe existing native/Linux toolchains and measured resource headroom. Build the smallest real Windows/phone shared-client spike possible; report exact installation, iOS hardware/signing and isolated Linux gates separately. No paid service or system reboot follows automatically.
5. Commit/push only verified increments, update issues 3/6/8/9, retain actionable evidence and select the next safe increment. Authentication, native/mobile and Linux acceptance remain open until their actual tests pass.

## Acceptance ledger

| User criterion | Current alpha status |
|---|---|
| A: reproducible isolated Linux server | Not yet verified; Docker absent and WSL reports not installed on this Windows host. |
| B: approved, implemented security | Design approved. API/stream boundary96 tests, Keycloak/H2 protocol11/11 and Windows/PostgreSQL protocol13/13, each with independent9.0 component review. Host-network isolation inconclusive; full native/production security remains open. |
| C: installed desktop and mobile | Not yet verified; Flutter3.47.8/Dart3.13.7 initialized locally at pinned737ba8f885; analytics disabled. Doctor detects Windows, C++ tools and WindowsSDK but reports the Visual Studio installation incomplete. Real build/install remains to attempt. iOS/macOS toolchain/device access not established. |
| D: durable addressable async communication | First mock-only inbox/task slice passes85-test full suite, independent source/recovery review9.0/10 and [actual compiled browser review](AGENT_COMMUNICATION_UI_REVIEW.md), all seven design dimensions above8.5. Broader autonomous/live-provider activation remains follow-up work. |
| E: device convergence without duplicate inference | E0's process proof is historical; unfinished Flutter source89ca6b4 adds actual two-Dart-client/Node/SQLite mock interoperability. Actual installed secure-device scenario remains open. |
| F: regression/recovery | Recorded server baseline96/96, strict typecheck, both builds, audit0 and57 hashes; later source correspondence is not a full-suite rerun. Client source has14 cases in3 serial fresh processes, analysis0 and7 independent HTTP probes; installed recovery remains open. Earlier OOM receipts remain preserved separately. |
| G/H/I: docs, GitHub and review | In progress; records retain implemented/verified/planned/blocked distinctions. |

Initial measured resource sample: roughly 1.4 GB physical RAM available, 8.5 GB disk free; subsequent Windows commit availability roughly 0.6 GB. Serial bounded validation is required. Do not kill unowned processes or delete durable evidence to obtain headroom.

The first full inbox attempt passed80/81; the legacy-v1 test's artificial schema omitted removal of new v3 tables and its failed cleanup masked the migration exception. The fixture was corrected to construct a real v1 schema, preserving the original compatibility test. Targeted agent/domain tests then passed14/14; the new StrictMode HTTP/UI case passed. Missed run-notification projection repair, transaction rollback after staged engine writes and exact eight-task lineage admission are explicit regression cases. Retain earlier OOM receipts (192/256/320MB and initial384MB native allocation failures) separately from successful later checks.

## Continuation instructions

- Preserve the privately published inbox, E1 boundary, real Keycloak profile/protocol and unfinished Flutter source. Keep revision-linked reports and remote readback current; do not close E1/E2/E3 or the alpha goal based on a component commit.
- Build on the reviewed13-case Windows/PostgreSQL component with trusted transport/host isolation, one-use owner setup/recovery, narrow IdP administration and durable cleanup. Preserve default loopback protections, model/tool controls and the existing57-file API baseline. HTTP reference-driver results do not establish native behavior.
- Extend the shared Flutter source with maintained native OIDC/protected storage after checking platform/library requirements. The owner intends to run the prepared C++ repair; verify actual receipts/inventory before native Windows build/install. iOS requires actual authorized macOS/Xcode/signing/device access.
- Docker/Podman/WSL remain unavailable. Linux operations need a proper isolated environment; avoid purchases/provisioning or public ports without approval. Pinned portable JDK25.0.5+8, Keycloak26.8.2 and PostgreSQL18.6 packages are verified locally. An isolated Windows database check does not establish Linux operations.
- Local SDK lives outside the app repository in the workspace tooling directory; invoke it by explicit path without modifying global PATH. Resource headroom varies sharply. Run heavy work serially; preserve logs, stop only owned fixtures and retain all implementation/acceptance distinctions.

## 2026-11-06 — Windows continuation and approved E1 implementation

The owner selected this Windows machine for now, authorized Visual Studio C++ repair and directed continued approved E1 implementation. iPhone and Linux acceptance remain open. The passive repair attempt returned5007 (not elevated); RunAs then returned Windows cancellation. No installer or native-build PASS is inferred. The existing installation was preserved; no automatic restart or privilege workaround occurred. The prepared administrator helper can resume this exact repair when Windows consent is available.

The [authenticated API/stream implementation](E1_BOUNDARY.md) adds migration4/device grants and persistent identity, JOSE plus live IdP checks, recent MFA policy, local revocation/logout, binding validation, audit/rate limits and stream abort/freshness controls. Fixture tests use genuine RSA/HTTP verification but do not establish real Keycloak/PostgreSQL, PKCE, refresh rotation or native security. Eleven security cases join the85 retained tests; initial96/96 component results and audit3 failures remain preserved. Compatible dependency patches resolve those advisories, with fresh final verification required for publication.

Continue with actual Keycloak/PostgreSQL setup and protocol tests, enrollment/recovery/IdP cleanup, native secure storage/login and approval replay coverage after accepting this first boundary slice. A real Windows build still requires the administrator repair; Flutter controller timeout/resource failures and uncommitted prototype source remain explicit. Do not repeat a denied elevation automatically. No public exposure or paid service is authorized.

This objective remains incomplete. An incomplete platform/security gate is not a completed alpha.

Final E1 boundary component verification:96/96 tests, strict typecheck, both builds and audit0 passed with57 hashes. The initial API/stream slice can be committed independently of the unfinished Flutter source. Repair remains blocked by Windows administrator consent; the helper is prepared, and no installer operation is currently inferred running after the canceled elevation. Continue the actual IdP/native implementation without weakening the alpha definition.

## 2026-11-06 — Real Keycloak protocol continuation

The first E1 boundary was published privately at b3ab0c32d83126e7efaed49638c4cc4639829ced. Its57 source hashes still match the96-test/typecheck/build/audit0 receipt. The [real Keycloak protocol increment](KEYCLOAK_PROTOCOL.md) adds a credential-free26.8.2 realm/client profile, isolated Windows ZIP launcher and opt-in reference driver. A corrected run passes11 real-server scenarios, including actual MFA/PKCE, JOSE plus confidential introspection into the unchanged API, refresh/code replay, concurrency, standard POST logout/live-stream cutoff and client disable. Local fixture teardown verifies deletion by404. The final clean-launcher replay also passes11/11 with confirmed teardown; its live stream closes in1035ms. Separate independent review and final hashes are required for publication. Earlier helper-native-memory failure remains overallFAIL with an explicit recovery/cleanup follow-up.

The test launcher uses verified portable JDK25.0.5+8/Keycloak26.8.2 packages, fresh ignored H2 storage and explicit127.0.0.1 binding. It changes no installed toolchain, and its generated fixture credential file is restricted to the current Windows user and SYSTEM. These are local protocol checks with an HTTP form driver; they do not prove system-browser/native login, native token rotation/recovery/storage, HTTPS, PostgreSQL or Linux operations. Failed intermediate diagnostics, the expired test-admin session and cleanup follow-up remain evidence rather than being overwritten.

The owner has said they will run the prepared Visual Studio administrator repair. That reply is intent, not a completed installer result; fresh vswhere still reports incomplete/canceled until actual repair evidence changes it. Continue E1 while waiting, preserve the uncommitted Flutter source, and attempt a real Windows build only after the repair result is verified. iPhone and Linux acceptance stay open.

Next security work: real PostgreSQL/HTTPS realm provisioning, one-use owner setup/recovery and narrow IdP administration for durable installation cleanup; native maintained OIDC integration, atomic protected token/cache storage, refresh serialization and fresh approval handling; full installed-device convergence/restart tests. Do not expose a port publicly or enable broader tools under this local approval.

[Final independent protocol review](KEYCLOAK_PROTOCOL_REVIEW.md) passes9.0/10 for this precise local increment, with15 independent probes, all four candidate hashes and all57 retained baseline hashes matching. The HTTP form driver is an independent reference for interoperability, not the native product implementation. Its owned Java runtime was deliberately stopped after verification; no production shutdown/supervision acceptance is claimed.

## 2026-11-06 — Shared client source recovery

The unfinished Flutter prototype has a fresh [component review](NATIVE_PROTOTYPE_REVIEW.md), PASS9.0/10, bound to70 source hashes. Final14 cases (API8/model4/widgets2) pass in three separate serial processes; analysis has0 issues; quiet cancellation is6ms against2000ms; seven independently executed Dart/HTTP probes pass. Actual two-Dart-client/Node/SQLite interoperability remains mock-only/same-machine, including one invocation after uncertain-response retry and work finishing while both clients are closed. These are not installed Windows/iPhone or authenticated cloud clients.

Independent review found a stale agent target after discussion navigation and a synchronous collection mutation during API close. Original request/key/target are now immutable and shown for explicit retry; per-discussion selections and origin-scoped bounded caches preserve newer drafts and unresolved intents. Twenty pending requests survive draft eviction; the cap refuses new work rather than forgetting an uncertain key. Development run controls reject live/malformed frozen model data before sending commands. Connection teardown copies tracked collections, races opening/headers against cancellation, aborts late requests and signals whole-agency close; bytes are limited before line accumulation.

Retain the prior30-second controller hang, combined Flutter native-memory/thread failure, pending-cap timeout and close-test failures. A separate actual-HTTP diagnostic established that test output buffering prevented its first event; corrected fixtures keep the first-event precondition. Final tests do not extend timeouts or omit failing cases. Source remains an explicitly unfinished prototype with provisional architecture. Windows repair/build/install, native OIDC/protected cache, full owner flows, agency/epoch recovery, real iPhone and isolated Linux operations remain required.

The E1 protocol source is privately published at5157ac2ecbb9e6db898bb415a8fdc8e222c6c940. Continue approved implementation on this Windows machine. The owner's intent to run the administrator helper still needs actual installer receipts; do not claim C++ repair or start a competing installer. Portable PostgreSQL preparation is local package verification only until an isolated database/Keycloak run proves behavior; it does not close Linux or production gates.
