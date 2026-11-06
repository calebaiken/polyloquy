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
| B: approved, implemented security | Design approved, implementation/real-IdP tests remain. No auth/permission code changed in the inbox increment. |
| C: installed desktop and mobile | Not yet verified; Flutter3.47.8/Dart3.13.7 initialized locally at pinned737ba8f885; analytics disabled. Doctor detects Windows, C++ tools and WindowsSDK but reports the Visual Studio installation incomplete. Real build/install remains to attempt. iOS/macOS toolchain/device access not established. |
| D: durable addressable async communication | First mock-only inbox/task slice passes85-test full suite, independent source/recovery review9.0/10 and [actual compiled browser review](AGENT_COMMUNICATION_UI_REVIEW.md), all seven design dimensions above8.5. Broader autonomous/live-provider activation remains follow-up work. |
| E: device convergence without duplicate inference | E0's process proof is historical; actual installed secure-device scenario remains open. |
| F: regression/recovery | All77 retained cases plus8 new cases pass85/85 with no failures/skips/cancellations. Typecheck384MB, both builds and audit0 pass;54 source hashes match. Earlier OOM receipts remain preserved separately. |
| G/H/I: docs, GitHub and review | In progress; records retain implemented/verified/planned/blocked distinctions. |

Initial measured resource sample: roughly 1.4 GB physical RAM available, 8.5 GB disk free; subsequent Windows commit availability roughly 0.6 GB. Serial bounded validation is required. Do not kill unowned processes or delete durable evidence to obtain headroom.

The first full inbox attempt passed80/81; the legacy-v1 test's artificial schema omitted removal of new v3 tables and its failed cleanup masked the migration exception. The fixture was corrected to construct a real v1 schema, preserving the original compatibility test. Targeted agent/domain tests then passed14/14; the new StrictMode HTTP/UI case passed. Missed run-notification projection repair, transaction rollback after staged engine writes and exact eight-task lineage admission are explicit regression cases. Retain earlier OOM receipts (192/256/320MB and initial384MB native allocation failures) separately from successful later checks.

## Continuation instructions

- Browser review is complete: real desktop1280/mobile390 controls, keyboard activation, scoped drafts and exact agent relay passed, with two completed runs/two invocations, zero console errors and no horizontal overflow. Publish verified inbox/security-approval records to the same private main branch. Do not close E1/E2/E3 or the alpha goal based on that commit.
- Implement the approved E1 design incrementally with maintained OIDC/JWT components, persistent agency/epoch/device grants and fail-closed route/stream authorization. Keep default loopback protections and model/tool controls. Pin and exercise an actual IdP; JWT fixture tests alone do not establish rotation/revocation behavior.
- Build a real shared Flutter client spike in this repository, then attempt native Windows build/install. Investigate the incomplete existing Visual Studio through observed build failures before declaring it a hard gate. iOS requires actual authorized macOS/Xcode/signing/device access; an optional question about existing hardware/Linux access is pending.
- Docker/Podman/WSL are unavailable. Plan/test portable Linux operations when an isolated environment is available; avoid purchasing/provisioning or enabling a public port without approval. Existing Java23.0.1 is present, PostgreSQL binaries are absent; verify actual supported IdP runtime requirements before reuse.
- Local SDK lives outside the app repository in the workspace tooling directory; invoke it by explicit path without modifying global PATH. Resource headroom varies sharply. Run heavy work serially; preserve logs, stop only owned fixtures and retain all implementation/acceptance distinctions.

## 2026-11-06 — Windows continuation and approved E1 implementation

The owner selected this Windows machine for now, authorized Visual Studio C++ repair and directed continued approved E1 implementation. iPhone and Linux acceptance remain open. The passive repair attempt returned5007 (not elevated); RunAs then returned Windows cancellation. No installer or native-build PASS is inferred. The existing installation was preserved; no automatic restart or privilege workaround occurred. The prepared administrator helper can resume this exact repair when Windows consent is available.

The [authenticated API/stream implementation](E1_BOUNDARY.md) adds migration4/device grants and persistent identity, JOSE plus live IdP checks, recent MFA policy, local revocation/logout, binding validation, audit/rate limits and stream abort/freshness controls. Fixture tests use genuine RSA/HTTP verification but do not establish real Keycloak/PostgreSQL, PKCE, refresh rotation or native security. Eleven security cases join the85 retained tests; initial96/96 component results and audit3 failures remain preserved. Compatible dependency patches resolve those advisories, with fresh final verification required for publication.

Continue with actual Keycloak/PostgreSQL setup and protocol tests, enrollment/recovery/IdP cleanup, native secure storage/login and approval replay coverage after accepting this first boundary slice. A real Windows build still requires the administrator repair; Flutter controller timeout/resource failures and uncommitted prototype source remain explicit. Do not repeat a denied elevation automatically. No public exposure or paid service is authorized.

This objective remains incomplete. An incomplete platform/security gate is not a completed alpha.

Final E1 boundary component verification:96/96 tests, strict typecheck, both builds and audit0 passed with57 hashes. The initial API/stream slice can be committed independently of the unfinished Flutter source. Repair remains blocked by Windows administrator consent; the helper is prepared, and no installer operation is currently inferred running after the canceled elevation. Continue the actual IdP/native implementation without weakening the alpha definition.
