# Private-cloud alpha development record

Authoritative request: user-pasted first-functional-private-cloud-alpha goal, 2026-10-28. Existing private repository and history remain authoritative. Starting revision: `2e29d2f7a65536e0a585fd33aec366326d69979a`; local tree clean and remote main matched at inspection. No separate project is created.

## Execution order and gates

1. Refresh foundation verification and retain raw resource/test failures separately from historical 77-test success.
2. [E1 design approved](E1_APPROVAL.md) by the owner for local implementation/isolated testing after independent9.1/10 approval-readiness review. API/stream authentication and durable cleanup now have local component evidence; full E1 remains open. Public exposure/paid/tool-authority gates are separate.
3. Implement a complete bounded durable inbox/task increment using deterministic mocks, existing stable agents, scheduler, approvals and budgets. Text mentions are data, not dispatch permission; delivery and explicit activation remain separate.
4. Probe existing native/Linux toolchains and measured resource headroom. Build the smallest real Windows/phone shared-client spike possible; report exact installation, iOS hardware/signing and isolated Linux gates separately. No paid service or system reboot follows automatically.
5. Commit/push only verified increments, update issues 3/6/8/9, retain actionable evidence and select the next safe increment. Authentication, native/mobile and Linux acceptance remain open until their actual tests pass.

## Acceptance ledger

### Conditional run and task controls, 2026-12-18

A delayed resume on the previous agency returned a newly paused run to the queue. The [control contract](SYNC_CONTRACT.md#writes-conflicts-and-offline-behavior) now binds a direct run action or inbox task action to the observed persistent revision. The new tests cover stale and malformed commands, old records, task projection repair, transaction rollback, restart and single dispatch.

The [Windows race](../scripts/linux-rehearsal/STACK.md#race-two-windows-controls) passed with both a separately compiled client and the integrated split build. Each used two Flutter engines, synthetic grants, nginx HTTPS and an isolated agency. The first attempts hit HTTP 429 at the final owner cancellation. Spacing setup and removing duplicate reads fixed the fixture without changing agency limits. The stopped database confirmed two stale refusals among eight controls, one mock invocation and usage row, no artifact and denial only after deliberate cancellation. A focused Windows engine run passed 41 model, approval and inbox tests using separately compiled framework layers. Dart analysis, strict TypeScript and isolated server and web builds passed.

These are source and local integration checks. Existing installers and the previous agency package predate this change. Action-only callers lack the revision check. Real issuer, installed two-device and Linux recovery acceptance remain open.

### Connected Windows clients and provider retirement, 2026-12-18

[Isolated Keycloak procedure](POSTGRES_IDENTITY_LAB.md#retire-two-connected-windows-registrations) · [Registration checks](../scripts/support/connected-retirement.mjs) · [Offline controls](../tests/connected-retirement.test.mjs)

**Verified locally.** The updated client passed two foreground and two timer reconnects on Windows using signed synthetic grants. Both builds used separate Win32 and application compilation. Each run showed one HTTP 401 while both grants were unexpired, eight authorized commands, 18 shared events, one owner-only event, one accounted mock invocation, one passive delivery, zero activations and zero automatic writes. Each run cleared both test vaults, checked both again from fresh processes and rejected five altered traces. No test credential targets remained. The two retirement records stayed pending on this path.

Ten focused tests passed. They exercised the real cleanup worker against an in-memory provider, checked pending and completed records independently in SQLite, and rejected swapped registrations, foreign identities, extra devices, inconsistent provider evidence and untrusted runtime inputs. The separate HTTPS replay regression checked 45 events, six identical retries and six conflicts after restart, with no new invocation or changed row on cold retry. Dart analysis passed. All 43 compiled agency files matched the pinned release.

**Still open.** The stopped Keycloak runtime passed its inventory and private-directory checks. Windows reported 705 MiB available commit, 1,209 MiB physical and 1,036 MiB free disk at the launch check. The required commit was 1,536 MiB. Neither new profile started a real issuer. Test both paths with MFA and prove the two registrations disappear before realm teardown. Automated forms, two engines on one host and a mock model cannot establish installed browser, physical iPhone, live model or deployed Linux acceptance.

The original single-pass compiler exhausted its bounded heaps through 576 MiB. Loading the application component alone or reversing the two components also failed to exercise the client. The [two-stage option](../scripts/linux-rehearsal/STACK.md#revoke-a-connected-windows-client) built a fresh kernel in 15.79 seconds with 95 MiB minimum commit headroom. Its two client runs used that exact kernel in separate invocations. The combined compile-and-run command was held by the memory guard. These observations apply only to the isolated test build.

### Connected peer revocation, 2026-12-18

[Reproduction commands](../scripts/linux-rehearsal/STACK.md#revoke-a-connected-windows-client) · [Flutter client](../clients/polyloquy/integration_lab/windows_revocation.dart) · [Relay and controller](../scripts/linux-rehearsal/check-live-revocation.mjs) · [Independent SQLite audit](../scripts/linux-rehearsal/audit-live-revocation.py)

Two Windows Flutter engines connected to one compiled agency through loopback nginx. All 43 server files matched the release from `653cbc1`. The client, protected session and disk cache used the code in `9f23422`. The test substituted signed grants from the isolated issuer for browser login. It left the installed app, its credentials and machine trust unchanged.

The relay dropped two committed HTTP 201 responses. The sender retained both original request keys and two newer drafts in encrypted storage. Both engines observed the same delivery, completed mock run and two messages. With the sender still in memory and subscribed, the other installation revoked its registration. The relay observed an upstream abort before downstream closure. The original owner stream received the new discussion event. The peer saw no further event, and both grants were still unexpired.

| Final path | Runs | Command to observed stream abort | Command to cleanup acknowledgement |
| --- | ---: | --- | --- |
| Automatic reconnect while interactions stayed suspended | 2 | 97 and 89 ms | 1,280 and 1,393 ms |
| Foreground on stream loss with the real 401 held | 2 | 95 and 87 ms | 353 and 295 ms |

Each run matched 18 common event IDs and one owner-only event against SQLite. Each had eight authorized commands, one mock invocation, one passive delivery, zero activations and zero automatic writes. The rejected read was the peer's only request after its stream broke. Both retry paths stayed disabled. Each pair of fresh processes found no session, cache key, saved discussion or usable authority. Five corrupted traces per run were rejected. The shared queue regression passed 32 tasks across ten engine starts, 40 idempotent retries and 11 negative controls.

Earlier attempts exposed two different problems. One failure during emergency cleanup obscured the primary error. A single disposable target held an exact signed-out marker. Its type, target hash, timestamp and bytes were checked before removal. Twelve fresh processes then passed 24 empty-target removals. The original cleanup fault remains unexplained. Recovery now skips already empty targets and preserves the initial failure. A separate run exposed a test assertion counting setup traffic from a closed room subscription. The corrected check waits for that stream to close before submission and rejects any subscription replacement during the exercise. No test credentials or temporary agency directories remained after the final series.

The local registration check leaves two issuer cleanup jobs pending. Available Windows commit was below the 1,536 MiB minimum for the Keycloak lab. Actual Keycloak retirement, system-browser MFA, OS suspension and installed Windows/iPhone behavior remain open. No application binary changed.

### Windows 0.1.25, 2026-12-18

[Client 5b48110](https://github.com/calebaiken/polyloquy/commit/5b4811002911259610f480019db66c35ca9c396c) · [Release and verification procedure](../packaging/windows/README.md#0125-windows-package-verification) · [Read-only verifier](../packaging/windows/verify-package.py)

The offline release build used a clean Git archive, the existing Flutter SDK and three junctions to locked Windows plugin packages. The first package resolution regenerated the plugin directory. Recreating the links there allowed the locked offline resolution to finish. The first WiX run rejected an invalid product ID. The corrected build now checks the GUID before extracting anything. A malformed-ID control confirmed early refusal.

The executable reports 0.1.25+26. The unsigned x64 MSI passed package validation with 18 ICE91 and one ICE60 warning. A separate Windows Installer database and cabinet read verified both upgrade rules and every file's target path, size and hash. Eleven Python package, portable ZIP and identity staging tests passed with exit code zero. An earlier package test process exited abnormally during interpreter shutdown. The final tests avoid an unnecessary mock import.

Standalone checks verified three local runtimes, four signed-out destinations and exit code zero. The existing installation was preserved. This leaves the installed lifecycle, browser flow and physical two-device checks open.

### Session cleanup after resume, 2026-12-18

The first [suspended model check](../clients/polyloquy/test/agency_discussion_cache_test.dart) reproduced an early idle report. The refresh record and cache key were gone but the encrypted file still existed. This did not demonstrate plaintext disclosure or duplicate submission. [NativeSession](../clients/polyloquy/lib/native_session.dart) now publishes a single sign-out operation before notifying listeners. Idle observers, disposal and new sign-ins respect that operation. A repeated refusal joins the first cleanup.

Two tests use synthetic grants and real encrypted files in temporary directories. One holds an HTTP 401 while the same model resumes with an unconfirmed mock run, an Inbox delivery and newer drafts. Neither retry control became available. The only two POSTs were the original attempts. After the refusal, the session, cache key, files, drafts and retries were absent. A fresh login to the same scope did not revive them. The [second test](../clients/polyloquy/test/native_offline_discussions_test.dart) holds directory access after key removal, checks that sign-in remains blocked and issues another refusal without starting a second cleanup.

The original attempt and two subsequent checks encountered memory limits on Windows. The successful serial run used a 192 MiB tooling heap limit and the SDK frontend with a 640 MiB old generation and 4 MiB new generation semispace. Static analysis passed for the client, tests and integration lab. All 219 tests in 27 files passed without skips. All 60 Dart sources and the dependency lock matched the isolated test tree. Only the version field then changed for 0.1.25 build 26. The operating system lifecycle, installed system browser and real iPhone still need direct testing. The earlier two-registration Keycloak runs below predate this change.

### Offline revocation with two unresolved requests, 2026-12-17

[Windows procedure](POSTGRES_IDENTITY_LAB.md#revoking-a-peer-with-unresolved-requests) · [Flutter client](../clients/polyloquy/integration_lab/windows_pair.dart) · [Independent verifier](../scripts/verify-native-pair.py) · [E2](https://github.com/calebaiken/polyloquy/issues/8)

Two isolated rehearsals used a synthetic owner, two Windows Credential Manager targets per rehearsal, Keycloak MFA, one-time enrollment and a fresh PostgreSQL cluster per run. Both used the committed client at `b571708` and all 43 compiled service files from the verified `653cbc1` release. A separate process reopened the agency database after the mock finished with both clients closed. The two responses had been replaced with HTTP 503 after commit.

| Observation | Revoked while pending | Explicit retry before revocation |
| --- | ---: | ---: |
| Windows Flutter process launches | 7 | 6 |
| Last client exit to completed mock | 2,256 ms | 2,240 ms |
| Completion to next client start | 3,443 ms | 3,328 ms |
| Audited commands | 11 | 12 |
| Replays after restart | 0 | 2 |
| Model calls / passive deliveries / activations | 1 / 1 / 0 | 1 / 1 / 0 |

The pending peer restored both retry options and the exact two request keys, then exited. The owner revoked it. The offline reader could still show saved text and the private draft before contacting the agency. It exposed neither pending commands nor inbox state. After the agency returned 401, the peer had no refresh credential, cache files or cache key. The next process verified the loss of access before clearing the renewal marker. The owner created another discussion after that check. In the comparison run each explicit retry received 201 and the original identity. In both runs the agency refused the revoked registration while both provider sessions still existed.

The independent verifier read both databases in read-only mode, checked the command chronology and reproduced the earlier strict restart audit byte for byte. All 46 source hashes in each receipt matched the isolated files. Dart analysis, 15 Node checks, six Python tests and 15 negative receipt controls passed. Both realms were absent on HTTP and PostgreSQL readback, both clusters stopped, the three reserved ports were free and all test engines exited. Detailed reports and hashes stay local.

This is a Windows engine test with automated forms and process-local trust. It establishes purge on a confirmed refusal. It cannot establish remote erasure during disconnection, OS sign-in through a real browser, two installed devices or an iPhone result. No production authentication or permission behavior changed.

### Flutter clients during queued work, 2026-12-17

[Windows reproduction](../scripts/linux-rehearsal/STACK.md#verify-the-shared-flutter-client-on-windows) · [Flutter entry point](../clients/polyloquy/integration_lab/windows_queue.dart) · [Controller](../scripts/linux-rehearsal/check-flutter-queue.mjs) · [Sync contract](SYNC_CONTRACT.md#discussion-and-mailbox-recovery)

The isolated checkout matched all 43 files of the compiled [agency release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92). The Windows test started the shared 0.1.24 Flutter model in two distinct engine processes, five times each. It used HTTPS on loopback, a synthetic issuer and two separate grants. A relay discarded four successful send responses after delivery. Both live outboxes still updated. Each unconfirmed request survived in its sender’s encrypted cache. The stored delivery key matched the original send. Suspension prevented four attempted retries. The controller checked the full payload on each explicit retry and two newer inbox drafts survived those retries.

The engines exited before activation. The controller explicitly activated eight deliveries per round with four simultaneous jobs at most. Both engines reopened after each drain. The agency restarted after the second drain. After the third read the controller stopped the agency while both engines were connected. Both models retained 48 messages, refused delivery retries and saved independent discussion edits offline. Neither needed a manual refresh. Both edits survived the next process restart.

| Batch | Events per client | Completed jobs to date | Inbox results to date |
| --- | ---: | ---: | ---: |
| 1 | 206 | 8 | 8 |
| 2 | 210 | 16 | 16 |
| 3 | 217 | 24 | 24 |
| 4 | 214 | 32 | 32 |

The host checked the ordered IDs of 847 events per client and selected message, run, usage and mailbox fields against SQLite. Replay used a separate stream with a controller-held cursor. The app itself opened subscriptions from fresh snapshot cursors. Each engine read both pages of the 32-result inbox. There were no automatic writes on restore or reconnect. All 40 explicit retries reused existing work, including four sender retries. Eight conflicting activations were refused. There were 32 mock attempts, replies and usage rows totaling 204,098 simulated microdollars.

The host audit rejected eleven altered records. The original protocol workload, two-Dart-client HTTPS tests, 24 Python and nine Node rehearsal tests and strict Dart analysis of the integration lab passed. Rechecking the previous stopped Debian volume reproduced its report byte for byte. The first compile exposed inconsistent Dart imports in the shared test helper. Both callers now use the client package types. Windows refused plugin symlink generation during Flutter package setup. Direct offline Dart package resolution preserved both the lockfile and package graph. No machine settings changed. The complete client suite passed all 217 tests from 27 files with no skips using `flutter test --no-pub --concurrency=1 --reporter=expanded` in the isolated client directory.

The local evidence directory is `docs/local/flutter-queue-1217/`. These tests use real encrypted files and private test keys supplied by the controller. They do not cover OS key storage, installed UI, browser sign-in, live model billing or a physical second device.

### Four disconnected batches, 2026-12-17

[Reproduction steps](../scripts/linux-rehearsal/STACK.md#repeat-queue-drains-with-both-clients-closed) · [Host audit](../scripts/linux-rehearsal/audit-queue.py) · [E3](https://github.com/calebaiken/polyloquy/issues/9)

The verified [release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) ran on a fresh, offline Debian 13.8 guest with one CPU and 832 MiB of RAM. The test medium had SHA-256 `ca1a832434823f8af65bb749ad9b7c42a3c5c1aca07046baa6c0d49d343bce96`. Readback checked all 43 compiled files and 76 vendor archives. Two protocol clients signed in with MFA through the local Keycloak and PostgreSQL services. Each new client process rotated its own refresh token. The agency restarted after the second drain, before either client reconnected.

| Sender | Running / queued at disconnect | Drain, seconds | Observed offline, seconds | Events replayed per client |
| --- | --- | ---: | ---: | ---: |
| A | 4 / 4 | 4.024 | 14.025 | 177 |
| B | 4 / 4 | 4.234 | 14.234 | 182 |
| A | 4 / 4 | 4.240 | 14.241 | 183 |
| B | 4 / 4 | 4.243 | 14.244 | 183 |

Both clients were closed and nginx was stopped during each drain. Across 32 completed tasks the stopped database showed one attempt, one reply and one priced mock usage entry per task. The simulation totaled 204,098 microdollars. All 36 peer retries returned existing work. Four changed requests and four attempts to exceed the lineage cap returned HTTP 409. Both clients matched the database for their replay and selected snapshot fields at each return.

The sampler recorded 777 readings over 196.374 seconds with a maximum gap of 270 ms. CPU was 34.68% busy. Available memory fell to 29.40 MiB with 3.140 seconds of memory pressure. Free state space fell to 44.41 MiB. There was no swap, observed service limit hit or OOM kill. This short run leaves little memory margin and does not establish deployment capacity.

An earlier boot ended without a terminal record. The next reached the admission limit during batch four. The Windows test reproduced HTTP 429 during batch two. Pacing the test bursts preserved all eight simultaneous activation requests and the original server limit. The final Windows check used a synthetic issuer and an active loopback proxy. It matched the 32 tasks, 32 charges, 36 retries, eight refusals and total simulated cost. Streaming produced different event counts on Windows, with both clients matching their own database.

Each host audit rejected eleven altered records. The repeated Debian audit and all four previous resource reports were byte-identical to the first reports. All 22 Python and nine Node rehearsal tests passed. Detailed evidence stays in `docs/local/queue-1217/`. Physical iPhone, installed Windows and two-device testing remain open, along with trusted private routing, operator custody and long-running service validation. No live inference was purchased or performed.

### Measured recovery and disconnected work, 2026-12-17

[Reproduction steps and limits](../scripts/linux-rehearsal/STACK.md#measure-service-resources-and-disconnected-work) · [Guest sampler](../scripts/linux-rehearsal/guest-resources.py) · [Host verifier](../scripts/linux-rehearsal/audit-resources.py)

Four fresh Debian 13.8 guests used one virtual CPU each, no network adapter, no swap and the same [compiled server release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92). Both sizes used the identical recovery medium `c726474ee5f54e01abec9682d73fb269d1d6ea021e11edf50658e010512bd60b` and the identical stack medium `b007595275d46c98a8cb0bfe72588e806afc5f7d183eefd54d6abc84b923a46c` respectively. Independent reads verified the 43 compiled files and 76 package archives on each medium.

| Workload | RAM, MiB | Samples | Seconds | CPU busy | Minimum available, MiB | Memory pressure, seconds | Minimum state free, MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Recovery and rotation | 832 | 468 | 117.964 | 65.64% | 34.76 | 0.833 | 47.01 |
| Disconnected work and interruption | 832 | 432 | 108.932 | 60.52% | 46.25 | 0.873 | 49.13 |
| Recovery and rotation | 1024 | 462 | 116.391 | 65.46% | 156.71 | 0.169 | 47.30 |
| Disconnected work and interruption | 1024 | 436 | 109.954 | 60.16% | 199.19 | 0.187 | 49.13 |

The longest sampling gap was 277 ms. Each run retained at least 1,754 MiB free on the root filesystem. Maximum observed cgroup memory peaks across the four tests were 454.99 MiB for Keycloak, 108.61 MiB for PostgreSQL, 83.31 MiB for the agency and 6.66 MiB for nginx. These peaks occurred at different times. Memory pressure uses the change in the kernel's memory `some` total. The agency accumulated at most 91,531 µs of observed CPU throttling per guest. No observed task or memory limit hits, OOM kills or unexpected service starts. Prefer 1 GiB for the next lab runs when host headroom permits. There was only one observation per workload and size. Production sizing remains open.

Both stack runs stopped nginx after activation, with no client polling. The same agency remained present through nine samples without the proxy in each case. Independent SQLite reads saw a running task at event 30, one usage record at 34, one reply at 39 and the completed task at 41 before reconnection. The two observed transitions took 1,819 and 2,021 ms. Each separate forced SIGKILL during streaming triggered one automatic restart. Both clients replayed the same history, and each cold audit returned six unchanged results and six conflicts with zero provider attempts or row changes. Provider cleanup intentionally stayed pending for the local revocation test.

Both recoveries refused two prior devices, retired their registrations, checked the rotated service credential and preserved interrupted work without another invocation. The first stack audit compared the usage payload directly with the saved row and rejected the extra stored room ID. The corrected check verifies both IDs in the event envelope and every field of the row. Each guest powered off with emulator exit 0. The four new reports and the four earlier regression reports matched on repeat. Nineteen Python tests and seven Node tests passed with no skips. Private receipts remain in `docs/local/resources-1217/`. The packaged service, real installations and local web changes were outside the change set.

### Isolated service credential rotation, 2026-12-17

[Debian procedure](../scripts/linux-rehearsal/KEYCLOAK.md#rotate-the-test-service-credential) · [Guest rotation check](../scripts/linux-rehearsal/rotate-secret.py) · [Independent host checks](../scripts/linux-rehearsal/audit-work.py)

A fresh networkless guest exercised the [same release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) after paired recovery. The medium SHA-256 was `a8571a89247e61e428a91628cfe10945f0b3bf490feb0538753563f8c7f931fd`. The operator regenerated the temporary API client's introspection credential in Keycloak. The provider refused the old credential with 401 and confirmed that the same user token was active under the new credential. Before restarting, the agency refused session and history reads and a room creation with 401. The host read all three refusal events from stopped SQLite and verified that no room was created.

The operator replaced just the credential field in the guest's private runtime file. After restarting under systemd, the same access token reopened the same device and agency. Refresh rotation then succeeded. Both previous installations were still denied. The approved file and partial reply survived with one usage estimate and no repeated invocation. The guest checked the service and proxy journal and the unmounted 64 MiB test volume for the two literal credentials and their HTTP Basic encodings. These four patterns were absent. This does not cover other encodings, the identity database, process memory or deployment logs outside this test.

The guest shut down with emulator exit 0. Independent checks rejected twelve altered database copies. Both earlier recovery modes reproduced their previous reports. Fifteen Python tests and seven Node tests passed with zero skips. The private evidence is in `docs/local/rotate-1217/`. No production credential was acquired or changed. Deployment-specific custody, operator recovery, resource limits, private routing and installed clients remain separate.

### Supervised recovery of interrupted work, 2026-12-17

[Reproduction steps](../scripts/linux-rehearsal/KEYCLOAK.md#recover-through-the-supervised-https-service) · [Service driver](../scripts/linux-rehearsal/recovery-service.mjs) · [Host audit](../scripts/linux-rehearsal/audit-work.py)

The previous paired-backup test now has a supervised Debian variant. The source task still uses the in-process test driver and a separate worker that exits after the first streaming commit. The recovered agency runs from the unmodified [653cbc1 package](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) under its packaged systemd unit behind nginx on loopback. Independent media inspection matched 43 compiled files and 76 package archives. The final recovery image SHA-256 was `314b78209805d78f074a91df5d5b54fc21a72b5cbdf17d39404a1fded262a5c3`.

Two installations rotated through the restored Keycloak database. The agency returned HTTP 401 for each before provider logout. With the service stopped, the compiled cleanup worker used the existing test policy scoped to those two temporary registrations. Both durable jobs completed. The operator disabled the cleanup principal, enrolled one replacement with the packaged CLI and restarted the agency. The replacement signed in with the original MFA factor. Exact retries preserved the approved 35-byte file and the interrupted 50-byte reply, one estimate and no extra invocation. A subsequent service restart preserved that history. Refresh rotated for the replacement and both old tokens still failed.

The first run powered down cleanly and the host read back the stopped databases, but the launcher lost the emulator exit status. A second run used new disks and retained the original process handle. Exit code 0 and clean shutdown were observed. The final host check bound the internal and public client identifiers from both SQLite databases to independent PostgreSQL reads. Each original registration retained one session in the source. Only the replacement retained a registration and session in the recovered database. No orphaned client sessions remained. The independent reader rejected eleven altered copies, including a missing completion event. The earlier direct-handler volume reproduced its original report.

The separate same-agency regression used new disks and the shared HTTPS setup. Two Debian boots, an automatic service restart after a forced crash, issuer outage and recovery, and a final authenticated reopen passed. The original active device saw the same history. The revoked device remained denied with provider cleanup intentionally pending. The host checked 44 replay events. Six exact and six conflicting requests on a stopped copy triggered zero provider attempts and changed zero rows. Fourteen Python tests and seven Node tests passed without skips.

The local evidence directory is `docs/local/restore-service-1217/`. These are synthetic registrations in an offline guest. Recovery used automated forms, temporary keys and deterministic mock inference. The service has no retirement credential. No ordinary installation acquired unattended retirement authority. Operator key custody, long-running operation, private routing and installed Windows and iPhone acceptance remain open.

### Paired restore with an interrupted inbox task, 2026-12-17

[Debian procedure](../scripts/linux-rehearsal/KEYCLOAK.md#restore-an-interrupted-inbox-task) · [Windows procedure](POSTGRES_IDENTITY_LAB.md#interrupted-inbox-and-two-original-installations) · [Independent comparison](../scripts/linux-rehearsal/audit-work.py)

Windows and an offline Debian 13.8 guest independently exercised the compiled [653cbc1 release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) with Keycloak and PostgreSQL. The 43 compiled files matched the release. The recovery medium SHA-256 was `5f59de61a3a78d71d6ae20f218bd288bd95f41d8aab26e21b1f289aa885addac`. Neither exercise changed the service or authorization model.

Two original installations signed in via automated MFA forms. The first approved a mock file write. The second sent an inbox request and was locally revoked. The first activated it in a separate agency process, which exited immediately after persisting nonempty streaming output. The archive captured the unfinished task and outstanding reservation. Capture with the issuer online and four invalid restore attempts failed. A clean paired restore changed the agency epoch.

Both original installations obtained rotated provider grants. The recovered agency refused both before provider logout. The lab then confirmed that logout invalidated both refresh and access tokens and disabled both old registrations. A replacement installation signed in using the existing factor. The previous epoch and repeated approval were rejected. An exact send and activation returned the original objects, while two conflicting retries failed. Both environments preserved the 35-byte approved file, the 50-byte partial reply and the original completed operation. One estimated usage entry accounted for the interrupted attempt, with no reservation left and no new invocation.

All six Debian checks passed. The host verified clean shutdown, emulator exit 0, the volume digest and both stopped agency databases. Independent PostgreSQL reads found no sessions for disabled clients. The temporary Debian recipient key expired with the guest. Windows passed nine combined checks and nine single-device regression checks. The Windows inspector separately decrypted each archive, checked the workspace and inspected the PostgreSQL dumps. It matched both archived installation sessions to their SQLite device bindings in the combined test. Both Windows clusters stopped and confirmed test realm cleanup. The combined inspector rejected eight changes on separate in-memory databases in each environment. The 13 Python and seven Node tests passed. All three readbacks matched after lossless compression.

The local evidence directory is `docs/local/restore-work-1217/`. The test images from 18 earlier disposable runs are retained in a local deduplicated ZIP with a manifest and individual reconstruction tool. Two independent readers verified every original byte before the temporary copies were cleared.

These checks used direct requests to the compiled agency, synthetic owner accounts, real local identity providers and mock inference. The [subsequent supervised exercise](#supervised-recovery-of-interrupted-work-2026-12-17) covers the restored service, queued provider cleanup and a further restart.

### Authenticated Debian reboot, 2026-12-17

[Reproduction steps](../scripts/linux-rehearsal/STACK.md#reopen-the-same-agency-after-a-full-reboot) · [Guest check](../scripts/linux-rehearsal/stack-reboot.mjs) · [Independent audit](../scripts/linux-rehearsal/audit-stack.py)

The [653cbc1 release](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) ran on an isolated Debian 13.8 guest with PostgreSQL, Keycloak, nginx and the packaged systemd service. The rehearsal media SHA-256 was `2530050c429913c530249a5c67ce4be406e2463eccf7f87023420f4d14da2994`. Independent media readback matched the pinned archives, 76 distinct dependency packages, 32 server and shared outputs and 11 web assets. No application code or device policy changed for this check.

The first attempt stalled during the second kernel startup with WHPX virtual processor exit code 4. The databases had stopped and the agency disk had been unmounted. The test process was stopped after its CPU and log ceased advancing. The audit rejects this attempt. A fresh run with the same medium and `clearcpuid=hypervisor` on the guest kernel command line completed both boots and powered down with emulator exit 0. The Windows host stayed running.

Two protocol clients signed in with MFA. On the first boot one mock task completed and a second was interrupted by a process kill after a committed stream write. Systemd recovered the service. A local device revocation cut off the open stream. The other device lost access during an issuer outage and regained it after the issuer returned. After an orderly service stop and full guest reboot, the original volume hash matched before remount. The second boot reused the databases without provisioning users or enrolling devices. Both refresh grants rotated. The revoked installation received HTTP 401 with the new token. The active installation recovered its original session and matching history.

Two independent reads of the stopped SQLite database confirmed 44 replayed events, 1,250 bytes of preserved partial output, one invocation and one usage entry per task, 13 successful commands and six session refusals including the anonymous probe. Six exact retries on a copy returned the existing results. Six conflicting requests were refused. There were no new provider calls or changed rows. Three altered request fingerprints produced conflicts. Nine incomplete or altered boot records were refused. The earlier single-boot audit still passed. The first offline upgrade test could not start Git Bash through the restricted process boundary. With Git Bash available, all 13 Python and seven Node tests passed.

Local evidence is under `docs/local/reboot-1217/`. Test credentials stayed in the disposable lab. The temporary key drive's backing file remained blank. No key or disk is included in Git. The per-boot lab hook starts the services. This covers a real guest reboot of the same agency after a service crash. A whole-machine power loss during a write, a coordinated backup restore with device invalidation, unattended service startup under production secret custody and installed Windows/iPhone use over a trusted private route remain separate. Provider cleanup intentionally remained pending for the denial test.

### Debian restart and request retries, 2026-12-17

[Release 653cbc1](https://github.com/calebaiken/polyloquy/commit/653cbc1a7bae54a44f676bac94597244a8588b92) · [Procedure](../scripts/linux-rehearsal/STACK.md) · [Host audit](../scripts/linux-rehearsal/audit-stack.py) · [Retry check](../scripts/linux-rehearsal/check-stack-retries.mjs)

Two builds produced SHA-256 `3f35dab1c4a0f2040c721e390ea65c4fcb564f71f520e6ed3d12464b2b5ae7c8`. The offline medium had SHA-256 `c2abdcafb9876cbc9ed3d04485431a7a54a2dcfcd9c92e6e5af67dff0a03f428`. Independent readback matched 76 distinct dependency archives across both releases, all 32 compiled server and shared files, and 11 web assets. The host retry check used the same 43 compiled files.

Two separate Debian 13.8 boots ran without a network adapter, each on a fresh overlay of the stopped Keycloak staging image with its own blank agency disk. Both staged the release and installed 75 production packages offline. The services used PostgreSQL, Keycloak, nginx and the packaged systemd unit. Two protocol clients signed in with MFA. The proxy checked anonymous, origin and host refusals. Each run completed a mock inbox task, restarted normally and returned the same result on retry.

During a second task the guest confirmed a durable partial reply before killing the server. Systemd restarted the service automatically once. Each disk held one completed task and one interrupted task, with one invocation and one usage entry per task. The last streamed text matched the saved 1,058-byte partial reply. Each run replayed 44 events. Local revocation interrupted a stream. The other device failed closed during issuer outage and recovered after the issuer returned. Both guest logs ended successfully and powered down. The first Windows process observer did not retain the emulator exit code. The repeat retained the original handle and observed exit 0.

Two SQLite readers agreed on each stopped database. An independent comparison confirmed two boot IDs and 28 distinct agency, device and work identifiers. The first comparison expected the room field inside every usage payload. Checking the event envelope and the payload against the stored row resolved that discrepancy. Every backing image and both stopped volumes retained their hashes.

On fresh copies, six exact retries returned their existing objects and six conflicting retries were rejected. No provider was called and SQLite recorded zero row changes during retries. Separate copies with an altered send, activation or run fingerprint each produced the expected conflict. The host suite passed 13 Python and six Node tests.

Both Windows HTTPS exercises passed the same retry checks. The real Keycloak run verified two MFA grants, 46 replayed events, six additional evidence refusals, two issuer starts and zero test realms left in PostgreSQL. The second exercise used a synthetic issuer. No paid inference was involved.

The test deliberately leaves provider cleanup pending to demonstrate that the agency can independently revoke a still-valid provider grant. This exercise uses temporary guest secrets and automated sign-ins. Full-machine restore of this interrupted state, system-browser login, installed Windows and physical iPhone pairing, trusted private networking and sustained operation remain open. Detailed receipts stay in the ignored `docs/local/guest-1217/` directory.

### Bounded replay and slow connections, 2026-12-17

[Sync contract](SYNC_CONTRACT.md#implemented-local-json-catch-up) · [Event delivery](../server/event-delivery.ts) · [Dart HTTPS check](../scripts/verify-loopback-https.mjs)

All three new regression tests failed on the preceding server. The authenticated connection ended early, a deliberately stalled writer received extra frames, and JSON replay exceeded 4 MiB. The updated Windows run passed all 334 tests with zero skips. A single authenticated stream carried 82 ordered events (7,693,229 bytes) including concurrent and live writes. Revocation removed the stalled listener immediately. A 52-event UTF-8 history split into 4,085,142 and 2,162,792 byte pages. A larger individual event returned 413 at its own cursor.

The separate nginx check used Dart clients and a synthetic issuer. All 80 messages survived a multipart snapshot. Two replay pages and one stream agreed on the 80 IDs. Two clients exited during mock work and agreed on reopening. Retrying activation produced one invocation.

With real Keycloak, PostgreSQL and disposable MFA on Windows, two protocol clients completed the ten-stage interruption exercise. One mock job completed and another remained interrupted, with two invocations in total. An independent readback verified 45 events and rejected six altered controls. Local revocation and issuer outage checks passed. The temporary realm was absent from both HTTP and SQL readback after cleanup. All 26 recorded input hashes matched the isolated source and build.

The work used automated login forms and loopback HTTPS. Installed-client pairing, system browser behavior, physical iPhone, trusted private HTTPS, Linux service restart and sustained multi-device load remain open. Detailed receipts stay local under `docs/local/replay-1217/`.

### Interrupted inbox work over HTTPS, 2026-12-17

[Rehearsal and audit](../scripts/linux-rehearsal/STACK.md#interruption-and-evidence) · [Windows Keycloak procedure](../scripts/linux-rehearsal/STACK.md#windows-with-keycloak-and-postgresql)

Two disposable protocol clients completed password and TOTP login through Keycloak with PostgreSQL, then used nginx to contact the compiled agency. The first mock request finished before a restart. The second was interrupted after a separate reader observed committed partial output. Retrying both commands returned the original IDs. The interrupted task retained the partial reply, one provider attempt, one estimate matching the reservation and no result communication. Both clients agreed on the recovered state. Revocation stopped replay. A refreshed grant remained locally refused. The other grant failed closed during the issuer outage and worked after the same issuer database reopened.

The final Windows run passed all five checks. The independent SQLite audit matched 45 replayed events and rejected six altered copies. Two additional synthetic issuer runs matched 45 and 46 events respectively. Stream writes can vary between runs. The synthetic proxy's readiness probe initially exposed a wrong refusal count in the verifier. A later synthetic repeat caught a signing key scope error after adding the real issuer. Both were corrected and a direct sign-in regression added. The final 63 focused Node tests, 12 host checks, offline installer regression, two Dart client HTTPS exercise and sealed restore passed. The test realm was absent on SQL readback. Both issuer processes and the owned cluster stopped. See the ignored `docs/local/stack-interrupt-1217/verified-handoff.json` for reproduction evidence.

The updated offline medium has SHA-256 `9266e727b27e23a83508574335f1d177dbf268a75c08ca2a6732b8201acd857c`. Independent readback matched both archives, 150 package bindings, ten scripts, the 31 server and shared files built for this check and 11 web files from the prior candidate build. Boot it on a fresh overlay of the stopped Keycloak staging image and run the matching host audit. The 2,200 MiB disk minimum was unmet. The Debian systemd crash path remains unexecuted on this revision. Keep installed-device, trusted private endpoint and production recovery acceptance open. The real identity service was local, logins used automated forms and model work was simulated.

### Windows 0.1.24, 2026-12-17

[Client fd11170](https://github.com/calebaiken/polyloquy/commit/fd111708c1c3dc17532c862129026f23c3635667) · [Windows package verification](../packaging/windows/README.md#0124-windows-package-verification)

Build 25 packages the credential readback and brief cache lock fixes. The full source suite ran before the version-only manifest bump. The subsequent release build verified its locked packages offline and the portable ZIP against the committed client. The unsigned MSI passed package validation and independent payload readback. A hidden, signed-out standalone run checked four destinations and three bundled runtimes. The previous 0.1.20 installation remains untouched. No installed-client sign-in, upgrade, protected ticket, physical phone or Linux acceptance follows from this result. The next Windows check needs a clean account or test machine for the installed 0.1.23 to 0.1.24 upgrade, Start launch, protected entry and removal. Retain the prior negative results below.

### Windows credential readback, 2026-12-17

[Reproduction and failure rules](NATIVE_AUTH.md#windows-sign-out-readback) · [Agency restart test](POSTGRES_IDENTITY_LAB.md#retrying-after-replacing-the-agency-process)

A storage-only experiment reproduced three sign-out failures in 20 rounds using separate Flutter processes. In all three, the Windows credential read immediately after deletion returned false with last-error zero. The fallback session entry contained the signed-out marker. The test did not determine where the error code was lost. This explains a reproducible failure path, but the earlier combined failures lacked enough detail to attribute every one to it.

The Windows store now repeats that inconclusive read once while holding the same lease. Definitive errors still fail. The same four-process sequence then passed 40 rounds. The committed standalone check passed another 20 rounds in 81 engine launches with no fallback. Both subsequent Keycloak/PostgreSQL rehearsals passed, including the second after sharing the compiler between labs. Separate SQLite checks each found 12 commands, two revocations, one passive Inbox delivery, zero task activations and one mock invocation through agency process replacement. Both test realms were removed and clusters stopped.

Flutter analysis, 217 tests across 27 files, 21 Node checks and four independent chronology tests passed. These are Windows component results. Installed system-browser sign-in, physical iPhone sync, deployment trust and combined Linux recovery remain open. Retain the earlier negative evidence below.

### Retrying through an agency process replacement, 2026-12-17

[Rehearsal and independent readback](POSTGRES_IDENTITY_LAB.md#retrying-after-replacing-the-agency-process) · [Offline key and file cleanup](NATIVE_AUTH.md#saved-discussions)

The opt-in Windows run used automated Keycloak forms, two MFA logins, one consumed invitation, six Flutter engine launches and separate temporary vaults. It replaced the agency listener and scheduler with a new process on the same database after disconnected completion. The test proxy observed 502 while the listener was down and 401 at the protected endpoint after restart. Clients explicitly retried a mock run and an Inbox delivery whose first responses were replaced with 503 after commit. Successful replays returned the same IDs with 201.

Eight isolated attempts used successive test revisions. All eight stopped databases passed integrity and foreign key checks. Each recorded 12 commands, one invocation, one passive delivery, zero agent activations, two revoked devices and a successful remote logout. All eight disposable realms were removed and their PostgreSQL clusters stopped. Four attempts passed the whole rehearsal, including the final revision and two with temporary diagnostic tracing. Four failed at local sign-out. The failures remain failures even though fallback cleanup completed.

One failure showed a remaining session entry, with neither cache key nor files present. This may have been the signed-out marker. The cause is unresolved. A separate 65-iteration Windows credential and encrypted draft loop did not reproduce the failure. The final test vault reports the failing operation and only three presence flags on error. Its successful run therefore does not identify the earlier cause. Repeat under the same conditions when disk space permits, and keep sign-out acceptance open.

The Windows cache change retries only a sharing violation during removal and rechecks each file before another attempt. A real Windows file handle reproduced the short-lock failure on the prior implementation. The transient and persistent lock tests passed with the change. Persistent locks still raise an error after key retirement. The change is in source and is outside the 0.1.23 installer.

Flutter analysis and all 214 tests across 26 files passed, as did the final lab entry analysis, 21 Node checks and four Python tests. The read-only verifier rejected 12 altered receipts and a prior successful receipt missing the restart. Test results and synthetic databases remain local. Installed browser sign-in, trusted private HTTPS, signed iPhone operation, isolated Linux service recovery, abrupt mid-inference interruption and a real provider remain separate checks. No change to permissions, registration authority or deployment settings.

### Windows 0.1.23, 2026-12-17

[Native client 76398d5](https://github.com/calebaiken/polyloquy/commit/76398d5888c4195b3fcdf1a35893d87ac6c66d5c) · [Windows package checks](../packaging/windows/README.md#0123-windows-package-verification)

In Activity, the owner can search all workspace runs and select a different discussion for review. The list initially renders up to 25 results. Waiting counts reflect run states. Actual approval and artifact rows remain in the live discussion projection. A captured selection from an older snapshot is ignored. Navigation, failed access or suspension during the read drops the pending selection. Actions and artifacts remain subject to existing checks.

Windows analysis and 212 tests across 26 files passed on the archived private source with the tested client changes. The initial setup lacked a compiled server, one malformed test list needed a type correction and a restricted Credential Manager check could not open its test entry. After compiling the matching server, fixing the test and using a disposable Windows credential, the three groups passed with 88, 55 and 69 tests. The Activity widgets covered 320, 402 and 1280 logical pixels, with 150% text at 320. The large history fixture preserved a draft across a switch, read 23 artifacts and left one request pending with zero invocations. Two authorized native client models also opened the same review through different paths. Only one decision succeeded. Both recovered the same outputs with exactly one mock tool call and one continuation.

The Windows build used a clean archive, the offline lock and three verified plugin junctions. The 15 portable payloads matched the extracted MSI cabinet, which also contained three pinned Microsoft runtimes. Five packaging tests and three identity staging tests passed. Validation reported 18 ICE91 per-user warnings and one ICE60 Material Icons language warning. The first hidden launch offered no visible window handle. An accessibility check found its process-owned window. A second start reached the window before Flutter mounted. After waiting for its child view, the verifier checked Agents, Activity, Inbox and Conversation and recorded exit code zero. This verifies hidden navigation on an unconfigured standalone copy. The authenticated scenarios used test clients and a local agency.

The installed 0.1.20 executable and registration were preserved. Verify fresh installation, 0.1.22 upgrade, foreground ticket entry and uninstall in a clean Windows account. Actual system-browser authentication, physical iPhone installation, cross-device recovery and an independently operated Linux agency remain open. Resume the Linux rehearsal only with sufficient host resources. The interrupted enrollment recovery decision is still pending.

### Offline Linux upgrade inputs, 2026-12-17

The Windows checkout at [6829775](https://github.com/calebaiken/polyloquy/commit/682977542a1170b61be8f6b0fe07f701d0e19efe) built the Linux release twice. Both archives had SHA-256 `379cc28baf31a4acd749b8721b538a7be2711406cb0ad4f4fee6e65c667cdeed`, 55 payload files and 75 locked production packages. Independent readback matched all 42 compiled outputs to the tested copy. A separate Windows nginx exercise ran the release-matched service with a synthetic issuer. It observed one invocation through restart and retry, 27 replayed events, one local revocation and HTTP 401 during issuer outage.

The earlier Linux cache covered the previous release at `1d5e437` but lacked `semver` 7.8.6. The guest startup script used to skip the new medium's cache when a parent image carried a cache directory. The [updated offline installer](../scripts/linux-rehearsal/README.md#prepare-the-inputs) stages dependencies for each missing release from the current medium. With Git Bash and npm offline, the old set failed the new lock with `ENOTCACHED`. Both releases then installed from the combined set. All 150 installed package versions and integrity values matched their respective locks. Repeated installation was refused. Twelve existing host checks and the new two-version offline regression passed.

The combined test ISO has SHA-256 `41f3a68272984579fc0d54f0c4080cace0f2def04d05dd1b740b8c43d3e3ab45`. Independent readback verified both archives, 76 distinct package contents and the requested guest scripts. See `docs/local/inspect-enrollment-1217/verified-handoff.json`. The Linux guest did not start during this step. Its 2,200 MiB disk threshold was unmet. The earlier Debian guest results still apply to their earlier revision. The new combined boot and operational recovery remain open.

### Read-only enrollment inspection, 2026-12-17

The [stopped operator diagnostic](E1_ENROLLMENT_ADMINISTRATION.md#read-only-operator-inspection) uses the same durable condition as live invitation admission. It reports retained custody separately from outstanding creations. New and existing vault reads reject multiply linked credential files. No provider call, mutation, grant or automatic settlement was added. The [proposed recovery step](E1_ENROLLMENT_ADMINISTRATION.md#recovery-boundary-awaiting-approval) awaits approval.

The compiled diagnostic ran against three stopped Windows agencies from the two most recent registration rehearsals. Both abrupt exits left one outstanding creation, one without a credential and the other with an unverified credential. The controlled test held four retired registrations with no outstanding creates. Separate Python readback matched all six rows. The 14 agency and custody files retained their original hashes. Deliberately swapping three pairs of stores returned failure with empty standard output and a fixed diagnostic. The first Windows CLI check rejected mixed path separators. Normalizing absolute CLI arguments fixed the problem and the repeat passed.

The isolated source passed type checking, both builds and 330 regression tests without failures or skips, including ten new inspection tests. A separate repeat of the release entry tests included the new command. All five linked commands rejected missing arguments. The local evidence index is `docs/local/inspect-enrollment-1217/verified-handoff.json`. These are Windows results. Operator reconciliation, installed cross-device acceptance and operational Linux recovery remain open.

### Abrupt registration exit, 2026-12-17

Two [abrupt exits](POSTGRES_IDENTITY_LAB.md#abrupt-agency-process-exit) in separate Windows test agencies left one durable unresolved registration each. Neither the original nor a fresh request could bypass the block. Local retirement removed delivery material and retained the marker. The issuer still held both registrations until disposable realm cleanup. This prevents duplicate dispatch but also prevents new invitations pending operator reconciliation. No startup permissions or production behavior changed.

The stopped database verifier matched ten attempts to eight responses, two missing completions, no additional grants and no retry dispatches. The controlled cancellation scenario passed again on the same build. All 17 lab checks passed. The checker rejected 20 modified crash reports and 16 modified controlled reports. Both clusters stopped with no test listeners remaining. Local evidence is indexed in `docs/local/registration-crash-1217/verified-handoff.json`. The current tests skip normal worker shutdown after a completed upstream write. They do not simulate power failure or a partially written database page.

### Registration interruption and request audit, 2026-12-17

[Reproduce the isolated test](POSTGRES_IDENTITY_LAB.md#interrupted-registration-across-agency-restarts). Three Windows agency processes reopened the same local store and credential vault against a disposable Keycloak 26.8.2 and PostgreSQL 18.6 fixture. A lost creation response, lost profile update and late cancellation each blocked invitation delivery. Retrying issued no second create and granted no device access. A separate fresh invitation was delivered once and replay was refused. Only the cancellation left a confirmed credential for the internal cleanup check. SQL confirmed removal of that one registration. Two uncertain registrations remained until the test realm was removed.

The first run recorded only nine distinct request IDs for 16 audited commands. A regression reproduced the reuse across application restarts. The server now assigns a random UUID per request, ignores supplied request IDs and preserves the same ID throughout that request. This leaves business retry keys unchanged. The second run recorded 16 distinct IDs. Independent readback rejected the first report and all 16 altered variants of the second report. The readback checks stopped databases and the source and build digests against trusted local evidence.

On the isolated private source, 320 regression tests and 15 identity and registration checks passed. Type checking, server compilation and the web production build passed. Detailed local records are indexed in `docs/local/registration-faults-1217/verified-handoff.json`. The web redesign remains separate. The tests used controlled process exits and real loopback provider calls. Unexpected termination during registration, operational reconciliation, installed cross-device login and isolated Linux recovery remain open. Ordinary startup and permissions are unchanged.

### Windows 0.1.22, 2026-12-17

[Client 8953f7f](https://github.com/calebaiken/polyloquy/commit/8953f7f13dc098b5512f943186cee0ecf40cf7dc) · [Build and verification](../packaging/windows/README.md#0122-windows-package-verification)

Built the unsigned x64 MSI from a Git archive with locked offline Flutter dependencies and the three pinned plugin directories linked after metadata generation. SHA-256 is `f50b3ed90f0714c6e787e516d03ef851c41fae34b8416ba33aad5a5161a5b212`. An independent read of the MSI tables and embedded cabinet checked the new product code, both upgrade bounds, the 15 application files and three runtime files. Validation reported 18 ICE91 and one ICE60 warning. Five portable package tests and three staging tests passed.

**The install guard stopped before changing this account.** Windows already had 0.1.20 registered. Use a clean standard-user profile for fresh installation, Start launch, upgrade from the pinned 0.1.21 MSI, retention and uninstall. Keep the installed version intact until the owner chooses to change it.

A separate standalone folder matched all 18 file hashes. A hidden launch had no testable window and a subsequent calibration failed to exit in time. After launching visibly and calibrating with the app open, the standalone control test passed with synthetic input. It observed app-local runtimes, protected ticket entry, replacement, cancellation, Inbox navigation and exit code zero. The existing 0.1.20 executable retained its hash. No account, browser login or MSI lifecycle was exercised in the standalone check. Keep the earlier attempts, standalone evidence and live test records under `docs/local/owner-issue-1217/`.

### Owner invitations and overlapping reads, 2026-12-17

[Owner steps](NATIVE_AUTH.md#from-an-enrolled-owner-client) · [Windows rehearsal](POSTGRES_IDENTITY_LAB.md#single-use-windows-enrollment)

A signed-in installation can request, check and retire a reservation and confirm one-time delivery. The client separates the public setup and ID from the visual ticket. After losing focus, only the public record for an eligible, unrequested ticket can resume in memory. The session, device and server record must still match. The app never replays a delivery attempt. No new server permission is enabled.

A second rehearsal failed a combined connection and agent check before invitation creation. A controlled overlapping read reproduced early selection completion. The old client returned while disconnected. Callers now share one follow-up snapshot, and an incompatible stream cancels queued readers. An offline test initially waited for the follow-up while holding back its own denial. It now checks the immediate cached view with sending disabled, releases the denial and verifies the view is gone. The original live assertion alone cannot establish the exact cause of that failure.

Strict Dart analysis and 203 Flutter tests across 25 files passed on the revised client. Ten identity guard tests passed. The final Windows rehearsal used the client service to issue and deliver a ticket. Its public setup matched the operator export. The independent readback verified 12 commands, one consumed record and two duplicate rejections (409). After simulated 503 responses, one mock invocation and one passive Inbox delivery survived retry with no activation. Completion occurred 2,268 ms after exit and 23 ms before the next launch. The lab verified two revocations, disposable realm removal, database shutdown, 44 source hashes and no remaining listeners.

Use two separate installations for the next test. Confirm owner sign-in, private transfer, focus loss before delivery, direct ticket entry and sign-in in the system browser. The ticket is visual only and screen capture remains possible. This Windows exercise uses six sequential Flutter test processes, automated forms, a private pipe and a mock provider. Installed owner issuance, a physical iPhone, separate-host trust and operational Linux remain open. Local records are under `docs/local/owner-issue-1217/`.

### Single-use native enrollment, 2026-12-17

[Reproduction](POSTGRES_IDENTITY_LAB.md#single-use-windows-enrollment) · [Provider profile](E1_ENROLLMENT_ADMINISTRATION.md#pinned-registration-round-trip-2026-12-17)

Two fresh Windows rehearsals passed with a real disposable Keycloak realm, PostgreSQL and one operator grant each. A signed-in Flutter test client issued the invitation. The second client authenticated separately and claimed it. Both repeat delivery and repeat claim returned 409. The service token had the single scoped create role. Six administrative probes and an unrelated client scope were refused with 403. Anonymous creation failed. Both clients rotated credentials and recovered separate drafts. Peer access was refused with 401 while both provider sessions still existed.

The independent SQLite checks found 12 matched commands per run, a consumed enrollment, one mock invocation at zero cost, one passive delivery, no activation and two local revocations. The mock finished 2,273 and 2,269 ms after closing the last client, respectively, and 39 and 43 ms before the next launch. Realm removal, stopped PostgreSQL, source hashes and listener shutdown were checked. Provider retirement jobs remained pending before realm removal. The verifier also accepted the earlier seven- and nine-command fixtures and rejected 23 modified reports in memory.

Early runs exposed built-in service scope and subject assumptions, a rejected owner scope and a reset logout flag. A later attempt failed the Flutter logout check despite a recorded HTTP 200 and both server revocations. Its precise cause is unresolved. We separated the checks for cleanup and confirmation before the two passing runs. No sign-out requirement was relaxed. Retain the failures in the local record.

Strict TypeScript, server and web builds, Dart analysis, 10 protocol guards and 319 regression tests passed, including 26 registration cases. See the ignored `docs/local/native-invite-1217/` handoff. This tests six sequential Flutter tester processes with automated forms on a single PC. The invitation issuer is test code. Installed issuance, manual transfer, system-browser sign-in, live provider fault recovery, trusted cross-host operation, a physical iPhone and operational Linux remain open. Production startup and the 0.1.21 installer are unchanged.

### Inbox recovery, 2026-12-17

[Windows 0.1.21 build 22](../packaging/windows/README.md#0121-windows-package-verification) from `b8cc797` passed fresh installation on retry and upgrade from 0.1.20. The first run lost keyboard focus. The passing runs used the blank setup field to focus the application. An independent read of the cabinet verified the 18 installed files and both upgrade rules. Five portable package tests and three staging tests passed. The package is unsigned. Nine modified identity receipts were rejected, including missing Inbox evidence and altered delivery history.

[Native cache and downgrade notes](NATIVE_AUTH.md#saved-discussions) · [Identity rehearsal](POSTGRES_IDENTITY_LAB.md#two-windows-installations-with-keycloak)

Two Windows Flutter test registrations used a disposable Keycloak realm with MFA, PostgreSQL and loopback HTTPS. After two deliberately lost receipts, explicit retries from a fresh process returned the original delivery and the original run. A separate read of the stopped database verified nine audited commands, two request records, one passive delivery, no task activation and one deterministic mock invocation. Work finished 2,279 ms after the last client exited and 14 ms before the next process started. Each registration kept its own drafts. Reconnecting the revoked peer returned 401. The surviving registration remained authorized. The disposable realm was removed, PostgreSQL stopped and no test listeners remained.

The single full Flutter pass exhausted Windows memory. Three completed sequential groups covered all 25 files with 78, 46 and 69 passes. Strict analysis, five protocol checks and the final 17 cache tests passed. The Python verifier also accepted the prior seven-command rehearsal. Tests preceded the release version change. Keep the unsuccessful attempts, detailed evidence and source snapshot under `docs/local/native-mail-1217/` and the identity reports out of Git. The local web redesign is excluded. These profiles used automated forms on one host. Installed system-browser sign-in, deployment trust, physical iPhone, real-provider and operational Linux acceptance remain open.

### Two Windows registrations with a real issuer, 2026-12-17

[Reproduction and scope](POSTGRES_IDENTITY_LAB.md#two-windows-installations-with-keycloak). Two Windows Flutter tester profiles authenticated to one compiled agency over loopback HTTPS, using separate Keycloak public clients, S256, password and TOTP. The login forms were automated. Each process initially refused the untrusted certificate and subsequently trusted only the disposable additions in-process. The agency used operator grants for the synthetic owner. The MSI, browser UI and invitation handoff are separate tests.

The integrated rehearsal passed twice after shortening the Windows test cache path. The first attempt stopped before sign-in when its generated path exceeded the Win32 limit. On the instrumented repeat six sequential launches used separate Credential Manager slots. Both registrations rotated their refresh tokens, recovered distinct unsent drafts and agreed on the exact transcript. The agency committed the sender's command but the test changed its response to 503. The deterministic mock completed 2,240 ms after the second client exited and 41 ms before the next launch began. An explicit retry returned 201 for that same run. A separate read-only SQLite check confirmed seven audited commands, one request, one run, one job attempt, one invocation, one usage row, zero mock cost, two messages and one matching artifact.

The owner revoked the sender. The agency denied its fresh session check with 401 while both provider sessions still existed. The sender cleared its protected cache, the owner reconnected with 200 and signed out, and the readback confirmed both revocations and pending cleanup bindings. The disposable realm was removed and absence checked by HTTP and SQL. The lab intentionally stopped its Java child. PostgreSQL fast stop returned 0 and final status 3. No owned processes, identity listeners or client cache data files remained. Generated keys and test databases remain inside the protected local fixture.

Seven modified in-memory receipts failed verification, covering shutdown, path traversal, overlapping processes, transcript substitution, timing, issuer and response codes. Keep the failed and passing reports and the local handoff under `docs/local/native-pair-1217/` and `docs/local/keycloak-lab-*/` out of Git. The mobile web redesign remains local.

**Next acceptance work.** Exercise the installed Windows client with a disposable owner, real system browser and trusted private endpoints. The current test uses one Windows host, local certificates and a deterministic provider. Physical iPhone installation with signing, protected storage, lifecycle and cross-device convergence remain open. Independent Linux installation and recovery remain open. No public exposure, production account, new tool authority or purchase was involved.

The first full run in a source archive passed 266 of 309 tests. The missing ignored lab parent caused 36 failures before database creation. Seven HTTPS cases correctly rejected the runner's global Node options. Enrollment tests now create their project-local parent on demand and reject redirected parents. With memory limits passed directly to Node and no inherited options, all 309 tests passed serially from an initially absent lab directory, with no skips. TypeScript checking, Dart analysis of the new client, five protocol guard tests and three Windows staging tests also passed. No production authentication, permission, app or installer code changed.

### Concurrent Windows clients, 2026-12-17

[Windows 0.1.20 build 21](../packaging/windows/README.md#0120-windows-package-verification) from `4d5cd1e` passed fresh installation and upgrade from 0.1.19. Both checks verified 18 files, Start launch, protected enrollment input, Inbox navigation, clean removal and unowned-file retention. A separate cabinet and table read matched the files, product identity and upgrade rules. The package remains unsigned. Local installer evidence is in the sibling `windows-020` directory. The first offline plugin setup lacked symlink privileges. The build used junctions to the locked local plugins.

The extended check passed twice, once with each client winning the competing edit. The repeat completed the bounded task 2,205 ms after the last client exited and 1,685 ms before reopening. The single-client control also passed. Flutter analysis reported no issues. The full test pass preceded the release version bump. The Dart sources match the tested copy.

A delayed authorization previously let a discussion send, cancellation or creation reach the server after the owner left the original context. Three HTTP regressions reproduced the writes. Five delayed mailbox transport cases separately reproduced stale sends, activation, read and control requests, including activation after an agent edit. The shared client now checks the interactive scope before opening a request and before adding its body. [Write and retry contract](SYNC_CONTRACT.md#writes-conflicts-and-offline-behavior).

The extended Windows rehearsal used separate registered Flutter processes with synthetic grants. A barrier after authentication held both version 1 profile edits until both had arrived. The server accepted one (200) and refused one (409). Both clients read the winner at version 2. The test then closed only the peer stream, withheld a snapshot with 503 and changed the profile on the writer. The peer retained its draft, recovered version 3 on its own reconnect timer and wrote version 4. The writer saw version 4 through its original live connection. The stopped database confirmed that the subsequent task used that exact agent, version and label.

Both clients were absent at completion. One manual retry recovered the original receipt after a lost response. One job attempt, one usage row and one artifact remained. Revocation still denied only the writer after restart. This run used loopback, a synthetic issuer, Windows Credential Manager test slots and a deterministic mock. It leaves installed system-browser MFA, trusted private routing, physical iPhone and independent Linux acceptance open.

The first isolated copy lacked Flutter's generated package graph. A subsequent run ended during loading. The next run passed 184 tests and failed one because the isolated server had not been compiled. After compiling the private server revision, all 185 passed. Logs and local receipts are under `docs/local/native-guard-1217/`. The mobile web work is separate and unpublished.

### Windows 0.1.19 and two protected clients, 2026-12-16

The [Windows package](../packaging/windows/README.md#0119-windows-package-verification) pins client source `4811ebf` and build 20. The shared client persists an unconfirmed mock submission before sending it, keeps a newer draft separate, and requires an explicit retry with the original key. 175 Flutter tests and analysis passed. The first installed Inbox observation was inconclusive. The fresh retry and the upgrade from 0.1.18 passed enrollment entry and cancellation, Inbox navigation, clean process exit, uninstall and preservation of a foreign file. Independent reads of the MSI tables and embedded cabinet agreed twice on 18 file hashes, including the 15 portable ZIP entries and three additional runtime DLLs.

The [Windows restart exercise](../packaging/windows/README.md#two-registrations-and-two-agency-restarts) passed on the alpha source with only the test changes applied. Two independent enrolled Windows Flutter test clients used separate protected credentials and drafts with a signed synthetic identity provider. The server substituted a 503 after committing the first POST. The second client had already exited when the writer was terminated. The task completed 2,222 ms after the writer exited and 1,784 ms before the next client launch. Two subsequent agency processes used the same origin and database with exclusive ownership in sequence.

- Neither client sent traffic during offline reading. The writer retried once on explicit instruction with the identical body and recovered the original receipt. Both clients read the same run and message IDs and preserved their different drafts.
- After the operator revoked the writer and restarted the agency again, the writer got 401 and removed its local key and cache. The peer still got 200 and the original history. Two operator HTTP reads agreed. The stopped SQLite database contained one request, one run, one accounted job attempt, one usage record and one artifact. The original single-client exercise also passed.
- The first two-client test incorrectly looked for the device ID in the public pairing document. The corrected driver compares the enrollment and claim results and checks distinct client IDs. A separate control deliberately reversed the expected message IDs for the peer while keeping the contents unchanged. The reader rejected them at the ordered ID check.
- Local evidence is in `docs/local/native-retry-1216/` and the sibling `windows-019/` directory. These tests do not combine installed Windows login, a trusted network route, live Keycloak and a physical iPhone. The MSI remains unsigned. Next, use isolated client profiles and the same privately trusted agency for real system-browser MFA and authenticated restore. Verify iOS signing, Keychain, convergence and session loss on hardware. Keep operational Linux acceptance open.

### Combined Debian services, 2026-12-16

The [offline combined rehearsal](../scripts/linux-rehearsal/STACK.md) passed with the previously packaged server at `1d5e437`, Debian 13.8, PostgreSQL 18.7, Keycloak 26.8.2, nginx 1.26.3 and the packaged systemd unit. The guest used one virtual CPU, 768 MiB of RAM and Windows hardware acceleration. All four services listened only on guest loopback. Two independent test registrations used the same synthetic owner and separate authorization code flows with PKCE and TOTP. These were HTTP clients driving login forms.

| Check | Evidence |
| --- | --- |
| Transport | The packaged proxy configuration rejected an unauthenticated request, an untrusted origin and a mismatched host with 401, 403 and 421 respectively. |
| Task and retry | A mention created an inbox item with no run. Explicit activation completed one bounded mock task. After a systemd restart with a different agency PID, repeated submission and activation returned the original work to both clients. |
| Replay and revocation | The stream replayed 24 events from the supplied last event ID. Revoking its device closed the stream. The agency refused the original token and a newly refreshed token that Keycloak still considered active. |
| Issuer outage | Keycloak started in 39 seconds. While it was stopped the active device received 401. After a 15-second restart with the same database the active session returned and the revoked session remained denied. |
| Readback | PostgreSQL showed one OTP credential, two enabled public clients and no other connections after shutdown of the issuer. Windows verified the unmounted volume digest and two independent SQLite reads. The reads confirmed one run, one job attempt, one usage record, one artifact, the event interval, eight successful commands and five distinct session denials. |

**Failures retained.** Adding a dedicated state disk changed device enumeration. The first guest failed to mount the media and was stopped before the test. The boot hook now locates the sole read-only NoCloud ISO. It selects the state volume separately by serial, topology, size, mount status and a full zero check. The second guest refused to reuse a stopped transient unit name. Each start now has its own unit and readiness log. A fresh third boot completed and powered down. The host audit rejected 11 altered copies or receipts, including extra work, changed retry status, a wrong revoker and duplicated or missing denials. The earlier service audit still rejected its ten negative controls.

**Host checks.** Twelve Python checks and five Node checks passed. The restricted Windows run could not open the test credential store. The same Node checks passed in the normal Windows user context. A separate Windows HTTPS run with the locally compiled agency and a synthetic issuer observed one mock invocation, 27 replayed events, local revocation and 401 during issuer downtime. Event counts belong to each individual history.

**Next evidence.** The live test deliberately left provider cleanup pending to isolate local enforcement. The recovery exercise below covers provider retirement separately. Exercise installed Windows login through the system browser and secure credential store, then test two actual installations against a trusted private route. Verify reconnection after disconnection, expiry and rotation, sleep, pending approvals, offline drafts and retries. Real iPhone installation, Linux client acceptance, private hosting, trusted certificates, operational secrets and an independently operated restore remain open. Do not reuse guest credentials, images or temporary certificates for deployment.

### Live Keycloak recovery, 2026-12-16

**What passed.** In a fresh, offline Debian 13.8 guest, Keycloak 26.8.2 and PostgreSQL 18.7 recovered a synthetic MFA owner, a paired encrypted agency and an approved workspace write. The [opt-in procedure](../scripts/linux-rehearsal/KEYCLOAK.md) used the packaged server at `1d5e437`, OpenJDK 25.0.5, one virtual CPU and 768 MiB of guest RAM. The issuer had only a loopback HTTPS listener. Systemd supervised Keycloak. The driver exercised the compiled agency in process through its request handlers.

| Check | Observed result |
| --- | --- |
| Startup | Fresh and recovered issuers reported ready in 40 and 15 seconds respectively. |
| Backup and restore | A live capture was refused. A wrong digest, wrong archive type, wrong subject and populated destination were refused. A clean restore rotated the agency epoch. |
| Copied credentials | The original access token still introspected as active. A rotated token from the copied session passed signature, owner, client, audience and MFA checks. Polyloquy refused the revoked installation with HTTP 401. |
| Provider retirement | Logout removed the old client session. Refresh returned HTTP 400 with `invalid_grant`. Introspection reported inactive. Both admin readback and SQL showed the old registration disabled. |
| Replacement | The original TOTP factor worked without a reset on a new client. Fresh access returned 200. The stale epoch and repeated approval returned 409. Repeated submission returned the existing run with no additional usage. |
| Independent evidence | After both issuers disconnected, a separate database account verified one OTP credential, one enabled replacement and no sessions on the disabled client. The Windows reader matched the signed-in history across nine SQLite tables, two usage rows, both copies of the approved file, the epoch change, both grant states and the receipt and ciphertext digests. |

**Failure retained.** In the first software-emulated run the guest reported a root disk write failure, an aborted ext4 journal and a failed shutdown script before the issuer became ready. The host recorded resource pressure and sleep transitions. The underlying cause was not established. The disposable emulator was stopped after the script failed. Both QCOW2 metadata checks passed, so disk image metadata alone would have missed this failure. The host audit now rejects these errors even if later markers indicate success. A fresh overlay of the clean staging disk ran with Windows Hypervisor Platform using the same live ISO. Six driver checks passed, PostgreSQL stopped and Debian powered down with an exit marker of zero.

**Windows regression.** The [Windows test](POSTGRES_IDENTITY_LAB.md#coordinated-postgresql-and-agency-recovery-rehearsal) shares the form driver. The prior one-day certificate had expired. A new certificate confined to the test process let all nine checks pass in a fresh PostgreSQL 18.6 cluster. Independent inspection verified the archive and original file, and confirmed grant replacement. Both realms were removed, PostgreSQL stopped and the test listeners were absent. Ten Python checks and four JavaScript driver tests also passed.

The independent host verifier rejected all 14 invalid cases. These included the failed guest, altered package and receipt digests, repeated boots, a still-enabled old client and mixed Windows and Debian databases.

**Limits.** This separate live test never attached the cross-OS recovery disk. The service reboot test and the real issuer recovery ran separately. Verify the deployed agency, issuer, proxy and private client path together. Installed browser login, signed physical iPhone tests and convergence across devices remain open. Neither the ephemeral test keys nor the observed resource use establish production readiness. Detailed receipts stay local in `docs/local/linux-vm-1215/` and `../linux-vm-1215/`.

### Cross-OS identity recovery, 2026-12-16

[Reproduction steps](../scripts/linux-rehearsal/IDENTITY.md) cover the original synthetic Windows recovery archive, pinned binaries, isolated guest and independent Windows readback. This was a database recovery exercise. Keycloak and the agency service stayed stopped throughout the transfer. Only PostgreSQL and the operator tools ran against the restored databases.

**Source and isolation.** The Windows lab used Keycloak 26.8.2 and PostgreSQL 18.6. The Debian 13.8 guest used the corrected release `1d5e437` and PostgreSQL 18.7. Seven packages were checked against the pinned digests from signed repository metadata. A 512 MiB guest staged the cluster. A separate 448 MiB overlay had loopback only, no host shares, fresh synthetic credentials and separate unprivileged service and recovery accounts. The test provides no production capacity estimate.

**Failure and retry.** The first restore run stopped because the unprivileged operator could not read the machine serial. PostgreSQL shut down and the guest reported failure. The root launcher now verifies the serial and hands the operator a read-only marker. The retry used a fresh overlay. A separate Windows Python 3.14.6 crash during shutdown reproduced with just `import unittest.mock`. The tests now call the export parser directly. All seven host tests exited cleanly.

**Results.** The operator recovered the Windows archive, rejected a populated destination without changing its data, refused capture while another session was connected, then captured on Linux and restored to a second database. PostgreSQL stopped and the guest powered down. Both restores changed the agency epoch and left the original grant revoked. The independent Windows audit matched nine application tables and the approved workspace file across the stopped copies and both archives. The data-only PostgreSQL exports matched across all 101 public tables and 1,677 rows, including duplicate row counts. The host compared exports without executing their SQL. Ten separate negative controls rejected the failed boot, a replayed log, four changed verification digests, the wrong restore order, a changed workspace receipt, a different installation ID and a repeated epoch.

**Still open.** Two client session records survived the backup. The exercise says nothing about whether those credentials would be accepted. Keep restored systems isolated until the issuer sessions and old client registrations are retired and stale credentials have been rejected. Verify fresh MFA and new installation access before cutover. Private evidence stays in `../linux-vm-1215/` and `docs/local/linux-vm-1215/`.

### Linux service rehearsal, 2026-12-16

The [offline rehearsal](../scripts/linux-rehearsal/README.md) used portable QEMU on Windows, Debian 13.8 x86-64 with systemd 257, ext4, Node 24.17.0, npm 11.13.0 and OpenSSL 3.5.10. Each guest had one emulated CPU, loopback only, no shared host directories and read-only installation media. An unprivileged staging account installed 75 locked packages offline with lifecycle scripts disabled. All credentials and work submissions were synthetic.

| Release | Revision | SHA-256 |
| --- | --- | --- |
| Previous | `ae4867ec3415cbf3ca42068c669654eb98fdf1a9` | `ce6ad0dc66e49fa9cf1594a9170a04b77654cecd5e60e62393e8954e57b75e5f` |
| Initial candidate | `125fbd86f32e621550f4c70860203f235084079a` | `e7f8d090ee97c296d1d14beb4cde749b78d259a8a0ef7fb028d3c06e5c2dab9c` |
| Corrected candidate | `1d5e437d65e3853e0f77f2b713ac2400128d56f3` | `157e32d39bf6b2815f782005e41902c28f5b5dc253fad45757d51da622e12f52` |

**Initial failure.** The first candidate preserved a completed task across forced restart, rollback and reboot. Capture through `/opt/polyloquy/current` returned success without producing an archive. The independent digest check stopped recovery before cutover. The CLI compared an unresolved invocation path with a resolved module URL. All three packaged commands and the identity measurement helper reproduced this failure through a Windows junction. They now use Node's `import.meta.main`. On older installations use a canonical release path. Check the archive, digest and receipt before relying on any backup.

**Correction checks.** TypeScript and the production build passed on Windows. All 28 focused checks and all 309 server tests passed without skips. Two builds from the clean corrected commit produced identical archives with 54 payload files and 75 production dependencies. The Windows client remains at 0.1.18. This change affects server tooling only.

**Interrupted work.** On the corrected candidate, [guarded recovery](../scripts/verify-restore-interruption.mjs) passed with 448 MiB guest RAM. Two restored starts and four submission replays preserved the partial response and one estimated charge, performed zero restored invocations and left a pending write unexecuted. The exercise used private temporary data and the compiled engine. A separate service test kills the main process after the task has completed.

**Process restart tests.** The default 15-second checks passed on Windows. On the emulated CPU, the cancellation child exited without reaching its deliberate exit code and the inbox server timed out before readiness. The opt-in `--emulated` test mode allowed 75 seconds for the cancellation fixture process and for each server launch. The cancellation fixture needed 20.711 seconds and the five server launches took 17.472 to 19.070 seconds. The 5-second API and 12-second task checks and all product timeouts stayed unchanged.

On a separate 576 MiB guest, the cancellation test recovered four cancelled jobs across two restarts and two retries with one estimated usage row, zero outstanding reservation and no artifacts. The inbox test recovered one paused task across three server processes and completed it exactly once. A separate failed provider batch retained one invocation and one charge across two retries. It published zero approvals, approval events, completed replies, artifacts or results. These process tests used local mode. The supervised OIDC exercise below used separate data.

**Supervised service.** The shipped unit passed systemd verification. The 576 MiB guest ran as the unprivileged service account. Ten checks matched the SQLite lock and the sole loopback listener to the same service PID. The largest sampled systemd memory peak was 97,624,064 bytes, with up to 11 tasks. Anonymous access returned 401. Two synthetic installation grants passed. The separate owner probe could not take the database lock. The mock task remained passive until explicit activation, then completed after the initiating HTTP process exited.

The test upgraded from the previous release, killed the new main process and observed systemd replace PID 870 with 929. It rolled back, re-applied the upgrade and rebooted the guest. Both boots verified each release file against its read-only package. The enabled service came back without a manual start. Both invalid setup and preflight invocations failed explicitly. Online capture through the release link produced a 344,873-byte CMS archive with SHA-256 `f205f82d2f5d3a8875d6453d256df522ab7736246e1a433309eb5f3225911315`. Restore preserved the agency identity, rotated the epoch and revoked both copied grants. The service rejected both previous grants and accepted one freshly enrolled grant.

**Independent evidence.** After power down, the host extracted the two SQLite databases, all associated sidecars and the ciphertext from the stopped disk. A read-only inspection created a zero-byte WAL and a shared-memory index. The initial sidecar check rejected this. A reproduction on a private copy confirmed that a read alone can create both. The updated audit preserves the files, refuses any nonempty WAL and compares normal and immutable SQLite dumps. Both databases passed integrity and foreign-key checks. Fifteen application tables matched across recovery. Seven HTTP readbacks and fourteen retried commands retained one task, one result, one job attempt, one invocation, one usage record and one artifact. Ten negative controls rejected missing, altered or contradictory evidence, including swapped databases, a modified archive and a nonempty WAL.

**Reproduction limits.** A concurrent Windows run exhausted host commit. A second emulator stopped before health verification. Both were excluded. Separate disks for staging, restart checks and service tests allow serial execution. The Windows run added the corrected candidate to the powered-off staging disk that already held the initial pair. Only the previous and corrected releases were selected. SSH and the network wait service were masked in this offline guest. The serial log includes SSH generator and unused device warnings. The synthetic issuer does not exercise real MFA, provider retirement, private ingress or client sign-in. Coordinated workspace, Keycloak and PostgreSQL recovery on Linux, complete host loss, and the installed Windows/iPhone scenario remain open. Local logs and images stay in `../linux-vm-1215/` and `docs/local/linux-vm-1215/`.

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
