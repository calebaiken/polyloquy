# Polyloquy phased implementation roadmap

This roadmap continues the accepted foundation. It does not replace working provider, forum, scheduler, storage, security or design modules. The [gap analysis](POLYLOQUY_GAPS.md) records the inspected baseline; [VISION.md](VISION.md) defines the expanded direction. Planned items remain planned until current-source tests and observed behavior prove their acceptance criteria.

Current delivery and validation are tracked in [STATUS](STATUS.md). GitHub milestones [A](https://github.com/calebaiken/polyloquy/milestone/1), [B](https://github.com/calebaiken/polyloquy/milestone/2), [C](https://github.com/calebaiken/polyloquy/milestone/3), [D](https://github.com/calebaiken/polyloquy/milestone/4) and [E](https://github.com/calebaiken/polyloquy/milestone/5) hold the persistent project record. [A1](https://github.com/calebaiken/polyloquy/issues/1) is delivered; [A2](https://github.com/calebaiken/polyloquy/issues/2) remains separate. The authoritative BYO-VPS clarification brings **E0 shared-state/runtime proof** forward now, followed by E1 security/pairing review and E2 native-client spike. [B inbox activation](https://github.com/calebaiken/polyloquy/issues/3) remains the next runtime-domain increment and can advance independently of client packaging.

## Cross-device controls, 2026-12-18

[Issue 8](https://github.com/calebaiken/polyloquy/issues/8) and [inbox coordination](https://github.com/calebaiken/polyloquy/issues/3) share a [run revision](SYNC_CONTRACT.md#writes-conflicts-and-offline-behavior). Two Windows Flutter engines rejected delayed controls over local HTTPS. Repeat the [race](../scripts/linux-rehearsal/STACK.md#race-two-windows-controls) after scheduler, mailbox or client changes. Older action-only requests remain vulnerable to a state changing and returning to its earlier value. Rebuild the agency and the native installers from the updated sources before testing a staged upgrade. Verify the new agency first, then both updated clients. Keep the separate provider, installed Windows, physical iPhone and isolated Linux recovery checks open.

## Client-independent work under resource limits, 2026-12-17

[Four isolated Debian boots](ALPHA_PROGRESS.md#measured-recovery-and-disconnected-work-2026-12-17) verified task completion without an HTTPS listener, interruption accounting, authentication recovery and credential rotation at 832 MiB and 1 GiB. [Repeat under temporary limits](../scripts/linux-rehearsal/STACK.md#measure-service-resources-and-disconnected-work) after changes to the workload or service release. The larger guest had more measured headroom in both cases.

[Four more disconnected batches](ALPHA_PROGRESS.md#four-disconnected-batches-2026-12-17) completed 32 mock tasks with four simultaneous jobs at most. Both protocol clients matched the database after each return, including a planned agency restart. The 832 MiB guest reached only 29.40 MiB of available memory. [E3](https://github.com/calebaiken/polyloquy/issues/9) remains open for deployment sizing, operator key custody, trusted private routing and long-running service verification.

[Two Windows Flutter engines](ALPHA_PROGRESS.md#flutter-clients-during-queued-work-2026-12-17) recovered four lost confirmations, 32 completed mock tasks, two newer inbox drafts and two offline discussion edits. Both reconnected after a live agency outage. The app opens a new subscription at the snapshot cursor. The test controller independently checked earlier event IDs against SQLite.

[Offline revocation with two unresolved requests](ALPHA_PROGRESS.md#offline-revocation-with-two-unresolved-requests-2026-12-17) verified that a Windows peer lost access to its cache after the agency refused restoration. A fresh process could not recover either request. The owner could still create a discussion. [Repeat both Windows scenarios](POSTGRES_IDENTITY_LAB.md#revoking-a-peer-with-unresolved-requests) to compare revocation before and after explicit retries.

[Suspended model recovery](ALPHA_PROGRESS.md#session-cleanup-after-resume-2026-12-18) exposed an early idle notification during local sign-out. The shared client now waits for protected storage cleanup, and the two pending submissions stay disabled during revalidation. The [Windows 0.1.25 package](ALPHA_PROGRESS.md#windows-0125-2026-12-18) passed readback and standalone navigation.

[Connected peer revocation](ALPHA_PROGRESS.md#connected-peer-revocation-2026-12-18) passed with two Windows engines and a synthetic issuer. [Repeat the timer and foreground cases](../scripts/linux-rehearsal/STACK.md#revoke-a-connected-windows-client) after session, event or cache changes. The [two Keycloak profiles](POSTGRES_IDENTITY_LAB.md#retire-two-connected-windows-registrations) passed their offline guard tests. For [E1](https://github.com/calebaiken/polyloquy/issues/6) and [E2](https://github.com/calebaiken/polyloquy/issues/8), run both when Windows has 1,536 MiB available commit. Require two MFA grants, local denial with provider sessions still present and verified removal of both registrations while the realm exists. Keep the original Windows cleanup failure in scope if it recurs. A separate clean Windows account is needed for the installed 0.1.24 to 0.1.25 upgrade. System-browser sign-in, a physical iPhone and installed two-device acceptance remain open.

## Supervised recovery and device cleanup, 2026-12-17

The [isolated Debian recovery check](ALPHA_PROGRESS.md#supervised-recovery-of-interrupted-work-2026-12-17) verified two old device refusals behind nginx, exclusive offline cleanup of both restored registrations, replacement enrollment and authenticated history after another restart. [Repeat on fresh disks](../scripts/linux-rehearsal/KEYCLOAK.md#recover-through-the-supervised-https-service) after a service release change.

The [credential rotation check](ALPHA_PROGRESS.md#isolated-service-credential-rotation-2026-12-17) verified rejection of a stale service credential and recovery of the same authenticated session without new work. [Repeat on fresh disks](../scripts/linux-rehearsal/KEYCLOAK.md#rotate-the-test-service-credential) after a service or identity change.

The [resource measurements](#client-independent-work-under-resource-limits-2026-12-17) extend this procedure with temporary cgroup limits.

## Paired restore of interrupted work, 2026-12-17

The [Windows and Debian recovery exercises](ALPHA_PROGRESS.md#paired-restore-with-an-interrupted-inbox-task-2026-12-17) restored an unfinished inbox task alongside the matching identity database. Both old installations were denied despite freshly rotated provider grants. Replacement enrollment preserved the original MFA factor, partial output, usage and approved file. Each restore recorded one estimate with no extra invocation.

[Repeat the paired restore on new disks](../scripts/linux-rehearsal/KEYCLOAK.md#restore-an-interrupted-inbox-task) after a release change. The [supervised variant](#supervised-recovery-and-device-cleanup-2026-12-17) adds the deployed service path and checks the cleanup queue.

## Authenticated Debian reboot, 2026-12-17

[Two boots of the same installation](ALPHA_PROGRESS.md#authenticated-debian-reboot-2026-12-17) verified continuity of the original PostgreSQL and agency databases. Both test clients refreshed their grants. The active device saw the same completed task, interrupted reply and replay history. The locally revoked device was refused again. [Repeat the exercise](../scripts/linux-rehearsal/STACK.md#reopen-the-same-agency-after-a-full-reboot) on new disks for a changed release.

The subsequent [paired restore](#paired-restore-of-interrupted-work-2026-12-17) verifies invalidation of pre-restore device grants and replacement enrollment.

## Debian interruption and duplicate prevention, 2026-12-17

[Two offline runs](ALPHA_PROGRESS.md#debian-restart-and-request-retries-2026-12-17) verified [653cbc1](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) with systemd, nginx, Keycloak and PostgreSQL. The guest restarted automatically during a streamed task. Reopening a stopped copy and retrying sends, activations and run requests produced no new model calls. [Repeat the checks](../scripts/linux-rehearsal/STACK.md#repeat-requests-after-shutdown) after a package change.

The later [authenticated reboot](#authenticated-debian-reboot-2026-12-17) extends this result to a second boot of the original installation.

## Bounded replay, 2026-12-17

[Windows evidence](ALPHA_PROGRESS.md#bounded-replay-and-slow-connections-2026-12-17) covers byte-limited JSON pages, recovery after backpressure, revocation during a stalled write and agreement with Dart across multi-page history. Next, test slow connections and offline recovery with installed clients.

## Streaming interruption, 2026-12-17

[E1](https://github.com/calebaiken/polyloquy/issues/6) and [E3](https://github.com/calebaiken/polyloquy/issues/9) now share a [two-client interruption check](ALPHA_PROGRESS.md#interrupted-inbox-work-over-https-2026-12-17). The Windows HTTPS run with Keycloak and PostgreSQL preserved interrupted mock work across a forced agency replacement. Repeat recovery with installed clients on trusted private HTTPS. The independent checks for encrypted restore and disconnected Dart clients remain separate.

## Registration interruption, 2026-12-17

[E1](https://github.com/calebaiken/polyloquy/issues/6) now has [repeatable interrupted-registration checks](POSTGRES_IDENTITY_LAB.md#interrupted-registration-across-agency-restarts) against a disposable issuer. The agency refused uncertain delivery across restarts. A confirmed canceled registration could be removed. Two other registrations needed test realm disposal. Request audit IDs now stay distinct across process restarts. A separate [abrupt exit test](POSTGRES_IDENTITY_LAB.md#abrupt-agency-process-exit) confirmed that unsettled operations still block all issuance after retirement. The [stopped operator report](E1_ENROLLMENT_ADMINISTRATION.md#read-only-operator-inspection) distinguishes an unresolved creation from a retained provider credential. A decision to clear an outstanding marker remains a separate approval. Do not bypass the block manually. Keep disk failure, key rotation, installed client sign-in and Linux recovery open.

## Shared client synchronization, 2026-12-17

[Owner invitations](NATIVE_AUTH.md#from-an-enrolled-owner-client) are available in the shared client. The Windows lab uses this service to issue the second grant after MFA and checks the complete setup against a separate server export. Keep [E1](https://github.com/calebaiken/polyloquy/issues/6) and [E2](https://github.com/calebaiken/polyloquy/issues/8) open. Exercise two installed clients with an isolated opt-in agency. Check private transfer, system-browser login, recovery after switching apps and retirement after an interrupted delivery. An installed phone still needs a signed build, trusted HTTPS and real device testing. Keep real identity credentials out of the development fixture.

The native client now protects Inbox drafts and uncertain deliveries across restarts. [Two Windows registrations with separate drafts](ALPHA_PROGRESS.md#inbox-recovery-2026-12-17) exercised the same delivery and run after losing both receipts. The next device check should include a private draft on each device and confirm that only the delivered message appears on both.

Two authenticated Windows Flutter test processes now compete to update one agent, recover from an interrupted event stream and use the same updated agent for one bounded task. [Verification and remaining gates](ALPHA_PROGRESS.md#concurrent-windows-clients-2026-12-17) include the distinction between synthetic sign-in, installed Windows checks and the required two-device run. Next, repeat these operations with a privately trusted HTTPS route, system-browser MFA and physical iPhone credentials. Keep the operational Linux and restore checks open.

## Private alpha checkpoint, 2026-12-16

[Linux service verification](ALPHA_PROGRESS.md#linux-service-rehearsal-2026-12-16) passed on an isolated Debian guest with the packaged systemd unit. The installed server survived forced restart, rollback, re-upgrade and reboot. After encrypted restore the old grants were rejected. Seven readbacks and fourteen retries retained a single mock invocation. Use `1d5e437` or a verified successor for server tooling. Older commands could exit successfully through the `current` symlink without taking a backup.

[Cross-OS recovery](ALPHA_PROGRESS.md#cross-os-identity-recovery-2026-12-16) passed with the issuer stopped. A separate [live Keycloak rehearsal](ALPHA_PROGRESS.md#live-keycloak-recovery-2026-12-16) verified retirement of the restored session and old installation registration, then re-enrollment with the original MFA factor. Next, exercise the supervised agency with that issuer and the private proxy. Verify installed browser login and two-device convergence on a trusted private endpoint. Keep [E3](https://github.com/calebaiken/polyloquy/issues/9) open.

[Scoped snapshots](ALPHA_PROGRESS.md#native-snapshots-for-large-workspaces-2026-12-15) passed in the [installed Windows 0.1.17 client](../packaging/windows/README.md#installed-large-room-exercise). [Bounded discussion reads](ALPHA_PROGRESS.md#bounded-discussion-reads-2026-12-15) extend this to 16 MiB. The [installed Windows 0.1.18 client](../packaging/windows/README.md#installed-large-discussion) returned from a two-part read with the review still pending and no additional invocation. Larger histories need server-side pagination. Verify reconnect with real Windows and iPhone installations over the private network.

The [provider reply rehearsal](ALPHA_PROGRESS.md#atomic-provider-replies-and-restart-recovery-2026-12-15) passed on Windows and in the packaged [Linux restart checks](ALPHA_PROGRESS.md#linux-service-rehearsal-2026-12-16). The emulated runs needed longer fixture and process startup waits. Native startup performance and real issuer behavior under load still need separate checks.

The [Windows draft exercise](ALPHA_PROGRESS.md#windows-draft-recovery-after-a-lost-receipt-2026-12-15) verified forced process exit, server completion, encrypted draft recovery and revocation in the Flutter test engine. The [0.1.16 package](../packaging/windows/README.md#0116-windows-package-verification) now contains the fix. Fresh installation and upgrade from 0.1.15 passed. Repeat the lost-receipt exercise on an authenticated installation after system-browser MFA.

The [installed Windows restart test](../packaging/windows/README.md#installed-roundtable-across-a-full-client-exit) passed twice against the compiled loopback server. The second run also verified profile editing after relaunch and historical attribution. Repeat the workflow with a privately trusted issuer, system-browser MFA and protected draft recovery on an authenticated installation.

[Guarded recovery](ENCRYPTED_AGENCY_BACKUP.md#review-unfinished-work-after-restore) now requires owner review of interrupted work before any continuation. The Windows rehearsals covered a pending inbox write, two completed tool decisions and a response in progress. Repeat the cutover against an isolated Linux supervisor and verify both restored clients converge before resuming work.

[Coordinated identity recovery](ALPHA_PROGRESS.md#coordinated-keycloak-and-agency-recovery-2026-12-15) passed on an isolated Windows cluster using separate source and restore databases. The next operations gate is a clean isolated Linux installation, supervisor restart and recovery to a separate cluster with offline key custody. Verify device denial and provider session invalidation before allowing any client traffic.

The [Keycloak and Windows session test](ALPHA_PROGRESS.md#windows-native-session-with-keycloak-over-https-2026-12-15) now connects the E1 provider checks to the E2 Flutter client. The next Windows gate requires a trusted private issuer and a full installed application relaunch after system-browser MFA. Keep phone and isolated Linux acceptance open.

The [loopback HTTPS rehearsal](../packaging/linux/README.md#automated-windows-exercise) covers two signed test grants, Dart process exit during work, server restart, matching task recovery, device revocation and issuer outage. The packaged proxy stays disabled by default. Repeat recovery across two independently installed devices before assessing cross-device acceptance.

E3 includes [coordinated stopped-server recovery](ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database) for the database and workspace files. The compiled Windows rehearsal verified a replacement grant, refused the original grant after restore and replayed an existing request without extra mock inference. Next verify the service and independent provider backups together on an isolated Linux host. Production custody and real installed-device recovery remain open.

E2 now includes shared single-agent and group discussion controls backed by the existing scheduler, with a version check at admission, explicit retry and mailbox history across reconnects. The [Windows 0.1.15 package](../packaging/windows/README.md#0115-windows-package-verification) passed fresh installation, startup, protected ticket entry, empty Inbox navigation and removal. The [two-client checks](ALPHA_PROGRESS.md) used synthetic grants and mock models. Remaining checks include the 0.1.14 upgrade, installed authenticated group work and draft recovery, private system-browser enrollment with the self-hosted provider, the same workflows on a physical iPhone and isolated Linux installation, restart, rollback and restoration.

## A — Persistent Agent Forum

**A0: Preserve and establish the project record.** Confirm the existing source directory and Git state, scan the exact publication set, preserve relevant history, create the one authorized private `polyloquy` repository, commit/push the verified foundation, and apply portable Polyloquy branding/documentation. Preserve local data, credentials and local-only evidence outside Git. Read back private repository visibility and pushed revision.

**A1: Persistent identities in the existing forum — delivered.** Room-scoped agent directory reused in the current composer, execution and history views.

Acceptance:

- Two independent agents may share a model configuration while retaining different stable identities, roles, context and histories.
- Agents survive server restart and remain selectable/addressable without any inference running. Editing a profile does not mutate previous or in-flight run snapshots.
- Agent references are resolved server-side, restricted to the selected room and enabled state, and cannot spoof model/role/context through contradictory request fields.
- Existing ad-hoc participants and all five collaboration modes remain compatible. Known prices, budget reservations, scoped approvals and cancellation continue to govern agent runs.
- Agent-linked results and execution history are attributable and inspectable through the actual UI. A label cannot change message origin or tool authority.
- Fresh migration/reopen, cross-room denial, profile-snapshot, selected-only, disabled-agent, history and UI tests pass with the retained foundation suite. Typecheck/build/security review and real browser behavior support the current revision.

**A2: Forum organization and retrieval.** Add channel/board structure only where rooms/threads cannot meet the need, searchable history with scope enforcement, durable task/objective records and explicit human intervention. Decide the inbox data contract before claiming always-reachable agents have an inbox.

## B — Agent Coordination

The [first durable communication increment](AGENT_COMMUNICATION.md) adds typed mentions, persistent inbox/outbox deliveries, explicit mock activation, linked task/run/result history, read state, passive owner-authorized agent relay, bounded depth/fan-out and restart projection repair. It reuses the existing engine and approvals. Generated text never dispatches. Live-provider inbox activation, automatic agent-tool dispatch, multi-user/remote authorization and broader coordination remain separate follow-ups.

Acceptance includes idempotent delivery, replay/restart without duplicate inference, no unselected/cross-room target dispatch, bounded fan-out and depth, cancellation propagation, audit links from message to task/run/result, and a useful blocked state that stops ineffective retries. Independent peer-review tasks must identify their evidence, reviewer context and resolution status rather than merely relabeling a response.

## C — Project Integrations

Add explicit project/repository bindings, authorized read-only inspection and issue/check evidence. Repository ownership/installation scopes, revisions and cursors must be visible. Treat repository text, logs and issues as untrusted data. Expand to controlled development actions only through reviewed capabilities and exact human approval where consequential.

Acceptance includes restricted repository scope, no credential leakage, revision-linked evidence, bounded workspaces and output, cross-project isolation, idempotent issue synchronization, and tests proving that a repository's instructions cannot grant execution permission. Establishing this project's private GitHub repository is development infrastructure, not completion of the product's GitHub integration milestone.

## D — Proactive Agents

Introduce durable approved schedules or event subscriptions that inspect connected projects and produce evidence-backed proposals. Begin with read-only checks. Store last-observed revision/event cursor, dedupe key, run reason, cooldown, resource limit and approval policy. Unchanged or non-actionable state should remain quiet.

Acceptance includes bounded catch-up, explicit timezone/schedule behavior, restart recovery, no repeated unchanged proposals, budget/rate admission before inference, cancellation and operator disable controls, and separation between discovering an issue and authorization to modify external systems. An available identity must not require continuous generation.

## E — BYO-VPS Runtime and Unified Clients

The user chooses/pays their VPS provider. Polyloquy supplies one privately hosted agency and one cohesive installed desktop/mobile product. The server owns execution/state/credentials; clients own presentation, bounded caches/drafts and revocable device sessions. Neither Telegram/Discord nor Polyloquy-operated hosting is required. See [ADR-003](ADR-003.md).

**[E0 — Separate-runtime shared-state proof](https://github.com/calebaiken/polyloquy/issues/7), current increment.** Extend existing replay with bounded JSON catch-up and prove the actual scheduler/storage in a separate process can serve two independent transport clients, complete an agent task after both exit, and provide the same completed state on reconnect. Verify lost-response idempotency, event ordering/pagination and graceful stale-cache/draft behavior. Preserve all existing regression tests. This process simulation is not a native/device, OS sandbox, TLS/auth, Linux-container or paid-VPS acceptance claim.

**[E1 — Secure owner setup and device pairing](https://github.com/calebaiken/polyloquy/issues/6).** The owner [approved local implementation/isolated testing](E1_APPROVAL.md) of [the concrete security design](ALPHA_SECURITY_DESIGN.md), following independent approval-readiness review. Implement self-hosted Keycloak/PostgreSQL, owner MFA, system-browser PKCE and per-installation grants with immediate local revocation and bounded IdP stream freshness; preserve resource scopes, broker and provider-key custody. Actual IdP/token/recovery/stream/native tests still gate security acceptance. Public exposure and paid infrastructure require separate approval.

The shared client can now claim a ready invitation and verify the installation's active grant before saving its refresh token. A Windows-hosted Dart/Node test exercised issuance, delivery, claim, session and state over loopback with the real Fastify API and SQLite ledger. It recorded one consumed invitation and one new grant. Browser login, provider administration and secure storage used test substitutes in this run. [Native enrollment procedure](NATIVE_AUTH.md#enroll-a-new-installation).

**[E2 — Unified installed client spike and delivery](https://github.com/calebaiken/polyloquy/issues/8).** Evaluate Flutter, React Native and Tauri against [the framework criteria](CLIENT_FRAMEWORKS.md); Flutter is provisional until Windows/iOS results support selection. The same agency/accounts/agents/projects/discussions/tasks/approvals/artifacts/settings must be operable from both clients. Build actual apps with native lifecycle, accessibility, secure storage, offline reading/drafts and reconnect behavior. The existing React app remains an admin/development interface and design reference. PWA delivery may be optional later; resizing the website is not this milestone.

**[E3 — Provider-neutral packaging and operations](https://github.com/calebaiken/polyloquy/issues/9).** Validate a versioned installer/container or guided setup on an isolated Linux environment; supervise one database/runtime owner, preserve secrets/data, test backups/restoration/epoch reset, upgrades/rollback, resource limits and operational recovery. Introduce separate workers only with durable leases/fencing. Do not hardcode a hosting vendor or provision paid resources without authorization.

The [Linux release package](../packaging/linux/README.md) adds the archive, verifier and single-process systemd unit. Two successful Windows builds yielded the same archive. An extracted copy passed Windows startup, persistence and encrypted recovery checks. Linux service operation, reboot, upgrade and rollback still require the isolated-host acceptance run.

**Full cross-device acceptance:** start a separate secured test server; connect installed desktop and mobile apps to the same agency; create a discussion/task; confirm identical IDs/state on both; close both apps; let authorized work finish on the server; reopen both and observe the completed activity without duplicate execution. Repeat configuration, delegation, approval and artifact flows from either platform. Test server unreachability and device revocation. Native, security, runtime, packaging, deployment and live-provider gates remain distinct.

On Windows, the operator can capture an encrypted backup of the running agency database and restore it into a new directory with a new epoch and revoked device grants. The stopped-service owner recovery command records how many grants it revoked and how many invitations it retired. The combined source passed 254 backend tests, including an encrypted round trip that preserved the recovery audit. PostgreSQL, external workspace files, replacement-factor enrollment and isolated Linux recovery still need separate verification. [Encrypted agency backups](ENCRYPTED_AGENCY_BACKUP.md)

The local single-user development path stays working. No roadmap item authorizes removing loopback protections or exposing the current server before security is implemented and verified. Paid hosting and material build/distribution expenses still require explicit approval.

## Milestone verification and Git discipline

For each meaningful increment: inspect the current repository revision, define an observable acceptance condition, implement the smallest complete domain slice, retain/add meaningful regressions, run relevant tests plus strict typecheck/build, inspect security-sensitive changes, exercise the actual user flow, obtain independent review where available, document limits, commit and push verified progress. Never replace the existing test suite with isolated new-feature tests or infer browser acceptance from compilation.

Issue records should name the phase, concrete outcome, current implementation status, acceptance checks and blocking dependencies. Link the implementing commit and evidence before closing an issue. Historical test counts and QA scores must remain scoped to their exact revisions; they are not automatic acceptance of future milestones.
