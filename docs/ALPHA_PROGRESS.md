# Private-cloud alpha development record

Authoritative request: user-pasted first-functional-private-cloud-alpha goal, 2026-10-28. Existing private repository and history remain authoritative. Starting revision: `2e29d2f7a65536e0a585fd33aec366326d69979a`; local tree clean and remote main matched at inspection. No separate project is created.

## Execution order and gates

1. Refresh foundation verification and retain raw resource/test failures separately from historical 77-test success.
2. [E1 design approved](E1_APPROVAL.md) by the owner for local implementation/isolated testing after independent9.1/10 approval-readiness review. API/stream authentication and durable cleanup now have local component evidence; full E1 remains open. Public exposure/paid/tool-authority gates are separate.
3. Implement a complete bounded durable inbox/task increment using deterministic mocks, existing stable agents, scheduler, approvals and budgets. Text mentions are data, not dispatch permission; delivery and explicit activation remain separate.
4. Probe existing native/Linux toolchains and measured resource headroom. Build the smallest real Windows/phone shared-client spike possible; report exact installation, iOS hardware/signing and isolated Linux gates separately. No paid service or system reboot follows automatically.
5. Commit/push only verified increments, update issues 3/6/8/9, retain actionable evidence and select the next safe increment. Authentication, native/mobile and Linux acceptance remain open until their actual tests pass.

## Acceptance ledger

### Windows 0.1.18 and release verification, 2026-12-15

Client and server source `125fbd86f32e621550f4c70860203f235084079a` passed [Windows installation, upgrade and two-part discussion reads](../packaging/windows/README.md#0118-windows-package-verification). Build 19 is unsigned. The test compared the same saved reply before and after the archive visit. The agency recorded two archive reads and no additional work. A separate Python check matched the Activity IDs with the stopped database. Detailed receipts stay local in `../windows-018/` and `docs/local/large-thread-1215/`.

Two clean server builds produced SHA-256 `e7f8d090ee97c296d1d14beb4cde749b78d259a8a0ef7fb028d3c06e5c2dab9c`, with 54 files and 75 locked production packages. Schema versions 1, 2 and 3 passed independent verification. Missing, changed and mismatched proxy configurations and a future schema were rejected. The local npm cache lacked a required dependency. Installation from the lockfile succeeded with lifecycle scripts disabled. The extracted server on Windows passed the loopback HTTPS run with 80 intact messages, two authorization checks, one invocation after restart and two matching readbacks. The revoked installation and the offline issuer both returned 401. No Linux service was installed.

Next, exercise the installed Windows browser flow against a trusted private agency and real owner MFA. Use a signed iPhone build on a physical device for cross-device convergence and an independent Linux host for deployment, reboot and recovery. This Windows PC reports WSL is absent. Larger histories still need a storage-level solution above the 16 MiB transfer limit. UI changes remain on hold.

### Bounded discussion reads, 2026-12-15

Opening the archive itself reproduced a 4 MiB client failure with 23 reports of 96,000 multibyte characters each. The same Flutter and compiled agency exercise now reads all reports, preserves the outstanding action and recovers the smaller discussion's draft. Reads never resubmit work.

The 0.1.18 client asks for aligned 4 MiB byte ranges on the versioned native view. Responses that fit still use HTTP 200. Larger responses use HTTP 206 and a strong SHA-256 ETag over the complete JSON including its event cursor. Each subsequent request repeats authorization and sends the tag in `If-Match`. The client checks contiguous offsets, size, tag and digest before decoding a single UTF-8 document. A changed snapshot returns 412 and forces a fresh read. The app stops automatic retries on 413. Legacy requests remain supported. The transfer limit is 16 MiB. The server still serializes the selected snapshot once per request, including before rejecting oversized content. Longer histories will require pagination at the storage layer.

A 9,226,613-byte server fixture returned 4,194,304, 4,194,304 and 838,005 bytes. The Dart suite covers split UTF-8, mixups, corruption, truncation and authorization loss. The original loopback nginx configuration stripped both request headers, reproducing a second failure through HTTPS. Schema 3 pins the configuration that forwards them. On Windows the corrected proxy, compiled server and Dart reader preserved all 80 messages with two independent synthetic issuer checks. The two-client restart exercise retained one invocation, one charge and one result. Local evidence lives under `docs/local/large-thread-1215/`. No public listener, system trust change or new tool authority was introduced.

The TypeScript and web builds, strict Dart analysis, 168 Flutter tests and 304 Node tests passed. The first full Flutter run exposed a missing HTTP header implementation in the profile-editor test double. It now checks the native request headers. The original and corrected results are retained separately.

### Windows 0.1.17 release and installed snapshot verification, 2026-12-15

The [unsigned MSI and verification procedure](../packaging/windows/README.md#0117-windows-package-verification) cover a standard-user fresh installation and upgrade from the pinned 0.1.16 package. Both passed the protected ticket, Inbox and lifecycle checks. The build recovered from nine incomplete release copies. Independent inspection verified every file in the embedded cabinet.

In a separate installed launch, the full room response used 4,438,445 bytes. The updated native request used 6,664 bytes for Orbit notes and 2,217,314 bytes for Report archive. The app displayed a saved mock answer, then a paused run with one review control and 23 report controls, then the same answer again. All four room reads during the launch used `native-v1`. The stopped SQLite database matched both displayed run IDs, all 23 complete reports, one pending approval and one prior mock invocation. The event cursor remained at 90. Eight altered evidence checks failed as expected. The test agency used loopback development mode. Installed private HTTPS sign-in and cross-device recovery remain open.

### Native snapshots for large workspaces, 2026-12-15

A room containing 23 approved 96,000-character reports and an outstanding request previously exceeded the native 4 MiB response limit even when opening a different discussion. The original failure was reproduced in the Flutter model against Fastify and SQLite.

Deploy the server before the updated client. The app requests `/api/state?protocolVersion=1&view=native-v1` with the current room and discussion where applicable. It keeps room-wide run status, participant attribution and the model identities used by controls. Only the selected discussion carries full runs, jobs, usage, artifacts and pending approvals. The server filters those details in SQLite. Resolved approvals remain in storage. The client validates the view, parent runs and scope. A server that ignores the optional parameter still returns the original full snapshot. Web and unversioned reads keep the full format.

In the server fixture, the same read fell from 4,436,903 to 4,928 bytes. The room directory used 2,834 bytes. Two Flutter clients exercised the large room, pending action, complete reports and draft recovery with synthetic grants. In a separate Windows loopback run, two standalone Dart processes read the compiled server, rejected the oversized legacy response, recovered 23 distinct reports and the same pending approval, then reread the smaller discussion. The event cursor stayed fixed and model invocations stayed at zero.

All 303 Node tests and 167 Flutter tests passed on Windows. Strict Dart analysis, TypeScript checks and the production build passed. These checks cover local synchronization. One very large selected discussion or room directory can still exceed the unchanged cap. Pagination, trusted cross-device HTTPS and physical iPhone acceptance remain open.

### Atomic provider replies and restart recovery, 2026-12-15

The compiled server previously exposed a completed message and two approval events when a SQLite failure prevented an inbox job from saving its tool mapping. The job failed, leaving a denied row. When paused before the write, a failed job could instead leave requests pending indefinitely. A real process exit during the first request also left one approval on disk.

The server still records usage before publishing a response. A second SQLite transaction commits the final message with the job, its tool mappings and requests, or its artifact and any delegated work. Observers see the whole batch after commit. If a later write fails, the failed attempt keeps its usage and the message is interrupted. Failure handling rereads the original job and never treats a local publication failure after settlement as a retryable provider error.

* [Transaction tests](../tests/orchestration-transactions.test.ts) cover failed second requests, lost job mappings, rejected artifacts, successful publication, exact usage and event replay. The [process test](../tests/crash.test.ts) reads the WAL from another process while the writer is suspended. The first approval is invisible, usage is present and the last visible reply is still streaming. A forced exit and restart retain the known charge once. A separate streaming crash retains an estimate. Both require an explicit resume.
* The [compiled rehearsal](../scripts/verify-inbox-restart.mjs) first completed a paused task once across restart. A second task hit an injected mapping failure. Two concurrent HTTP retries recovered the same failed task. Both snapshot reads agreed with each other and the earlier history. There was one invocation and one usage record per task. The failed one had no approval, approval event, completed reply, artifact or result communication. Independent SQLite reads checked integrity, foreign keys, task links and the 24 and 15 events for the respective runs.
* Reopening a synthetic database twice with the verified `3c7dc18` distribution retained two orphaned requests. The updated runtime denied those two on first start, preserved the manual request and a valid waiting job, and produced no additional changes on the second start. Earlier audit events remain historical records. No provider invocation or tool action occurred during recovery.

The production build and all 302 Node tests passed with zero skips. The sandbox denied a hard link in an isolation fixture. On the host, seven HTTPS cases initially refused the injected `NODE_OPTIONS` setting. Running `node --max-old-space-size=512 --import tsx --test --test-concurrency=1 tests/*.test.ts` with the normal environment passed the entire suite without changing the HTTPS guard. These Windows checks used deterministic mock providers and disposable local data. Repeat the recovery and concurrent client checks under Linux supervision and on both authenticated installations.

### Windows 0.1.16 installation and upgrade, 2026-12-15

The [unsigned x64 package](../packaging/windows/README.md#0116-windows-package-verification) includes the encrypted draft retention change in build 17. Strict Dart analysis and all 165 tests in 25 files passed using the standard Flutter runner with concurrency one. Five packaging tests passed, including an actual Git archive and tampered source. An earlier mock-based test process crashed during interpreter shutdown. Importing the mock library alone reproduced the crash on this host. The Git-based suite exited normally.

* The first release copy exhausted disk space. The new preflight rejected eight empty files and a short Flutter DLL despite a successful build exit. After a forced CMake Runtime install, all 14 copied files matched their build inputs. A separate reader verified the MSI tables, the embedded cabinet, 15 ZIP files and three additional Microsoft runtime libraries.
* Initial checks relying only on the active outer window failed for ticket entry and Inbox. The verifier now observes keyboard focus on the owned Flutter view as well. The application and authentication flow are unchanged. Both a fresh install and a 0.1.15 upgrade passed collision protection, 18 installed hashes, Start launch, app-local runtime checks, generated ticket entry and replacement, cancellation, empty Inbox, return to Conversation, clean exit and uninstall. The upgrade retired the old registration and retained an unrelated file.
* The earlier 0.1.14 to 0.1.15 rehearsal remains open. The next Windows check needs a privately trusted issuer for installed system-browser MFA, protected draft recovery across exit and server-side revocation. The Windows results leave physical iPhone and isolated Linux acceptance open.

### Windows draft recovery after a lost receipt, 2026-12-15

The [Windows process test](../packaging/windows/README.md#protected-draft-recovery-in-flutter-processes) ran twice on the updated client source. Each exercise used five Windows Flutter engine processes, real Credential Manager entries confined to a fresh test name, a separate Fastify server with SQLite, signed synthetic access tokens and one deterministic mock job. The test supplied the sign-in and renewal exchanges. No design, trust or permission changes were made.

* A competing process failed to acquire the lease. After accepting the original POST, the fixture returned HTTP 503 in place of its 201 receipt. The client suppressed the submitted text from drafts, saved a different unsent edit and was terminated with the lease held.
* The two jobs completed 2.246 and 2.277 seconds after their writers exited. A second SQLite connection verified the request, job, usage, reply and artifact against the same completed run in each case. Each server saw just one client write. The independent checker rejected all 17 modified SQLite cases, including duplicate usage, a foreign reply and invalid completion times.
* A new process read the encrypted file without network traffic or authority, restored the synthetic session and recovered the newer draft only in its original discussion. The test used the owner grant to revoke the other installation through the server API. Its cached view remained readable offline until contact. HTTP 401 cleared the key and ciphertext before local sign-out. The last process confirmed empty storage and no renewal attempt.

A separate pressure case exposed a silent loss of seven out of eight drafts. One thread's 128 long messages used nearly the entire file. Reserving draft space first recovered all eight and retained the latest 89 messages in 523,953 sealed bytes. An unrepresentable set of escaped drafts failed the write and preserved the prior ciphertext byte for byte. The 512 KiB plaintext limit, file format, encryption and expiry are unchanged.

Strict Dart analysis passed. Disk pressure prevented the usual Flutter command. A local one-kernel runner used the pinned Flutter engine, existing shader assets and test_api to run each of the 25 test files in its own process. All 165 tests passed with no skips. A premature HTTP test binding and a missing shader flag were corrected in the runner before the full run. The later 0.1.16 check above covers the standard suite and packaging. The earlier 0.1.15 installer predates this fix. Installed browser MFA, production certificate trust, iPhone convergence and isolated Linux verification remain open.

### Installed Windows discussion and profile history, 2026-12-15

The [two-launch exercise](../packaging/windows/README.md#installed-roundtable-across-a-full-client-exit) addressed the earlier Windows check that stopped before submission. Both runs used the original unsigned 0.1.15 MSI, a fresh disposable database and the compiled server from `3c7dc18`. The 29 compiled server and shared files matched the verified archive. Both used the local development connection. There were no app design or production changes.

| Measured on Windows | First installation | Second installation |
| --- | ---: | ---: |
| Client exit to server completion | 4.684 s | 4.709 s |
| Completion to second Start launch | 9.471 s | 9.421 s |
| Mock calls / usage rows / artifacts | 4 / 4 / 4 | 4 / 4 / 4 |

The installed client selected Reviewer then Analyst, reversing the directory order. Both used mock-alpha. Each second process displayed the original prompt and the four completed replies, the matching run ID and four artifacts. The first fixture limited admission to one submission. The second counted attempts and passed identical retries through to the production idempotency check. It observed one attempt, one accepted request and no automatic retry. The versioned profile edit in the second client kept the Analyst ID and changed its label to Analyst prime at version 2. Historical replies still showed Analyst v1 and original artifact names.

The independent SQLite inspection matched the ID shown in Activity and found all four completed usage records and matching artifact texts between process lifetimes. It refused 17 altered cases including a stale version, modified reply attribution, extra attempt, unmatched usage, wrong edit time and early or late completion. Both test installers checked 18 files twice. All four app processes exited normally. Each fixture stopped and the installation, registration and shortcut were absent on final inspection.

Next verify a full installed relaunch with system-browser MFA, an independently trusted private endpoint and protected drafts. The loopback connection intentionally keeps drafts in memory. Continue to require physical iPhone convergence, isolated Linux supervision and the original 0.1.14 MSI for the upgrade rehearsal.

### Unfinished work after restore, 2026-12-15

A snapshot taken between a committed tool decision and the next scheduler tick could start a second model call on restore. With one accepted and one declined tool action, the original completed both continuations after capture. The restored process made two more calls in the failing test. All providers in this rehearsal were deterministic mocks.

Guarded restores now interrupt runnable, paused and approval-waiting work in the epoch transaction. A single store operation commits each run update with its replay event. A forced failure in the final epoch audit left the original grants, runs and cursor intact and published no events. Ordinary grant rotation retains current work.

- The regression now measures zero calls on restore or request replay. Explicitly resuming one decided run made one call. A pending action required a fresh decision. The Windows production build, 21 focused tests and all 296 Node tests passed with no skips.
- The [sealed recovery rehearsal](../scripts/verify-sealed-recovery.mjs) ran separate compiled server processes with a synthetic HTTPS issuer. A replacement device saw the same interrupted task after replaying delivery and activation. Approval before resume returned 409. Cancellation retained one invocation and no file write. The completed room kept its exact file, history and usage.
- The [interruption rehearsal](../scripts/verify-restore-interruption.mjs) used the compiled guarded operator on a separate SQLite snapshot. The original finished both jobs and wrote one file after capture. Two restored scheduler starts and four resubmissions produced zero calls and zero writes. The partial response and one estimated charge survived both starts.

Repeat these checks under the isolated Linux supervisor with a separately provisioned provider. Inspect external usage before a manual resume. The snapshot cannot establish the fate of work after capture. Full installed Windows browser MFA, physical iPhone and Linux acceptance remain open.

### Coordinated Keycloak and agency recovery, 2026-12-15

The [backup operator](ENCRYPTED_AGENCY_BACKUP.md#recover-the-agency-and-its-identity-database-together) now supports a single sealed recovery point for the stopped SQLite agency, its room files and the dedicated PostgreSQL identity database. The identity format requires a matching restore command. The CLI checks offline status, restricted database ownership, the TLS issuer, owner UUID, OTP credential and API client. Restore requires a separate empty database, rotates the epoch and revokes copied grants. Keep both services isolated until a trusted operator invalidates restored provider sessions and reconciles clients. PostgreSQL commit and final filesystem publication remain separate failure boundaries.

The [Windows rehearsal](POSTGRES_IDENTITY_LAB.md#coordinated-postgresql-and-agency-recovery-rehearsal) passed nine live checks using a fresh private cluster, two databases, Keycloak 26.8.2 and PostgreSQL 18.6. The original service stayed stopped. Three owned Java children ran in sequence and were deliberately terminated. The fresh cluster completed fast shutdown and reported status 3. Both copies of the generated realm were removed. A follow-up found no remaining owned process, PID file or service listener.

- Capture refused a connected provider. Restore refused a wrong digest, a workspace-only reader opening the identity archive, a different subject and a populated database.
- Before provider logout, Keycloak still reported the earlier token active. The restored API returned 401 for that device even with the new epoch. After operator logout the prior refresh returned 400 and the copied client session count was zero. A new installation authenticated with the restored owner and TOTP enrollment. The previous epoch and replayed approval both returned 409.
- An independent in-memory inspection verified the 266,052-byte PostgreSQL dump inventory and content digests, nine matching SQLite tables, the original file bytes, the changed epoch and replacement device binding. Resubmitting the original request retained one run, two usage rows and one artifact. No additional inference was observed.
- The Windows production build and 18 focused recovery tests passed. The first full run passed 287 of 294 tests. The memory cap in `NODE_OPTIONS` tripped the HTTPS environment check in seven cases. Supplying the cap only on the command line preserved the guard. All eight HTTPS tests then passed, followed by 294 of 294 Node tests with no skips. The npm audit reported zero advisories for the locked packages. All data, credentials and approval actions were synthetic. The test retained its private local files for evidence and did not change system certificate trust.

Next, execute the packaged procedure on an isolated Linux host with separately protected keys. Include supervisor restart, stale installations, interrupted publication, rollback and recovery with a separately provisioned cluster. Verify an installed Windows browser session and later a physical iPhone before accepting cross-device recovery. No public endpoint or real provider account was used.

### Windows native session with Keycloak over HTTPS, 2026-12-15

[Reproduction and prerequisites](POSTGRES_IDENTITY_LAB.md#native-windows-sign-in-over-loopback-https) cover a disposable Windows lab. The [Flutter test](../clients/polyloquy/integration_lab/live_identity_test.dart) used the shared OIDC driver, real Windows callback listener, Credential Manager and encrypted draft cache. A form driver entered synthetic factors in place of launching the system browser. Keycloak 26.8.2 and nginx 1.30.9 served HTTPS on loopback with temporary process trust. PostgreSQL 18.6 used local SCRAM without TLS. No system trust settings, production credentials, application screens or installer contents changed.

- The initial attempt stopped before the browser step with a 271-character test cache directory. It gave a generic authentication failure. The revised test uses a shorter private path. The path length may have contributed, but the exact cause was unconfirmed. Preserve the failure separately from subsequent runs.
- The final run refused an untrusted agency certificate. After explicit test trust, the anonymous request returned 401. Password alone yielded no code. TOTP enrollment, S256 PKCE, the real loopback callback and signed-in API access succeeded with the realm TLS requirement enabled. The larger protected session record occupied 1,506 of 2,560 bytes.
- A new session object opened the draft before authentication, then restored online with a different refresh token. The same access token returned 200 before logout and 401 afterward. Both credential targets and encrypted cached data were cleared. The agency retained one room, one thread, zero submitted messages, zero model runs, zero tasks and zero usage records.
- Before provider cleanup, SQLite recorded a revoked installation with pending work. After the API closed, the existing worker reopened that database, verified the binding, disabled and retired the generated client, then verified absence. A separate SQL read found four completed steps. The provider client session count fell from one to zero while its realm still existed. Independent SQL readback found zero remaining realm rows across all five attempted fixtures.
- The separate HTTPS protocol driver passed 16 of 16 checks. It observed a 52 ms local revocation cutoff and a 1,042 ms identity logout cutoff. Across the controlled lost-response test, one targeted provider session became zero and both peer sessions remained. Peer refresh and API access succeeded. These timings are single observations.
- After the tests, the owned Java process was terminated deliberately with exit -1 and the foreground wrapper returned 1. PostgreSQL fast stop returned 0 and its status returned 3. The follow-up found no owned process or remaining lab listener. Graceful Java shutdown is unverified.

The compact staging helper matched all 2,418 files against a detached inventory. Three offline staging tests passed after detecting and rejecting ZIP names normalized by Windows. A fresh check of all three vendor indexes matched the selected inventory. The targeted Node suite passed 55 tests with zero skips, including three tests of the form and retirement guards. The separate two-client nginx rehearsal retained one mock invocation through restart and two repeated activations. The focused Flutter suite passed all 48 tests. The live test passed formatting and analysis.

Continue with a trusted private test endpoint and installed Windows system-browser MFA, then validate refresh after relaunch, revocation from a second installation and recovery with the real identity database. Keep physical iPhone, isolated Linux deployment and restore, production trust, signing and real provider operations open. The design hold remains in force.

### Two Dart processes through loopback HTTPS, 2026-12-15

The [HTTPS exercise](../scripts/verify-loopback-https.mjs) uses the [packaged nginx configuration](../packaging/linux/README.md#rehearse-the-native-api-over-https-on-one-host), the compiled OIDC entrypoint and the shared Dart pairing, snapshot and event-stream code. Separate per-installation tokens come from a synthetic HTTPS issuer and enter the clients over private pipes. The process harness supplies test authorization in place of browser login. No installed UI, persistent secure storage, external network listener or physical second device participates.

On Windows the preflight passed. The wrong certificate trust, mismatched name or authority, browser origin, anonymous session and non-API route were refused. A live event delivered a passive work request. After explicit activation, both Dart processes exited while SQLite still showed running work. An independent read observed completion with one invocation, one usage row, one artifact and one result. The server restarted before two new client processes recovered matching messages, tasks, jobs and results. Both repeated activations returned the completed task with no change in execution records.

Each interruption check required a real stream frame and a subsequent successful introspection renewal. Revocation closed the selected stream and its next session request returned 401 while the other grant still read the result. Stopping the issuer then interrupted the remaining stream and the next session request also returned 401. The proxy log check found neither test token nor the unique work marker. Keep installed browser MFA, trusted private networking, recovery with the actual provider and database, physical iPhone and isolated Linux acceptance open.

### Coordinated agency and workspace recovery, 2026-12-15

The [stopped-server commands](ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database) seal the database and standard room files together. Online database-only capture remains available. The production build and all 292 Node tests passed on Windows with zero skips. The [recovery tests](../tests/workspace-recovery.test.ts) include multiple rooms, empty directories, binary files across chunk boundaries, an active server lock, links, damaged inventories, wrong bindings and preservation of an unrelated file added during restore.

The [process rehearsal](../scripts/verify-sealed-recovery.mjs) ran the compiled OIDC entrypoint against a temporary HTTPS identity fixture and a mock model. The original server refused anonymous access (401). An approved write produced one file. A separate inspection of the decrypted inventory verified its bytes and the database digest. A new process serving the restored directory refused the old device (401) and the old epoch on a replacement grant (409). The replacement read the same run, job, messages, usage, artifact and approval. Repeating the original submission preserved the two recorded invocations. Repeating the decision returned 409 and left file contents and modification time unchanged.

Keep real Keycloak and PostgreSQL restoration, system-browser MFA, protected secret custody, installed Windows and iPhone convergence and isolated Linux service lifecycle checks open. On an authorized Linux host, repeat the package rehearsal, verify ownership and systemd recovery, then restore the independently backed-up provider and agency together. The fixture exercises signed credentials without live provider enrollment.

### Windows installation and server recovery, 2026-12-15

The [0.1.15 installer](../packaging/windows/README.md#0115-windows-package-verification) uses application revision `f382d390e5d06f76aa41a248371c13167d6d810b` and packaging revision `367811e97bc82dcd5d88306e5b6c680e80813981`. Fresh installation, file identity, Start launch, app-local runtimes, protected ticket interaction, empty Inbox navigation, exit and removal passed. A second Start launch connected to the packaged loopback server. The test selected a workspace, a discussion, two agents in reverse directory order and a four-call roundtable plan. The window was minimized before submission. SQLite contained zero runs, jobs and usage rows afterward. Both test installations were removed and the fixture server stopped. The MSI remains unsigned.

The Windows SDK was restored from a SHA-256 verified Flutter 3.47.8 archive. The release used a short path, the locked dependency graph and three project-local plugin junctions after the Windows symlink check failed. All 116 staged source files matched the application revision. The server archive for that revision built identically twice on Windows. After extraction with 75 locked production packages, the restart exercise recovered one paused task through two forced process stops with one invocation, one usage record, one artifact and one result.

The next server revision commits cancellation and resume state atomically and accounts for a provider interrupted just after cancellation. Four failure cases reproduced on the prior version. The corrected server passed all 286 Node tests with zero skips, the production build and all four [shared-client interoperability tests](../clients/polyloquy/test/inbox_interop_test.dart). The [cancellation exercise](../scripts/verify-cancel-restart.mjs) observed one outstanding reservation before restart, one estimated usage row afterward and no new invocation or event on the second replay. The [recovery benchmark](../scripts/benchmark-recovery.mjs) used 2,500 settled synthetic runs on Windows with Node 24.17.0. Across five samples after warmup, median in-memory recovery dropped from 690.63 ms to 10.32 ms and SQLite statement preparations from 5,003 to 3. This excludes disk and service startup time.

Open checks include a real 0.1.14 upgrade using the original MSI, installed group submission, agent editing and cold draft restoration, private HTTPS enrollment and system-browser sign-in against the self-hosted provider, physical iPhone installation and reconnection, and isolated Linux service startup, upgrade, rollback and restore. UI changes are on hold at the owner's request.

### Native group discussions and mailbox recovery, 2026-12-15

The shared 0.1.15 client uses one immutable [run plan](../clients/polyloquy/lib/agency_run_plan.dart) for single agents, panels, roundtables, debates and one-level delegation. It validates the returned participants, versions, mock models and invocation limits. The server checks the entire proposed group before admission. A previously admitted key still identifies its original run after a profile change. Existing approval rules and tool powers are unchanged. Updated inboxes start with the latest 25 messages and keep older pages anchored during refresh.

Two synthetic device grants used the Flutter client against a separate Fastify and SQLite service. Two agents sharing one mock model completed a panel, debate, delegation and roundtable with 2, 5, 3 and 4 invocations respectively. The final roundtable was in flight at disconnect and finished without further client requests. Reopening, renaming one profile and replaying the original command preserved the four runs, four request records, 14 jobs, 14 usage records and 14 artifacts. Both clients read matching messages and execution state. Historical labels retained the original profile versions. A second exercise placed 26 notes before an explicit work request and recovered one result while those notes stayed passive.

Windows host verification passed 281 Node tests, 163 serial Flutter tests, Flutter analysis, the server/web build and npm audit. The restricted shell had refused filesystem operations in the original run. Repeating the same suite on the host passed without skips. The Dart group and mailbox widgets were exercised at test viewport sizes. Actual installed use, system-browser sign-in, physical iPhone operation and isolated Linux deployment require their separate evidence. See [the native guide](../clients/polyloquy/README.md#starting-a-discussion) for call limits and compatibility.

### Interrupted task controls and dispatch limits

An invocation that settles during a pause now produces one inbox result after resume, including after a restart. Control handlers reload the durable task because the scheduler can publish a result before returning. The scheduler checks the saved job and run before reserving an invocation. A blocked run stays blocked if a sibling fails late or the server shuts down. No migration rewrites previously recorded results.

Five focused regressions failed on `2944dac` and passed with the fix. Two distinct device registrations using signed synthetic tokens agreed on replay and the same result over loopback HTTP. After revocation and another restart, the retired device received HTTP 401 on retry and the active device retrieved the original task. A separate [restart drill](AGENT_COMMUNICATION.md#pause-restart-and-resume) reproduced two results from one invocation in the previous packaged server. The fixed compiled entrypoint survived two forced restarts with one invocation, one usage record, one artifact and one result. All 279 Node tests passed with zero skips. The production build and dependency audit passed on Windows.

These checks use deterministic mock inference. They leave real provider login, installed Windows and iPhone convergence, and isolated Linux service recovery open.

### Runtime and web performance on Windows

The inbox reads the page of communications first, then fetches its deliveries, tasks and run states together. A stale task still goes through the existing repair path. Room snapshots select jobs through their parent runs. The scheduler checks the single writer's SQLite change count on idle polls, wakes when a retry is due, and visits shared job ancestors once when building a context. The web client indexes authors, jobs and usage for each snapshot.

On Windows with Node 24.17.0, the same [benchmark](../scripts/benchmark-runtime.mjs) and updated lockfile ran against `60199a1` and the revised implementation. Each read used a warm-up and nine timed samples on in-memory SQLite. The fixture included 1,200 interleaved communications and 1,200 historical jobs. Timings describe this fixture only. The counts measure calls to SQLite's statement preparation API.

| Read | Baseline median | Revised median | Baseline prepares | Revised prepares |
| --- | ---: | ---: | ---: | ---: |
| 100 inbox items | 361.91 ms | 1.69 ms | 103 | 4 |
| 100 inbox items with settled tasks | 350.67 ms | 2.27 ms | 403 | 4 |
| Room state with 120 jobs | 16.23 ms | 2.41 ms | 1,227 | 11 |

Both versions returned identical hashes for both pages and the snapshot's runs and jobs. A four-round, four-participant mock run made 16 invocations on each version. SQL preparations fell from 2,314 to 589. A separate comparison of the compiled server with the baseline matched 276 mailbox pages and nine full snapshots across three rooms with zero events emitted by those reads.

After updating the transitive locks for `glob`, `minimatch`, `brace-expansion` and `ws`, a clean install passed all 275 Node tests with zero skips. The production build passed strict TypeScript checks and compiled the server and web app. The npm audit reported zero known vulnerabilities. The Windows credential-vault test failed once on the original checkout and passed on the focused rerun and both subsequent full runs. The original HTTPS checks rejected the test runner's `NODE_OPTIONS`. Moving the heap limit to the Node command line preserved the environment check.

Run `node --import tsx scripts/benchmark-runtime.mjs` after installing the locked dependencies. To compare revisions, run the same script with each version's `server` and `shared` trees and the same dependency installation. Live model performance, installed device sync and isolated Linux service behavior require their own checks.

### Windows 0.1.14 package verification

The unsigned Windows x64 `0.1.14` MSI (build `15`, `13,258,752` bytes, SHA-256 `73fc5eead61821c1ed8ab373abf17708312698cfaff291f117f02119063b906e`) packages application revision `cb4806ffa02a137db3fef6c0d53501c181a5245b` (packaging revision `c4291f564a66548266710e98f977331037a7e61b`), including versioned mock-agent profile editing and newer-draft preservation during uncertain submissions. Independent MSI and cabinet readback matched all 18 embedded files (15 application files and three Authenticode-valid Microsoft CRT DLLs) and verified the upgrade rule against the pinned `0.1.13` MSI. Standard-user fresh installation (`PASS_PACKAGE_LIFECYCLE`), upgrade from `0.1.13` (`PASS_PACKAGE_LIFECYCLE`), Start-menu launch (`PASS_START_LAUNCH`, responsive `polyloquy` window loading all three app-local CRT DLLs and exiting with code 0), directory/shortcut collision refusal (`1603`), and clean uninstall (`finalProductState: -1`) passed. Installed profile-editor and draft-preservation loopback checks, attended foreground ticket entry, authenticated private HTTPS browser sign-in, and physical iPhone acceptance remain open. [Windows package evidence](../packaging/windows/README.md#0114-windows-package-verification)

### Preserve a newer unsent draft during an uncertain submission

The encrypted discussion cache keeps a newer unsent draft when an older request in the same discussion has an uncertain response. An explicit retry uses the older request's original key and payload. In the Windows loopback regression, the newer draft survived a delayed cache write, reconnect, retry and fresh app model. Only a verified read of the original discussion reopened the draft. Reconnect and reopen sent zero automatic commands.

### Shared native mock-agent profile editor

The Agents tab now edits the name, role, responsibilities, working context and availability of an existing mock agent. The editor uses the profile version from its verified workspace view. If another client saves first, the editor keeps the draft and requires an explicit reload before saving against the new version. Switching workspace or session closes the editor. Future runs use the revised profile under the existing exact-action approval boundary.

All 154 Flutter tests passed on Windows. The four focused widget cases verified the exact save at phone width, a conflict with draft preservation and explicit reload, and zero writes from a retired workspace or session. The tests used a scripted transport. A Windows installer containing the editor and physical iPhone operation remain open.

### Packaged backend recovery on Windows

The reproducible archive from revision `9f3d968610ce125eeb99c91a279ef11b18353044` installed all 75 locked production dependencies offline. Its packaged backend completed one deterministic mock inference before the test forcibly stopped the owned Windows process. A new process reclaimed the SQLite owner lock and returned the same version 1 snapshot and all 16 replay events. Resubmitting the original request key returned the same run, with one invocation, one usage row and one result artifact.

The packaged backup command sealed the running agency. Restore preserved the exact run, messages, job, usage, artifact, request key and replay rows. The agency ID stayed the same, the restored epoch changed, and the copied device grant was revoked. The restored backend started in OIDC mode and denied anonymous health and snapshot requests. The Windows rehearsal used synthetic identities. Isolated Linux service lifecycle, authenticated restored-device access and physical iPhone acceptance remain open.

### Windows 0.1.13 task completion after app exit

The installed client forwarded one exact saved response as a passive work request, with zero runs before activation. The tester explicitly activated the request and closed the first app process while the disposable agency held the invocation. After the app exited and the client connection count reached zero, the agency completed the task. A distinct installed app process reopened the source agent's inbox and displayed the exact saved result. Independent readback counted one invocation, one artifact and one result, verified version 1 synchronization on both launches, and matched all 27 running backend files to the checked Linux archive. The test copy uninstalled cleanly. [Windows package evidence](../packaging/windows/README.md#0113-windows-package-verification)

### Windows ticket reply after restoring Flutter focus

The Windows ticket dialog queues acceptance and explicit Cancel after restoring focus to the Flutter view. It checks that the same owner and view still have focus before sending the reply. Deactivation, hide, minimize and window destruction discard the queued ticket. Dart continues to reject replies received while inactive and discard results from an older invitation.

Strict analysis and all 150 Flutter tests passed, including 10 focused ticket tests. A separate MSVC component harness exercised the exact native bridge with modeled Windows focus and message delivery. All nine cases passed, including exactly-once delivery, stale reply rejection and wiping the 43-character synthetic buffer. Installed Windows focus restoration is a separate acceptance check.

The exact 0.1.13 MSI passed fresh installation, upgrade from 0.1.12, Start-menu launch and clean uninstall. The installed loopback client advertised sync version 1 on all seven read requests and recovered from HTTP 422 with zero writes or runs. The attended protected-ticket test still needs a foreground session. [Windows package and checksums](../packaging/windows/README.md#0113-windows-package-verification)

The 0.1.13 foreground trial reached its 120-second timeout before opening the form and removed its test installation. A separate canceled upgrade restored all 18 previous files and the exact shortcut, but access-denied errors during Windows Installer rollback left 0.1.12 advertised. The test-only recovery cleared the remaining registration and paths through the supported predecessor installation and uninstall. Automatic rollback still needs verification in a disposable standard-user Windows session.

A comparison package delayed predecessor removal and passed a complete upgrade plus cancellation before the old product was removed. The post-removal cancellation was requested during finalization and the installer completed the upgrade. Explicit rollback after removal then restored the prior files and shortcut and left incomplete MSI registrations after 237 access-denied operations. Test-only reconciliation verified complete cleanup. Successful automatic rollback after predecessor removal remains open. [Windows package evidence](../packaging/windows/README.md#0113-windows-package-verification)

### Windows 0.1.12 package for sync version 1

The exact 0.1.12 MSI passed fresh installation, upgrade from the pinned 0.1.11 MSI, Start-menu launch, clean exit and uninstall. Independent inspection verified all 18 files and the three signed Microsoft runtime DLLs. The source release differs from the tested sync implementation only in application version metadata and the acceptance ledger. [Windows package and checksums](../packaging/windows/README.md#0112-windows-package-verification)

The installed app advertised version 1 on all four snapshot and three live requests. The versioned loopback server returned HTTP 422 for an ahead-of-server cursor. The app marked the old reading stale, displayed the refreshed reading and reopened events at cursor 2. Independent readback bound all 27 compiled backend files and confirmed zero writes, zero runs and clean uninstall.

An attended installed ticket trial opened the dialog, confirmed focus and both Windows password flags, and verified native Cancel. It stopped during the first synthetic staging attempt. A second trial added redacted stage observations and timed out waiting for foreground focus. Both trials uninstalled cleanly. Complete ticket entry and authenticated browser enrollment remain open.

### Synchronization protocol negotiation

Snapshot, live events and replay accept version 1 and continue to serve earlier clients that omit the version. The server rejects an unsupported version before projecting a snapshot or opening an event stream. The updated clients retire incompatible streams and preserve the last compatible reading. The native client keeps the unsent draft and discards an in-flight snapshot if the stream rejects its version.

Strict analysis, the backend and web builds, all 149 Flutter tests, and all 270 backend tests passed on the same source. One earlier full run timed out waiting for an approval button in the browser integration test. The isolated test and the subsequent full rerun passed. The failure receipt is retained.

The exact Windows 0.1.11 MSI made seven unversioned requests in the installed loopback test. The versioned backend returned four snapshot markers and version 1 live headers. The installed client recovered from a stale cursor, showed the updated reading and reopened events at cursor 2. Independent readback confirmed zero writes, zero runs and clean uninstall. All 27 compiled backend files matched the tested build.

Two Windows-hosted builds from `9f3d968610ce125eeb99c91a279ef11b18353044` produced identical Linux archives at SHA-256 `218b6de1583fb9cf8fe10b660cf52f04ea7306e1a0bd38051e835056c60a47e1`. Independent readback verified 50 payload files, 75 locked production packages and exact agreement between all 27 archived backend files and the tested emission. Isolated Linux installation, supervised operation and recovery remain open.

### Recovery from an ahead-of-server event cursor

The server rejects a live event cursor ahead of its current head before opening a stream. The browser retires a terminal EventSource and opens a replacement after obtaining a fresh snapshot. A native regression also verified that reconnecting from the lower cursor retains an unsent draft and makes zero writes.

The exact Windows 0.1.11 MSI recovered against the updated backend after a fixture supplied one stale snapshot cursor. The production endpoint returned HTTP 422 to cursor 1001 while its head was 1. The app displayed the old reading as stale, then showed the latest reading and reopened the stream at fresh snapshot cursor 2. Independent readback confirmed zero writes, zero runs and clean uninstall.

The shared iPhone enrollment field clears an overlong edit before submission. An iOS-platform widget test verified overlength ASCII and Unicode input, zero enrollment calls on invalid submission and one call for the exact 43-character ticket. Strict analysis, both builds, all 269 backend tests and all 146 Flutter tests passed. Signed iPhone installation and authenticated native acceptance remain open.

### Windows 0.1.11 package for reconnect after a silent stream

The 0.1.11 MSI includes shared-client recovery from a silent live event stream. The candidate changed only the version metadata from the source that passed strict analysis and all 144 Flutter tests. The exact release compiled from 286 pinned files, and independent inspection checked all 18 MSI payload files and three signed Microsoft runtime DLLs. Fresh install, upgrade from the pinned 0.1.10 MSI, Start-menu launch, clean exit and uninstall passed. [Windows package and checksums](../packaging/windows/README.md#0111-windows-package-verification)

In the installed loopback test, the client closed the connection 45.021 seconds after the final heartbeat. It displayed the previously read message with a stale indicator, then displayed the exact updated message from a fresh snapshot and reopened events from the snapshot cursor. Independent readback confirmed zero app writes or runs and clean uninstall. Authenticated private HTTPS acceptance remains open.

### Windows 0.1.10 package for native forwarding

The MSI built from application revision `6851039` contains saved-response forwarding. Strict analysis and all 143 Flutter tests passed. Independent cabinet and Windows Installer readback verified all 18 files, three Microsoft-signed runtime DLLs, the exact 0.1.9 upgrade and current-user registration. Fresh installation, upgrade, Start-menu launch, clean exit and uninstall passed. [Windows package and checksums](../packaging/windows/README.md#0110-windows-package-verification)

In the installed app, the sender previewed the exact saved response and delivered it to the recipient's Inbox as one passive work request. Independent SQLite readback confirmed zero new runs and tasks before activation. Explicit recipient activation produced one mock invocation and one linked artifact, and the source agent's Inbox displayed the exact returned result. The test used a disposable loopback agency and ended with a clean exit and uninstall. Authenticated private HTTPS acceptance remains open.

A separate installed 0.1.10 rehearsal closed the client while its activated mock task was running. The agency released the mock invocation after the process had exited cleanly and all client connections were gone. Independent SQLite readback confirmed one invocation, one linked artifact and the exact result delivered to the source agent's Inbox. The initial relaunch verifier stopped during process identification. The corrected trial started a distinct installed process, reopened the source agent's Inbox and displayed the exact persisted result. The test installations were verified and removed.

The installed 0.1.10 ticket verifier calibrated its plain and protected reference fields through MSAA and UI Automation, then reached the Windows foreground timeout before opening the enrollment form. The test MSI uninstalled cleanly. Interactive ticket entry and authenticated browser sign-in remain open.

### Native forwarding of a saved response

The native Inbox can forward a completed response within its discussion using the saved message's provenance. The composer shows the exact excerpt and verifies the current source and recipients before delivery. The existing passive-delivery and explicit-activation boundary applies. An uncertain delivery can be retried with its original key while the source and recipients remain eligible.

All 143 Flutter tests passed on Windows. In the two-installation fixture, a completed response from one saved agent reached a second agent's Inbox without creating a new run. The second installation then explicitly activated the request once. Both clients closed while it ran. On reconnect, the two installations recovered the same task and result, delivered to the original source agent's Inbox. Independent SQLite readback verified a single activation invocation and result. The fixture used separate signed test grants and deterministic mock agents. [Windows package verification](#windows-0110-package-for-native-forwarding)

### Coordinated Windows database and workspace restore, November 19, 2026

The rehearsal stopped the synthetic agency after an approved workspace write and inline artifact. It sealed the SQLite backup and workspace bytes separately and bound the ciphertext digests and agency epoch in one receipt. The restored copy preserved the exact workspace file, run and artifact. The source database and workspace file matched their pre-restore digests. A changed workspace ciphertext was rejected before restore, and the restored broker refused cross-room reads and repeated execution of the earlier approvals. Local scope checks rejected the prior grant after the epoch changed. Real identity-provider recovery, production-secret custody and isolated Linux recovery remain open. [Coordinated recovery procedure](ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database)

### Windows 0.1.9 installation and Start launch, November 19, 2026

The Windows MSI includes exact-action review and text artifacts at application revision `21cdd53`. Strict Dart analysis and all 140 Flutter tests passed for that revision. Independent cabinet inspection verified all 18 files and three Microsoft-signed runtime DLLs. Standard-user fresh installation, upgrade from the pinned 0.1.8 MSI and uninstall passed. A separate Start-menu trial opened a responsive window from the installed binary, verified the loaded app-local runtimes, closed it cleanly and removed the test installation. Installed sign-in and authenticated tool review remain open. [Windows package and checksums](../packaging/windows/README.md)

The installed 0.1.9 app also opened Inbox and returned to Conversation, connected to a disposable loopback agency, and opened the seeded discussion and pending tool action from **Activity**. Windows accessibility exposed the exact review text and the resulting artifact. Closing the first review left the action pending. The explicit approval on reopening sent the exact digest once. Independent SQLite readback found one approved tool artifact, the usual run artifact and two expected mock invocations. The client and fixture closed, and uninstall completed. This check used local development mode. [Installer verification](../packaging/windows/README.md#019-windows-package-verification-on-november-19-2026)

### Native exact-action review and artifact inspection, November 19, 2026

Open a run in the selected discussion from Activity to review its exact tool arguments and inspect its text artifacts. A secure decision carries the reviewed digest and the broker verifies that it still matches a pending action. The agency records the active installation and account against each accepted decision. A refresh temporarily disables decisions, and a changed scope or action closes the review.

Approved work still runs through the existing broker and execution limits. After a conflicting or uncertain response, the client fetches the current run. It requires another deliberate review before sending any remaining decision.

Strict Dart analysis and TypeScript checks passed, as did the frontend and server builds, all 140 Flutter tests and all 267 backend tests. Two Dart clients with separate signed test grants used the real loopback API and SQLite. They saw the same approved artifact and ordinary run artifact. SQLite recorded one accepted decision, one reviewed tool result and the two expected mock invocations. The native review also handles the server's full supported artifact output size. Installed approval and artifact review against the real identity provider remain open.

### Encrypted offline discussions and unsent drafts, November 19, 2026

The native client stores up to eight previously authorized discussion views in a 512 KiB encrypted payload. The local key is separate from the session credential and is held under the same installation lease. On the Connect screen, the viewer opens explicitly for a previously verified session, shows the age of the copy, and closes when the app becomes inactive. Views expire after seven days. Local sign-out, confirmed denial and a different agency pairing retire the cache.

Drafts reopen for editing after an authorized read of the same room and thread. A send waits for durable removal of the submitted draft from the cache. Pending requests, Inbox drafts and provider authority stay outside the encrypted payload.

Strict Dart analysis and all 133 Flutter tests passed on Windows. Component verification uses disposable Credential Manager targets and covers sign-out, reopening, tamper rejection, scope changes and the read-only view. Production iOS Keychain behavior, a positive cold reopen from an installed Windows client after trusted private HTTPS sign-in, and physical iPhone acceptance remain open.

The unsigned Windows 0.1.8 MSI passed independent cabinet inspection, fresh standard-user installation, upgrade from 0.1.7 and uninstall. The lifecycle trials checked all 18 files, the Start shortcut target and retention of an unrelated file while keeping the client closed. [Windows package procedure](../packaging/windows/README.md)

### Versioned Linux server package, November 19, 2026

The [Linux package](../packaging/linux/README.md) contains the compiled server and web UI, the npm lockfile, the operator commands and a systemd unit for one loopback OIDC process. The runbook covers setup, backup, restore, upgrade and rollback with state outside the release directory.

Two Windows builds of `5b3de47` produced byte-identical archives. The verifier matched all 50 payload files and rejected a wrong checksum, an extra state file and a changed unit. An independent Windows exercise installed all 75 production dependencies from the lockfile in the extracted release. The packaged process served its web UI and preserved a room across restart. It refused an anonymous request in OIDC mode. The packaged backup command captured the running agency, and the restored copy retained the room, rotated the epoch and revoked the copied device grant. SQLite ownership was released after each shutdown.

The refreshed archive built twice from `d4705a62accc58c2e1cd599ef99806328917a4aa` reproduced byte for byte at SHA-256 `c656e642cf045ed9cd2e260e359538d3b7a0e697d36ffec038a4264b7e40ebe1`. Independent readback matched all 50 payload files, including the current reviewed-action enforcement and web assets. On Windows, the extracted release installed all 75 locked production dependencies from a local npm cache, served the compiled web application, preserved its room across restart and refused an anonymous OIDC request. An encrypted backup and restore preserved the room and agency identity, rotated the restored epoch and revoked the copied grant while the source grant stayed active. All SQLite owner locks were released.

The subsequent package built twice from `67a1c76941be456313b21f99d8c867a42ea8dcda` reproduced byte for byte at SHA-256 `d9ab5b5dd8e360ee7bad5b565803511580605fc3d705b18fe6f97bdd497dd9ae`. Independent readback matched 50 payload files and 75 locked production packages and checked the compiled live cursor guard and browser reconnect change.

Systemd syntax verification, service supervision and signals, machine reboot, staged upgrade and rollback, and recovery on an isolated Linux host remain open. The Windows exercise used a private test bridge to invoke the shutdown handler and a synthetic issuer for the anonymous refusal.

### Production listener and runtime recovery, November 19, 2026

The production entry point binds the loopback listener before reconciling task projections and starting the scheduler. A failed bind closes the application and releases the SQLite ownership lock. On Windows, a real occupied-port test preserved the existing listener, queued run, task projection, usage and events. A successful restart recovered the interrupted run. Retrying its request returned the same run without another inference.

Strict TypeScript, the server build, and all 266 backend tests passed. The source and compiled entry each passed the focused Windows startup tests, including connection shutdown with an open event stream. The unchanged client passed all 23 focused Flutter cases against the newly emitted integrated server. The termination test called the registered handlers through a child-process bridge. Linux service supervision and isolated Linux deployment remain open.

### Ordered agency events and offline discussion reading, November 19, 2026

The Windows integration at `35d1afd` matches live event order and payloads to durable replay. Before the fix, two live test clients missed four committed events during task activation and completion. Both clients now receive the entire ordered replay sequence while the task uses one mock invocation. A separate transaction test confirms that later changes to a payload cannot change the earlier event.

The Flutter client retains recently viewed discussions in memory, with limits of 24 room and discussion entries and 4 MiB of encoded data. Changing scope or reconnecting requires a fresh snapshot before sending. A confirmed denial discards cached readings. A run retry uses the original request key, and the client waits for a matching admission receipt before clearing the pending intent.

The shared client now treats a silent event stream as disconnected after 45 seconds and obtains a fresh snapshot through its existing reconnect path. The Windows loopback regression verified that heartbeat comments kept the stream alive and that a silent connection closed while ordinary HTTP calls stayed usable. Strict analysis and all 144 Flutter tests passed. The timeout fix is included in the Windows 0.1.11 package.

Strict TypeScript and Dart analysis and the compiled server build passed. The Flutter suite passed all 114 tests. The backend verified all 264 cases across 32 files. Windows interrupted the first serial run at the memory reserve. A separate serial run completed the interrupted file and all remaining files, with the partial cases excluded from the total. Installed private HTTPS sign-in, physical iPhone convergence, persistent encrypted offline storage, and isolated Linux deployment and recovery remain open.

The unsigned Windows 0.1.7 MSI passed fresh installation and upgrade from 0.1.6 in a standard-user profile. Each path verified all 18 files and the Start shortcut target. Both uninstalls returned the product to the absent state and preserved the unrelated test files. This lifecycle check used the command line. [Windows package procedure](../packaging/windows/README.md)

### Windows enrollment ticket and private HTTPS readiness, November 19, 2026

The Windows 0.1.5 candidate introduces a native password dialog for the single-use ticket. In 0.1.4, a calibrated installed check found that MSAA reported the Flutter ticket as an ordinary edit. The 0.1.5 application passed 97 Flutter tests and compiled with Visual Studio. Both Windows accessibility APIs identified the blank ticket as protected when a verifier instantiated the dialog resource from the MSI payload. Fresh installation and upgrade from 0.1.4 verified 18 installed files, Start launch, Inbox navigation and uninstall. Both installed ticket checks ended before the dialog opened because the window remained in the background. [Windows enrollment change](https://github.com/calebaiken/polyloquy/pull/15)

The [pre-sign-in check](NATIVE_AUTH.md#check-the-private-https-endpoints-before-sign-in) accepts a trusted public setup export and reports whether Node on the client machine can reach the protected agency route and read the pinned issuer metadata and public signing keys. Windows testing used an exported SQLite grant, the real agency authentication handler and a disposable HTTPS provider fixture. The expected anonymous denial appeared once in the agency audit. The eight preflight cases and the existing setup and authentication cases passed together, 22/22. The installed client’s browser MFA, the owner’s private deployment, iPhone and Linux acceptance remain open.

### Native inbox on Windows, November 19, 2026

Windows client 0.1.4 adds owner and agent inboxes and outboxes, explicit mock activation, result links, and scoped in-memory drafts. The live-update subscription now continues to receive room events after a discussion change or return to the foreground. Two separately authorized native clients and a real SQLite agency observed one passive delivery without a run, one explicit activation, and one result while both clients were disconnected. Both reconnected to the same task and result. The final application passed 94 Flutter tests. The installed Windows app opened Inbox and returned to Conversation on both fresh installation and upgrade. [Private inbox change](https://github.com/calebaiken/polyloquy/pull/13) · [Installer verification](../packaging/windows/README.md)

### Windows owner client, November 19, 2026

Windows client 0.1.3 distinguishes identity-provider cleanup that needs an operator from cleanup the agency is still retrying. Agency revocation takes effect immediately in both cases. All 80 Flutter tests passed at the packaged application revision. The x64 MSI passed a fresh standard-user installation and an upgrade from 0.1.2. Both runs verified 17 files, launched from Start, and preserved an unrelated file through uninstall. Independent inspection verified the embedded payload and all three Microsoft runtime signatures. The earlier signed loopback agency check on 0.1.2 recorded a recent-MFA refusal followed by an authorized revocation, continued access by the actor, and one attributable audit event. Installed browser sign-in, signed iPhone acceptance and isolated Linux deployment remain open. [Installer verification](../packaging/windows/README.md) and [owner client verification](NATIVE_AUTH.md).

| User criterion | Current alpha status |
|---|---|
| A: reproducible isolated Linux server | The `9f3d968` archive reproduced byte for byte and passed a Windows exercise with offline production dependencies, process restart and encrypted restore. Isolated Linux installation and lifecycle acceptance remain open. [Linux package and procedure](../packaging/linux/README.md) |
| B: approved, implemented security | Owner-approved E1 enrollment has a reviewed client claim path. Windows-hosted Dart and Fastify/SQLite verified a single grant and protected session persistence using a disposable Windows Credential Manager item. Historical Keycloak/PostgreSQL retirement cases passed 16/16. Installed native login against the real provider, operational retirement, owner recovery and shared-session isolation remain open. [Enrollment review](NATIVE_ENROLLMENT_REVIEW.md) |
| C: installed desktop and mobile | The unsigned Windows x64 0.1.14 MSI passed fresh installation, upgrade from 0.1.13, Start-menu launch, and uninstall; the earlier 0.1.13 MSI also passed installed loopback sync negotiation and task completion across relaunch. Installed profile-editor and draft-preservation loopback checks, complete interactive ticket entry, authenticated system-browser login and physical iPhone acceptance remain open. [Windows package and procedure](../packaging/windows/README.md) |
| D: durable addressable async communication | The Windows native inbox test recorded one passive work request and zero runs before activation. After explicit activation, the agency finished one mock invocation while both clients were disconnected. Both recovered the same task and result on reconnect. The compiled browser inbox also has an [independent review](AGENT_COMMUNICATION_UI_REVIEW.md). Live-provider activation remains open. |
| E: device convergence without duplicate inference | The Windows native lab used two installation identities on one host and a real identity provider. Both clients disconnected while the agency finished one mock request. On reconnect the second client recovered the same run, with one mock invocation and one usage entry. Installed Windows and iPhone convergence remains open. [Identity lab evidence](https://github.com/calebaiken/polyloquy/issues/6#issuecomment-7002052398) |
| F: regression and recovery | A packaged Windows runtime recovered a completed mock result after forced process exit and handled resubmission without a second invocation. Encrypted restore preserved the result and revoked the copied grant. Earlier Windows evidence covers in-flight work with uncertain usage and explicit resumption. Installed session recovery and isolated Linux restore remain open. [Agency backup and restoration](ENCRYPTED_AGENCY_BACKUP.md) |
| G/H/I: docs, GitHub and review | In progress; records retain implemented/verified/planned/blocked distinctions. |

Initial measured resource sample: roughly 1.4 GB physical RAM available, 8.5 GB disk free; subsequent Windows commit availability roughly 0.6 GB. Serial bounded validation is required. Do not kill unowned processes or delete durable evidence to obtain headroom.

The first full inbox attempt passed80/81; the legacy-v1 test's artificial schema omitted removal of new v3 tables and its failed cleanup masked the migration exception. The fixture was corrected to construct a real v1 schema, preserving the original compatibility test. Targeted agent/domain tests then passed14/14; the new StrictMode HTTP/UI case passed. Missed run-notification projection repair, transaction rollback after staged engine writes and exact eight-task lineage admission are explicit regression cases. Retain earlier OOM receipts (192/256/320MB and initial384MB native allocation failures) separately from successful later checks.

## Continuation instructions

- Preserve the privately published inbox, E1 boundary, real Keycloak profile/protocol and unfinished Flutter source. Keep revision-linked reports and remote readback current; do not close E1/E2/E3 or the alpha goal based on a component commit.
- Build on the16-case Windows/PostgreSQL cleanup component with trusted transport/host isolation, shared-session isolation, one-use owner setup/recovery and reviewed operational activation. Preserve default loopback protections, model/tool controls and the fresh111-test/67-file manifest. HTTP reference-driver results do not establish native behavior.
- Continue from the installed 0.1.1 client. Verify its system-browser login, platform credential store and revocation against the approved self-hosted identity service. Test iOS separately on an authorized Mac and physical iPhone.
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

## 2026-11-06 evening — durable installation cleanup

The prior PostgreSQL component is privately published atdaa7f774f0db82904dd2dbb354914f1ac3a0442d. This follow-up implements [atomic tombstone/cleanup intent and restart-safe cleanup](DEVICE_CLEANUP.md), immutable stopped-operator binding/retry, bounded serial phases and an optional Keycloak adapter. Real credential wiring is absent from main; permanent retirement defaults off. The approved design hash is unchanged. Local/API denial is independent of management outage and cannot be undone by cleanup retry or epoch reset.

Fresh full verification passes111/111 without skipped/cancelled cases, strict typecheck, both builds and audit0 with67 hashes. Actual Keycloak/PostgreSQL protocol passes16/16 with41ms local revocation stream cutoff, three SQLite reopens, controlled lost-delete acknowledgment and SQL aggregate target/peer session rows1→0/2→2. A separate reviewer passes four raw-HTTP authority/visibility/retirement cases in its own disposable realm. A focused unchanged Dart API suite passes8/8 against the freshly built backend. These are component/interoperability results, not installed Windows/iPhone or complete E1 acceptance.

The management fixture has exactly query-clients plus UUID-scoped view/manage, no realm roles. Target manage is broader than disable/delete. Actual collection filtering returns only the target; foreign entries/secret fields were not available to inspect. Retain the first FGAP failure, staged audience/scope/403 diagnostics, too-late supplementalINCONCLUSIVE and initial reviewer-oracle failure. No realm-admin grant or audience-check bypass was used. Shared-SSO-root isolation is untested because auth used separate fresh form sessions.

The runtime was a warm reuse of the previous disposable database/Keycloak directory, not a new archive/startup replay. The verified owned Java process was intentionally stopped (exit-1); PostgreSQL fast stop0/status3 and fresh process inventory confirm no remaining owned identity/database runtime. Wrapper exit0 is not graceful Java acceptance. Host isolation remains inconclusive. Visual Studio still reports incomplete/canceled1 without helper receipts. Verify the owner-run repair before a Windows build; iPhone/Linux remain open. Continue owner setup/recovery, native protected OIDC, shared-session/transport isolation and operational deployment work within existing authorization.
