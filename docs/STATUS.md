# Polyloquy — current development status

Updated 2026-12-16 (America/New_York).

[Live Keycloak recovery on Debian](ALPHA_PROGRESS.md#live-keycloak-recovery-2026-12-16) passed in a fresh isolated guest. Keycloak still recognized the copied session after restore. Polyloquy denied the revoked installation. Provider logout and client disablement were verified before a replacement client used the original MFA factor. The Windows recovery rerun passed with a fresh temporary certificate. The deployed agency, proxy and issuer still need a combined installed-client test.

[Linux service verification](ALPHA_PROGRESS.md#linux-service-rehearsal-2026-12-16) passed on an isolated Debian guest with the packaged systemd unit. The installed server survived forced restart, rollback, re-upgrade and reboot. After encrypted restore the old grants were rejected. Seven readbacks and fourteen retries retained a single mock invocation. Use `1d5e437` or a verified successor for server tooling. Older commands could exit successfully through the `current` symlink without taking a backup.

[Windows 0.1.18](../packaging/windows/README.md#0118-windows-package-verification) passed fresh installation, upgrade from 0.1.17 and uninstall. The installed client listed all 23 reports in a 6.63 MB discussion and returned to the identical saved reply without another model call. The MSI is unsigned.

[Database recovery across Windows and Debian](ALPHA_PROGRESS.md#cross-os-identity-recovery-2026-12-16) preserved all 1,677 provider rows, nine application tables and the approved file through two restores. Both restores revoked the copied device grant. Two provider session records were also preserved. Keep the restored databases isolated until the old sessions and client registrations are retired.

[Bounded discussion reads](ALPHA_PROGRESS.md#bounded-discussion-reads-2026-12-15) allow the 0.1.18 client to read complete native snapshots up to 16 MiB. Update the agency and proxy first. The [extracted server](ALPHA_PROGRESS.md#windows-0118-and-release-verification-2026-12-15) checked authorization for both parts with a synthetic issuer on Windows. System-browser login from installed clients, trusted private HTTPS and Windows/iPhone convergence remain open.

[Windows 0.1.17](../packaging/windows/README.md#0117-windows-package-verification) passed fresh installation and upgrade from 0.1.16. The installed client opened a discussion beside 23 archived reports and returned to the same reply with no additional invocation. The [sync change](ALPHA_PROGRESS.md#native-snapshots-for-large-workspaces-2026-12-15) requires the updated server for smaller responses. The MSI is unsigned.

[Provider reply recovery](ALPHA_PROGRESS.md#atomic-provider-replies-and-restart-recovery-2026-12-15) now keeps incomplete tool batches and failed artifacts out of completed reply events. An interrupted write left one charge and zero approval events in the compiled inbox rehearsal. Startup retires orphaned tool requests from earlier versions while preserving valid reviews. No client design or tool capabilities changed.

[Protected draft recovery](ALPHA_PROGRESS.md#windows-draft-recovery-after-a-lost-receipt-2026-12-15) passed twice across separate Windows Flutter processes with synthetic sign-in. A lost receipt and forced exit produced one mock invocation per run. A confirmed revocation purged the cache. The client now reserves space for drafts before history. Strict analysis and the standard 165-test Flutter suite passed. The [0.1.16 installer](ALPHA_PROGRESS.md#windows-0116-installation-and-upgrade-2026-12-15) includes the fix and passed both fresh installation and the upgrade from 0.1.15.

The [installed Windows client](ALPHA_PROGRESS.md#installed-windows-discussion-and-profile-history-2026-12-15) submitted a mock roundtable, exited before completion and recovered the same four answers and artifacts on relaunch in two fresh installations. Editing the Analyst profile preserved its original ID and historical credit. This used local development mode. Full installed browser authentication, protected draft recovery, physical iPhone and isolated Linux verification remain open.

The [restore regression](ALPHA_PROGRESS.md#unfinished-work-after-restore-2026-12-15) reproduced two extra model calls after a backup captured tool decisions. Guarded restores now interrupt unfinished work until review. The Windows build and all 296 Node tests passed. Compiled recovery checks verified pending inbox tasks, partial replies, uncertain usage and replay without another mock call. Keep the original scheduler stopped at cutover.

The [coordinated identity recovery test](ALPHA_PROGRESS.md#coordinated-keycloak-and-agency-recovery-2026-12-15) restored a dedicated Keycloak database, agency and approved room file from one sealed archive in a Windows lab. A copied token was still active at the restored issuer. Polyloquy denied its old grant immediately. Operator logout invalidated the prior refresh and a fresh installation recovered the same history. Keep the issuer isolated during recovery. Linux deployment, host loss and installed cross-device recovery remain open.

The [Windows native session rehearsal](ALPHA_PROGRESS.md#windows-native-session-with-keycloak-over-https-2026-12-15) verified HTTPS sign-in with Keycloak and PostgreSQL, Windows Credential Manager persistence, draft recovery, token rotation and immediate revocation. The server retired the disposable provider client after reopening its database. Synthetic factors were entered by a test driver. Installed system-browser authentication and production certificate trust remain open.

Two Dart API processes using separate synthetic grants [recovered the same completed task through HTTPS](ALPHA_PROGRESS.md#two-dart-processes-through-loopback-https-2026-12-15) after both exited during execution and the server restarted. Repeating activation twice preserved one mock invocation. The packaged [loopback proxy](../packaging/linux/README.md#rehearse-the-native-api-over-https-on-one-host) requires explicit setup. That exercise used a synthetic issuer. Installed applications and Linux deployment remain separate acceptance gates.

The [workspace backup procedure](ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database) remains available when identity data is managed separately.

[The alpha ledger](ALPHA_PROGRESS.md) tracks the current Windows client, server, security, deployment and verification work. The [Windows 0.1.17 MSI](../packaging/windows/README.md#0117-windows-package-verification) passed fresh installation and removal, Start launch, protected ticket checks and empty Inbox navigation. The shared client supports version-checked group runs, historical authors and newest-first mailbox recovery. The updated server commits run controls atomically and reconciles interrupted cancellations without repeating work. The dated sections below retain earlier results.

Authoritative target: one installed desktop/mobile application connected to a persistent AI R&D agency on a user-provided VPS. The server owns state, credentials and authorized execution independently of client lifecycle. React remains the development/admin interface; browser evidence is not native-device acceptance. The first private-cloud alpha remains incomplete.

## Local owner enrollment increment — 2026-11-08 UTC

The [administration component](E1_ENROLLMENT_ADMINISTRATION.md)
adds fixed-realm registration/profile transport, separate protected RAT custody,
pending-orphan cleanup and an owned application factory. Its corrected V5 source
passes35 targeted tests and238 full regression cases, strict TypeScript, both
builds and a fresh audit0. The separate
[component review](E1_ENROLLMENT_ADMIN_REVIEW.md) passes six independent
adversarial groups and scores9.0/10 in its bounded scope. Full-v4 completed with
zero failures, skips, cancellations or todos and no source drift. Full-v1 had237
passing results and two test-process allocation failures; full-v2/v3 were refused
before launch. These earlier attempts and source findings remain retained.
Complete-suite execution requires512MiB physical/2048MiB available
commit; authentication and provider limits are unchanged. Live provider roles,
compatibility, active retirement, native onboarding and full E1 remain open.
The historical203-test frame below belongs to37c3023. Current-schema evidence
must bind the new full238-test execution before native-lab execution. The local
schema3 admission draft now implements the separately
derived method. The corrected V5 builder fixture run passes75 structural cases;
the separate reviewer passes42 independent selections and scores this structural
component9.0/10. Independent source review found recursive-selection and deadline
gaps, corrected after reproduced failures; original-path handling is preserved
through the main call site. The earlier independent701MiB-commit refusal and
missed-callsite source correction remain recorded. The native lab's main program
and installed-client acceptance remain unverified. A separate exact old
85-input/57-output reconstruction passed the legacy admission check and three
independent historical/current-source controls; it is not another203-test run or
coverage of the changed application. Current schema3 admission is a separate
evidence gate. No successful backend manifest is inferred from fake fixtures.

The [owner enrollment component](E1_ENROLLMENT_COMPONENT.md) adds schema6,
shared active/pending capacity and immutable installation history, atomic
inviter/epoch invalidation and once-delivered tickets with hash-only durable
verifiers. Its
[HTTP integration](E1_ENROLLMENT_HTTP.md) requires trusted fixed-issuer adapters;
ordinary startup activates no administration credentials or enrollment routes.
Only the exact pending-claim endpoint can bypass ordinary active-grant admission,
and it requires genuine same-owner proof before one atomic consume/grant.

Published37c3023 passes203 backend tests, full TypeScript, both builds and audit0.
The [independent component review](E1_ENROLLMENT_REVIEW.md) passes14 signed HTTP
groups and11 internal lifecycle cases, scores9.0/10 and binds82 source/control
inputs plus57 compiled outputs. Earlier type/reference failures are retained.
Partial startup and disconnect cleanup were exercised directly. These local
results do not prove actual constrained Keycloak provisioning/reconciliation,
owner bootstrap/recovery, native claim-before-protected-persist, installed
Windows/iPhone, Linux/TLS/cache/shared-SSO or complete alpha acceptance. The old
69-input/114-test native backend receipt is historical; the native runner still
needs explicit current correspondence integration. Native client/lab drafts
remain separate, and the administrator C++ repair remains unconfirmed.

## Native authentication source increment — 2026-11-07

The [native authentication component](NATIVE_AUTH.md) integrates trusted initial setup export, pinned OIDC code/S256 validation, exact owner/client/agency/epoch binding, exclusive protected refresh storage, explicit restore, authenticated API/events and local sign-out into the Flutter UI. Token-free pending markers precede single refresh exchanges; uncertain outcomes require interactive login. Ordinary app closure preserves an active protected refresh record. The local-grant logout result does not establish IdP cleanup; production retirement wiring remains absent/default-off.

Fresh exact-source verification passes49 client cases in ten serial processes, static analysis with zero issues, four rendered state/layout checks and114 backend cases with no skipped/cancelled cases. Typecheck, both builds and npm audit0 pass against69 source/config/test/script hashes;32 compiled outputs match before/after. Actual isolated Windows Credential Manager checks pass11/11 with cleanup and source hashes before/after. Pub advisory queries found no indexed matches across68 locked hosted packages. See the [security component review](NATIVE_AUTH_REVIEW.md) and [independent design review](NATIVE_AUTH_DESIGN_REVIEW.md) for their separate methods and acceptance limits.

The source now reveals auth outcomes automatically, distinguishes authentication from agency-data admission, handles late cancellation without stale success or disabled retry controls, and retains storage ownership until old flows/cancellation settle. Rendered390/1280 and390 at2x text checks use actual system text/MaterialIcons fonts, simulated keyboard input and visible-rectangle assertions. They are headless components, not installed Windows/iPhone, actual system-browser, assistive-service or native performance acceptance. The signed local-HTTP OIDC fixture uses the maintained library and actual Node/SQLite API, not Keycloak.

Visual Studio still reports incomplete with no administrator-helper receipts. No UAC retry or OS security-setting change occurred. Real Windows repair/build/install/launch/browser, iPhone signing/Keychain/callback, native-library Keycloak compatibility, complete owner flows, encrypted persistent cache, owner enrollment/recovery, shared-SSO-root isolation, TLS/host operations and Linux recovery remain open. Earlier dependency, fixture, process-startup, resource, large-text and feedback failures remain retained. Full E1 and the alpha remain incomplete.

## E1 implementation continuation — 2026-11-06

The user directed continued Windows development, authorized repair of the existing Visual Studio C++ installation and renewed the approved E1 implementation work. iPhone and Linux acceptance explicitly remain open.

[The first authenticated API/stream boundary](E1_BOUNDARY.md) is implemented: persistent agency/epoch/device grants, JOSE signature/claim/MFA checks, live confidential introspection, bound workspace headers, durable revocation/logout, synchronous admission, abortive stream expiry/revocation/backpressure, bounded management/admission and redacted audit records. Stopped-server operator commands bootstrap the existing IdP owner/enrollment/reset. The real Keycloak component passes11 isolated Windows/H2 scenarios at5157ac2 and13 corrected Windows/PostgreSQL scenarios atdaa7f77. The [durable installation-cleanup follow-up](DEVICE_CLEANUP.md) adds migration5, an atomic retry queue and default-off retirement adapter, with111 retained tests,16 real-IdP cases and four independent live cases passing. Owner setup/recovery, operational activation, native login/OS storage and HTTPS deployment remain unimplemented or unverified. This is not completed E1 or remote release acceptance.

The Windows installer returned5007 because passive repair was not elevated; normal RunAs elevation then returned “The operation was canceled by the user.” No repair success or native build is claimed. The owner said they will run the prepared administrator helper; this is intent until actual installer receipts and inventory change. Unfinished shared-client source is privately published at89ca6b4 with14 serial component cases and independent review9.0; earlier timeout/resource failures remain retained. It is not installed/native security acceptance or part of the57-file server source manifest.

The new security suite expands the retained85 cases to96. The first complete96-case run passed tests/typecheck/builds but fresh audit found three moderate transitive advisories. Compatible lockfile updates resolved the audit findings; final verification and independent exact-source review are recorded with this increment, preserving earlier negative receipts. See [E1_BOUNDARY](E1_BOUNDARY.md) for exact scope and remaining gates.

## Prior verified communication increment

[Durable communication](AGENT_COMMUNICATION.md) adds typed passive inbox/outbox delivery, read state, explicit mock-task activation, owner-authorized agent relay, bounded causal lineages, linked asynchronous results and restart/read projection repair. Migration3 preserves legacy tables/data; all existing forum modes, providers, stable identities, frozen snapshots, budgets and exact-action approvals remain.

Recorded checks for that communication revision: **85/85 tests passed**, zero failures/skips/cancellations; strict typecheck, frontend/backend builds and audit0 passed with54 hashes. [Independent source/recovery review](AGENT_COMMUNICATION_REVIEW.md) passed9.0/10. [Independent actual compiled browser review](AGENT_COMMUNICATION_UI_REVIEW.md) passed all seven dimensions above8.5 with real keyboard, desktop/mobile and exact-relay flows; no blocking findings, horizontal overflow or captured console errors. Those cases are retained in the later96-case server baseline. Native/auth/Linux acceptance is not inferred.

[E1's concrete security design](ALPHA_SECURITY_DESIGN.md) has [explicit owner approval](E1_APPROVAL.md) for local implementation and isolated testing after independent9.1/10 approval-readiness review. Authentication, device pairing and protected native storage are not implemented by the inbox increment. Public exposure, paid infrastructure, credential acquisition and expanded tool powers retain separate approval gates. The runtime stays loopback-only.

## Persistent project record

The existing checkout and private [calebaiken/polyloquy repository](https://github.com/calebaiken/polyloquy) remain authoritative. Historical revisions: foundation6ba8409 (66 tests), A1381d9c1 (74), E02e29d2f (77), inbox b9b8049 (85), E1 boundary b3ab0c3 (96). Their reports retain their original scope. Earlier published increments include Keycloak5157ac2 and unfinished client89ca6b4; the PostgreSQL component follows that base. Matching57 server hashes is correspondence, not another full-suite run.

| Work | Evidence/status |
|---|---|
| A1 stable identities | Delivered: room-scoped versioned profiles, same-model independent agents, reusable selection, immutable run snapshots and attributed history |
| B inbox foundation / issue3 | Local mock-only implementation and85-test source acceptance; typed delivery is passive, each explicit activation admits one run, results never auto-activate |
| E0 runtime/sync | Retained actual child-process proof passes: both clients exit, server finishes with zero HTTP connections/one invocation, reconnecting clients converge,17 events replay in6 pages and uncertain-response retry does not duplicate inference |
| E1 / issue6 | Cleanup component111/111, strict typecheck/builds/audit0; actual Keycloak/PostgreSQL16/16 and four separate independent live probes pass. Durable local revocation remains independent of IdP cleanup; real administration/retirement defaults off. Host isolation, shared-SSO-root isolation, owner recovery, native and production acceptance remain open |
| E2 / issue8 | Provisional shared Flutter source passes14 component cases file by file, analysis0, and independent9.0 review with70 matching hashes. VS remains incomplete; no Windows build/install or actual iPhone acceptance yet |
| E3 / issue9 | Docker/Podman absent; WSL reports not installed. Isolated Linux installation, supervision and recovery remain unverified |
| Wider agency | Search/objectives, project integration, proactive monitors and broader coordination remain roadmap work |

## Evidence and limitations

Current raw receipts are ignored under docs/local/verification-alpha-inbox-reviewed; targeted14/14 and StrictMode HTTP/UI1/1 receipts and detailed independent review are also local. Earlier192/256/320MB and native-allocation OOM failures remain visible. The first full inbox attempt passed80/81; the artificial legacy-v1 fixture omitted removal of new migration tables and cleanup masked the migration exception. Correcting the fixture preserved its historical compatibility assertion; fresh full verification subsequently passed. No baseline test was removed or skipped.

Historical E0/A1 evidence remains intact under docs/local/verification-byovps, byovps-poc-receipt.json and earlier verification directories. The prior sandbox hardlink failure and renderer/server interruption remain historical negative evidence. Fresh clones receive portable docs/tests, not machine-specific raw receipts, private runtime conversations or credentials.

Inbox pages are row-bounded; large-history byte/load checks remain open. Agent history caps50 runs/500 messages but still loads room rows before filtering. Browser inbox drafts use a bounded20-entry in-memory navigation store, not persistent encrypted offline storage. Live provider inference/quality/billing, remote auth/TLS, native Windows/iPhone behavior, Linux operations, physical cross-device acceptance and paid hosting remain separate unverified gates. A container does not establish safe arbitrary agent tools.

The separately named original specification remains unread; the user adopted the pasted foundation contract and later vision/alpha requests. Do not claim conformance to the unavailable document. iPhone acceptance needs appropriate macOS/Xcode/signing/device access. No public endpoint, paid service or expanded tool authority has been enabled.

## Next work

See [ALPHA_PROGRESS](ALPHA_PROGRESS.md) for the active continuation ledger. Build on [durable cleanup](DEVICE_CLEANUP.md) with one-use owner setup/recovery, reviewed operational credential activation, shared-session isolation, maintained native OIDC and protected storage. Resolve transport/host isolation and verify the administrator repair result before a real Windows build. Continue safe work around hardware/tooling gates and retain precise missing evidence. E1/E2/E3 and the full end-to-end installed-device scenario remain open.

## Accepted E1 boundary component checks

Recorded final verification at b3ab0c3:96/96 tests pass, no failures/skips/cancellations; strict typecheck, frontend/backend builds and full audit pass; audit0 vulnerabilities; all57 source/config/test hashes match. Raw final receipts remain under ignored docs/local/verification-e1-boundary-release. [Independent review](E1_BOUNDARY_REVIEW.md) is scoped to the local API/stream component. Native/HTTPS/Linux/production acceptance remains open. The unfinished Flutter prototype remains outside this server publication slice. Later correspondence checks are not another full-suite run.

## Real identity-server protocol evidence

The [Keycloak protocol increment](KEYCLOAK_PROTOCOL.md) supplies an exact26.8.2 configuration profile and opt-in real-server reference driver. Eleven corrected scenarios pass on isolated Windows loopback/H2, including real password/TOTP, PKCE, API introspection, rotation/reuse/concurrency, standard RP-initiated POST logout with bounded stream closure and client disable. The final clean launcher replay also passes11/11 with teardown/404 confirmation and1035ms stream closure. Earlier native-memory failure is retained separately, with recovered fixture cleanup confirmed. [Independent final review](KEYCLOAK_PROTOCOL_REVIEW.md) passes9.0/10 for this component, with15 independent probes and exact hash/ACL correspondence. The prior57-file API baseline remains unchanged. This is not system-browser, protected-native-storage, PostgreSQL, HTTPS, iPhone, Linux, production or complete E1 acceptance. Windows Visual Studio repair awaits an actual successful administrator installer result.

## Unfinished shared client source

[The Flutter source prototype](../clients/polyloquy/README.md) is privately published at89ca6b42424e8e042ab884f05c19a986a7524dad, with remote main and clean-tree readback, under [independent component review9.0/10](NATIVE_PROTOTYPE_REVIEW.md). Seventy source hashes match. Final API8/model4/widget2 cases pass in three serial fresh processes, analysis reports0 issues, a final quiet cancellation probe takes6ms, and seven independent actual-HTTP probes pass. Earlier combined-run memory/thread failure, model hang/stress failures and close/fixture failures remain retained. This is not a combined-run PASS or installed/native security acceptance.

The prototype now keeps immutable original uncertain intent, explicit original-target retry and newer drafts across navigation/reconnect, refuses new commands at its pending limit, restricts development controls to frozen mock runs, bounds bytes before line decoding, and handles cancellation/whole-close during opening or active/paused streams. No new automatic inference path is introduced. Full owner parity, protected native storage/OIDC, E1 agency/epoch recovery and actual installed Windows/iPhone/Linux acceptance remain open. The approved administrator repair has no successful result yet.

## Actual PostgreSQL identity component

[The isolated Windows PostgreSQL follow-up](POSTGRES_IDENTITY_LAB.md) passes13/13 actual Keycloak26.8.2/PostgreSQL18.6/API scenarios, driver/runtime cleanupPASS, and fixture DELETE/HTTP404 plus SQL realm0. SQL observes101 tables, three named JDBC connections, active loopback configuration, SCRAM and no cluster privileges for the dedicated database owner. Wrong password and rollback-protected CREATE ROLE are explicitly refused. Standard logout closes its live stream in1041ms against5000ms. The first launcher output-wait failure and confirmed owned shutdown remain negative evidence. [Final independent review](POSTGRES_IDENTITY_REVIEW.md) passes9.0/10 for this component, including separately authored SQL/ACL/guard probes and verified PostgreSQL fast-stop0/status3 receipts. The owned Java process was deliberately terminated; its exit-1/helperexit1 is not graceful shutdown acceptance. Native OS listener readings remain inconclusive/contradictory despite healthy SQL/HTTP; host/public network isolation is unaccepted. All57 prior server hashes match without rerunning96 tests. This is not production PostgreSQL/TLS, backup/recovery, installed client, Linux or complete E1 acceptance.
