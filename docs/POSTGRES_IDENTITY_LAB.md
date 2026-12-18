# Windows PostgreSQL identity component

See [the Windows HTTPS procedure](#native-windows-sign-in-over-loopback-https) below for the native session test. The original reference procedure uses HTTP.

## Original protocol lab

This isolated check continues the approved E1 design. It uses Keycloak26.8.2, PostgreSQL18.6 and synthetic credentials on this Windows machine. It does not establish a production installation, trusted HTTPS, owner recovery, backup/restore, native authentication, or Linux/iPhone acceptance.

`scripts/start-keycloak-postgres-lab.ps1` accepts the same pinned Java and Keycloak ZIP archives as the H2 protocol lab, plus the official EDB PostgreSQL Windows binary archive. It verifies all archive hashes before extraction or execution, creates a new UUID fixture under ignored `docs/local`, and restricts its directory and inherited files to the current Windows user and SYSTEM. It changes no installed tools, Windows services, or real owner records. The PostgreSQL package has no Authenticode signature; provenance is the official TLS download and published archive SHA256, not a verified Windows signer.

| Package | SHA256 |
|---|---|
| Temurin25.0.5+8 Windows x64 JDK | `636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42` |
| Keycloak26.8.2 | `321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3` |
| PostgreSQL18.6-5 Windows x64 binaries | `e2246ba91d22345bc3d017586c09ede52d9df180b1eeb480f050445f1cad84e2` |

From the application root in PowerShell7.2 or later:

```powershell
./scripts/start-keycloak-postgres-lab.ps1 -JavaArchive '<JDK-ZIP>' -KeycloakArchive '<Keycloak-ZIP>' -PostgresArchive '<PostgreSQL-ZIP>'
```

Wait for the protected runtime log to report listening, then use the printed bootstrap **file path** in a second terminal:

```powershell
node --max-old-space-size=128 --v8-pool-size=1 --import tsx scripts/verify-keycloak.mjs --postgres-lab '<bootstrap-JSON-path>'
```

The helper binds PostgreSQL only to127.0.0.1:15432 and Keycloak HTTP only to127.0.0.1:18181. Both ports must be free. PostgreSQL uses UTF8, SCRAM passwords, explicit loopback HBA rules followed by rejection, a12-connection cluster limit and normal fsync/synchronous-commit/full-page-write settings. The dedicated Keycloak database owner may manage its database schema but has no superuser, create-database, create-role, replication or RLS-bypass authority. The bundled JDBC driver uses a1–3 connection pool and a distinct application name. No password is supplied as a process argument. Database TLS is disabled for this explicit loopback fixture; production database transport and host isolation require separate verification.

The existing eleven real-IdP scenarios run against the same Polyloquy API. Two additional checks independently query the actual PostgreSQL database for the created realm, schema, bound address/version, role flags and live JDBC connections, and require wrong-password authentication and cluster-role creation to fail. Teardown confirms realm deletion through both HTTP404 and a zero-row SQL readback. A report label or configuration file alone is insufficient database evidence. `--loopback-lab` remains the separate H2 mode and refuses a PostgreSQL bootstrap file.

The foreground helper restores its temporary environment and stops only its owned PostgreSQL data directory when Keycloak exits. Stop the owned identity runtime after use; confirm the recorded PostgreSQL shutdown/status receipt. Files are retained as private local evidence, including synthetic secrets and database pages. Realm deletion is not forensic erasure. A stopped fixture, a schema initialized successfully, or an HTTP login is not a backup/recovery or production reliability claim. The small JVM/database limits support bounded testing on this machine and are not production sizing advice.

The corrected fresh fixture passes all13 scenarios with driver exit0 and Polyloquy runtime cleanupPASS. Direct SQL observes PostgreSQL18.6,101 application-owned tables, three named Keycloak JDBC connections, all five cluster privilege flags false, and the fixture realm present before deletion and absent afterward. Wrong-password authentication fails, and CREATE ROLE is refused with SQLSTATE42501 inside a rollback-protected transaction; the generated probe role is absent before and afterward. Standard IdP logout makes API access return401 and closes the existing stream in1041ms (maximum5000ms). Fixture deletion is confirmed by both HTTP404 and zero SQL rows. Raw redacted report SHA256: `60b0eb9eba353b0b02162fa12cca7c37b08a1db30a32b982060289dcfe3b429f`.

The first startup attempt remainsFAIL: PostgreSQL started, but the PowerShell native pg_ctl invocation did not advance after its parent exited. Stopping the verified owned fixture through a bounded process-handle wait returned0 and unblocked the launcher; its stopped state was confirmed. The corrected helper waits only on pg_ctl's process handle, checks partial-start ownership even after a failed/timed-out startup, and always records incomplete cleanup as failure. Independent source review also required transaction rollback and precise privilege-error classification, and clarified that this role owns the dedicated database, including its database-wide DDL authority. It is not limited to one schema.

PostgreSQL fsync/full-page-write/synchronous-commit values are default/observer-session readbacks. They do not prove every Keycloak transaction commits synchronously or survives a crash. No crash, restore or long-duration reliability result follows. Earlier H2 evidence remains tied to its original source revision5157ac2; the new mode does not retroactively change its database or acceptance scope. Runtime source hashes are recorded with the new13-case report; documentation result updates do not constitute another test run.

After the independent live probes, the verified owned Java process was deliberately terminated. Its recorded exit is-1 and the foreground helper returns1; this is an intentional fixture stop, not a clean Java exit or production shutdown test. The helper then completes PostgreSQL fast shutdown with exit0 and pg_ctl status3 (not running). Those receipts are distinct from the successful protocol driver and fixture-realm deletion.

Independent direct SQL, DACL, mode-binding and post-cleanup HTTP-health evidence is retained. Native Windows listener enumeration remains partly inconclusive: reviewer netstat/.NET/cmdlet probes returned no fixture rows despite live SQL and HTTP200. A parent follow-up observed the PostgreSQL loopback listener and correct PID through all three interfaces, while Java's native TCP row was CLOSED despite healthy master metadata. Keep these observations separate; neither an empty native enumeration nor an HTTP200 proves host/public network isolation. No cause is asserted and no host-network acceptance is claimed. See the [independent component review](POSTGRES_IDENTITY_REVIEW.md) for the final evidence classification and score.

Primary references: [Keycloak database support and bundled drivers](https://www.keycloak.org/server/db), [PostgreSQL initdb](https://www.postgresql.org/docs/18/app-initdb.html), [HBA first-match authentication](https://www.postgresql.org/docs/18/auth-pg-hba-conf.html), [pg_ctl lifecycle and Windows services](https://www.postgresql.org/docs/18/app-pg-ctl.html), [official Windows distribution page](https://www.postgresql.org/download/windows/), [EDB binary distribution](https://www.enterprisedb.com/download-postgresql-binaries) and [published archive checksum](https://get.enterprisedb.com/postgresql/postgresql-18.6-5-windows-x64-binaries.zip.sha256).

## Native Windows sign-in over loopback HTTPS

This opt-in test uses the shared Flutter authentication and storage code. It requires Windows, PowerShell 7.2+, Node with the project dependencies, Flutter with its packages, Git for Windows OpenSSL and a verified nginx 1.30.9 Windows executable. Build the server from this checkout first with `npm run build`. The test checks the nginx executable SHA-256 against `74889462ac1791524003f914dcc1a21c6aa257f32879417d556723a100ed0d01`. See [the proxy rehearsal](../packaging/linux/README.md#automated-windows-exercise) for its source. Use only a new disposable lab. Keep the full fixture directory private. It contains test keys, passwords, database files and logs.

Add `-Https` to the three-archive launch above, or use the smaller two-step installation below. The latter requires Python 3.11+ and Windows curl. It downloads the same three pinned vendor ZIPs one at a time to temporary files in a protected directory. It checks archive size and digest before selecting the runtime files and discards the temporary archive when its handle closes. It omits optional PostgreSQL tools and Java development resources. Record the path and digest printed by the first command separately from that directory.

```powershell
./scripts/start-keycloak-postgres-lab.ps1 -PrepareCompact
$lab = '<absolute prepared directory>'
$digest = '<printed lowercase runtime SHA-256>'
./scripts/start-keycloak-postgres-lab.ps1 -PreparedDirectory $lab -RuntimeSha256 $digest -Https
```

The second command verifies the private directory permissions and the full file inventory against the detached digest before executing anything from the runtime. A previously used directory fails this check. Launch needs at least 1,536 MiB of available commit, 1,024 MiB of physical memory and 420 MiB of disk space after staging. Keycloak uses [its TLS listener](https://www.keycloak.org/server/enabletls) with a temporary certificate, HTTP disabled, local cache and `sslRequired=all` on the generated realm. PostgreSQL uses local SCRAM over loopback TCP without TLS. Wait for `runtime.log` to show the HTTPS listener on `127.0.0.1:18181`. Confirm all owned TCP listeners are loopback and the exact callback port 18282 is free.

In a separate PowerShell at the project root, with at least 1,024 MiB of available commit for Flutter, run the tests serially. The client subprocesses trust the generated certificates only for this run. Never install the lab certificates or disable TLS verification.

```powershell
$lab = '<absolute running fixture directory>'
$env:POLYLOQUY_IDENTITY_LAB = $lab
$env:POLYLOQUY_TEST_NGINX = (Resolve-Path '<verified nginx.exe>').Path
Push-Location clients/polyloquy
try {
    flutter test --no-pub --concurrency=1 --reporter=expanded integration_lab/live_identity_test.dart
    if ($LASTEXITCODE) { throw 'Native lab failed' }
} finally { Pop-Location }
```

The second, independent protocol driver runs in a fresh realm on that same fixture. It takes several one-time code intervals. Set the additional CA only for its Node process.

```powershell
$previous = $env:NODE_EXTRA_CA_CERTS
try {
    $env:NODE_EXTRA_CA_CERTS = Join-Path $lab 'issuer.crt'
    node --max-old-space-size=128 --v8-pool-size=1 --import tsx scripts/verify-keycloak.mjs --postgres-https-retirement (Join-Path $lab 'bootstrap.json')
    if ($LASTEXITCODE) { throw 'Provider checks failed' }
} finally { $env:NODE_EXTRA_CA_CERTS = $previous }
```

Check each ignored `docs/local/keycloak-lab-*/report.json` for a passing result and confirmed realm removal. The test uses a random Credential Manager target under `Polyloquy.test.` and a private cache path. The access, refresh and authorization code values stay out of reports. The service account has the [existing lab retirement profile](DEVICE_CLEANUP.md) for the generated client alone, with client-query permission. It runs after local denial and database reopen. This grants no production credential or automatic production deletion authority.

Stop only the Java process belonging to this lab. Wait for the foreground launcher to finish, check `process.json` for a successful PostgreSQL stop and `postgres-status-after-stop.json` for exit 3. Check the listeners again. Record any forced Java stop separately. Keep test reports and private runtime data outside Git.

Offline checks after building the server run with `python -I -S -B tests/windows_identity_staging_test.py` and `node --test tests/native-identity-lab.test.mjs`. The Flutter test is deliberately outside automatic test discovery. It drives the provider forms in a test process. It cannot establish installed browser handoff, real owner MFA, deployed certificate trust, iPhone use or Linux operations.

## Coordinated PostgreSQL and agency recovery rehearsal

Use only the protected disposable Windows fixture from the preceding HTTPS procedure. Require the original lab to have finished, PostgreSQL to have stopped successfully and the pinned runtime and optimized build to be intact. Use a new lab if provenance or the private ACL is uncertain. This exercise uses the compiled agency and a new cluster. It never starts the prior cluster.

The original one-day issuer certificate may have expired. The recovery command generates a fresh certificate and key for `127.0.0.1` in its new private directory. On the project's pinned Node 24.17.0 it uses [thread-local TLS trust](https://nodejs.org/api/tls.html#tlssetdefaultcacertificatescerts) before opening any HTTPS connections. It records the SHA-256 fingerprint of the certificate in DER form. The Windows trust store and original files are unchanged. The two-installation test below also uses a fresh cluster and certificate. The original single-client and retirement tests require the original live issuer and its certificate.

The generated Quarkus files change during the first Keycloak build. Immediately after the trusted original run, measure those four generated files and keep their digest separately. All other runtime files are checked against the detached compact inventory. A local measurement alone cannot establish vendor authenticity. Use an independently retained build digest on subsequent runs.

```powershell
$lab = '<absolute stopped fixture directory>'
$env:POLYLOQUY_RUNTIME_SHA256 = '<original compact receipt digest>'
node scripts/support/identity-cluster.mjs --measure $lab
```

Confirm that the private directory still has only the original user and SYSTEM with inheritable full control. Keep both ports free, require 1,536 MiB available commit, 1,024 MiB physical headroom and 420 MiB free disk, then use a dedicated PowerShell process at the project root.

```powershell
$env:POLYLOQUY_KEYCLOAK_BUILD_SHA256 = '<separately retained generated build digest>'
if ($env:NODE_EXTRA_CA_CERTS -or $env:NODE_TLS_REJECT_UNAUTHORIZED) { throw 'Use a clean lab shell' }
$os = Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory,FreePhysicalMemory
if ($os.FreeVirtualMemory -lt 1572864 -or $os.FreePhysicalMemory -lt 1048576) { throw 'Insufficient headroom' }
node --max-old-space-size=128 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-recovery (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Review the private cluster and redacted report before retrying' }
```

The launcher uses only the fixture's synthetic credentials. It creates a separate private `dr-*` directory, a fresh cluster with two databases, a new one-day test issuer certificate, a temporary backup recipient and a paired archive. Generated test keys remain with the lab and provide no offline custody assurance. The active issuer moves from source to restored database and back for fixture cleanup. Each transition forcibly stops the owned Java child. Check the HTTP and SQL realm removal results, PostgreSQL fast stop 0 and final status 3, and confirm no remaining owned processes or listeners. The [operator procedure](ENCRYPTED_AGENCY_BACKUP.md#recover-the-agency-and-its-identity-database-together) describes required manual isolation and retirement work. No external ingress, real administrator account or production service is needed.

Run the independent Windows verifier against the original, trusted, small test fixture after shutdown. Retain the archive digest from the capture step separately. The verifier reads the CMS payload into memory, checks the PostgreSQL table inventory with the pinned `pg_restore`, and compares agency tables, device grants, epoch and approved file bytes without activating either service. It refuses larger files and is specific to this synthetic test.

```powershell
python -I -S -B scripts/inspect-identity-recovery.py $lab '<absolute path to this rehearsal report.json>' $env:POLYLOQUY_RUNTIME_SHA256 '<retained CMS SHA-256>'
```

### Interrupted inbox and two original installations

For a separate combined recovery run, use the same protected lab, pinned inputs, compiled release and checks above. Require 1,628 MiB of available commit, 1,048 MiB of available physical memory and 420 MiB free disk. Use the following command instead of the single-device invocation.

```powershell
node --max-old-space-size=128 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-recovery-work (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check cleanup and the private report before retrying' }
```

Check the new report for nine passes, HTTP and SQL cleanup on both databases, and the same stopped-process conditions. Retain the paired archive digest separately. Use the disconnected readback only on this test fixture.

```powershell
python -I -S -B scripts/inspect-identity-recovery.py $lab $reportPath $env:POLYLOQUY_RUNTIME_SHA256 $archiveSha256 --recovery-work
if ($LASTEXITCODE) { throw 'Preserve the fixture and investigate the failed readback' }
```

The second owner installation sends a passive request. The first revokes that peer, then activates the delivery. A disposable agency child exits during the first nonempty committed output update. The capture must include the still-running task, partial text, outstanding reservation and both original provider sessions. The restored agency must reject both installations even when the restored issuer signs new access tokens for them. Logout and registration retirement precede replacement enrollment. The replacement must use the existing TOTP factor, see the preserved work and be unable to repeat the approved write.

The inspector independently decrypts the test archive, matches the original SQLite rows and events, and associates each archived PostgreSQL session with its exact client and device. It compares the restored history and rejects eight single-field changes in memory. The expected accounting change is a single estimated charge for the interrupted invocation. The new estimate does not represent another provider call. The [Debian procedure](../scripts/linux-rehearsal/KEYCLOAK.md#restore-an-interrupted-inbox-task) uses the same driver and a separate stopped volume.

The optional [Debian service exercise](../scripts/linux-rehearsal/KEYCLOAK.md#recover-through-the-supervised-https-service) checks the restored package over HTTPS. It drains two queued device retirements with the agency stopped and uses the packaged operator command for replacement enrollment. The ordinary Windows procedure above disables the previous provider clients through the lab administrator. Only the Debian service exercise checks completed jobs after provider retirement and restart.

## Two Windows installations with Keycloak

This check uses two independent device registrations for one synthetic owner. Each phase launches a fresh Windows Flutter tester process. They use the same exact loopback callback **in sequence**. Automated forms supply the owner's password and one-time codes. Flutter performs PKCE, the callback, token exchange, protected storage, session checks and renewal. Operator registration bypasses ticket entry in this check. No system browser, installed UI, second host or physical phone is exercised.

### Run from the repository root

1. Use the stopped, private fixture and separately retained inventory and build digests described in [recovery](#coordinated-postgresql-and-agency-recovery-rehearsal). Apply the same directory ownership, resource and trust checks. Leave 15432, 18181 and 18282 free. Keep the test user's temporary path short enough for Win32 cache files. No administrator or real owner account is needed.
2. Build the committed server with the locked Node packages and TypeScript configuration. Use the project Flutter SDK with its Windows desktop engine artifacts and prepare the locked client packages. Set `FLUTTER_ROOT` to the absolute SDK directory. Use the same pinned Windows nginx binary as in the single-client check. Keep `POLYLOQUY_RUNTIME_SHA256`, `POLYLOQUY_KEYCLOAK_BUILD_SHA256` and `$lab` from the stopped fixture procedure. Use a dedicated shell with no Node options, extra CAs or TLS overrides.
3. Run the following commands. The command prints the exact receipt path at shutdown. Use that path for the separate readback. Preserve a failed receipt and confirm shutdown before a retry.

```powershell
$env:POLYLOQUY_TEST_NGINX = (Resolve-Path '<verified nginx.exe>').Path
node node_modules/typescript/bin/tsc -p tsconfig.server.json
if ($LASTEXITCODE) { throw 'Server build failed' }
Push-Location clients/polyloquy
try {
    & "$env:FLUTTER_ROOT/bin/cache/dart-sdk/bin/dart.exe" pub get --offline --enforce-lockfile
    if ($LASTEXITCODE) { throw 'Client setup failed' }
} finally { Pop-Location }
node --test tests/native-identity-lab.test.mjs
if ($LASTEXITCODE) { throw 'Protocol guard tests failed' }
node --max-old-space-size=136 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-native-pair (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Review the redacted report and verify shutdown' }
python -I -S -B scripts/verify-native-pair.py $lab '<absolute path to this rehearsal report.json>'
if ($LASTEXITCODE) { throw 'Independent readback failed' }
```

### What the evidence establishes

The first registration creates a room, discussion and saved mock agent, then saves a private Inbox draft. The second sends a passive work request and separately submits a bounded mock run. The harness converts each first committed receipt to HTTP 503. Both clients exit. The scheduler finishes the run before the next process starts. The sender restores its encrypted state, rotates its refresh token and explicitly retries the run and the delivery. Each retry returns 201 for the original record. Both clients compare the transcript and Outbox with the committed history. The first registration also checks its private draft.

The first registration revokes the sender. On reconnect the sender gets 401 and clears the saved cache and key. PostgreSQL still has both provider sessions at this point. The surviving installation can reopen the same history and sign out. Both local retirement jobs are pending when the test agency stops. The harness removes the disposable realm and checks its absence over HTTP and SQL. Separate provider retirement coverage remains in the single-client procedure.

The Python verifier opens the stopped SQLite file read-only and checks integrity, identities, audit order, statuses, request and usage accounting, transcript and delivery digests, timing and retirement bindings. For the extended case it requires nine ordered commands, two request records, one delivery and no activated agent task. It relies on launch timestamps and cleanup evidence in the local report. Retain its receipt hash separately. Confirm PostgreSQL stop 0 and status 3, and check that no owned processes or listeners remain. Private fixtures, databases, generated keys and detailed receipts stay outside Git.

### Single-use Windows enrollment

Use the prerequisites and build commands in [Two Windows installations with Keycloak](#two-windows-installations-with-keycloak). Use these commands in place of the final guard, rehearsal and readback steps. Keep the private fixture outside the repository's tracked files. On this Windows host the rehearsal required at least 1,536 MiB of commit headroom, 1,024 MiB of available RAM and 420 MiB of free disk at launch.

```powershell
node --test --test-concurrency=1 tests/native-identity-lab.test.mjs tests/native-enrollment-lab.test.mjs
if ($LASTEXITCODE) { throw 'Protocol guard tests failed' }
node --max-old-space-size=136 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-native-enrollment (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check the redacted report and confirm shutdown' }
python -I -S -B scripts/verify-native-pair.py $lab '<absolute path to this rehearsal report.json>'
if ($LASTEXITCODE) { throw 'Independent readback failed' }
```

Only the first installation receives an operator grant. The first Flutter profile calls the same owner enrollment service as **Invite installation**, using recent MFA to request and deliver a ten-minute Windows invitation. The parent compares the complete public setup against a separate host export before allowing the peer to continue. A mismatch fails the rehearsal. The second registration is created by the [restricted adapter](E1_ENROLLMENT_ADMINISTRATION.md#pinned-registration-round-trip-2026-12-17). The harness verifies that only the first grant exists before claim and passes the invitation through a private pipe. The peer uses the native enrollment path with its own PKCE and MFA login. The two duplicate requests, delivery and claim, must both return 409. Replayed delivery, a late claim, or an extra registration cannot count as success.

This exercises the issuing service. Flutter widget tests cover confirmation, focus loss, resume and the visual timer. The lab automates the login forms and transfers the ticket through a pipe. Manual entry between two installed clients and real browser transitions remain separate checks.

The independent verifier expects 12 audited owner commands, five enrollment HTTP outcomes in order (200, 200, 409, 200, 409), one consumed record without a ticket hash, the correct registration bindings, two local revocations, one mock invocation and one passive delivery. It compares command attempts with results and requires the client observations including cleanup and the peer's 401. Timestamps, provider responses and vault observations come from the test report. They cannot be reconstructed from agency SQLite alone. Verify shutdown as above. The invitation transfer and authentication forms are automated. Physical transfer, human browser use and separate machines remain unverified.

### Retrying after replacing the agency process

Use the same prerequisites, build and disposable fixture as the single-use enrollment rehearsal above. Budget another 65 MiB for the Flutter kernel before the server's disk check. Run from the repository root.

```powershell
node --test --test-concurrency=1 tests/native-identity-lab.test.mjs tests/native-enrollment-lab.test.mjs tests/native-agency-restart.test.mjs
if ($LASTEXITCODE) { throw 'Protocol guard tests failed' }
python -I -S -B tests/native_restart_test.py
if ($LASTEXITCODE) { throw 'Chronology controls failed' }
node --max-old-space-size=136 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-native-restart (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check the redacted report and confirm shutdown' }
python -I -S -B scripts/verify-native-pair.py --require-restart $lab '<absolute path to this rehearsal report.json>'
if ($LASTEXITCODE) { throw 'Independent restart readback failed' }
```

The original service enrolls the second installation. It commits an Inbox delivery and a mock run, but the test substitutes HTTP 503 for both responses. After both client processes exit and the mock finishes, the coordinator closes the agency listener, scheduler and database. The loopback proxy must return 502. A separate Node process reopens the same database and listens on the same port. An unauthenticated probe must receive 401 before a client can resume. The new process has no enrollment adapter or response fault injection.

Both explicit retries must return 201 with the original IDs and identical request fingerprints. The auditor opens SQLite read-only and checks the command timeline against the six client process lifetimes, single invocation, passive delivery, matching history and both revocations. The strict option rejects older receipts without a restart. The coordinator, proxy and identity service remain up through the handoff. This exercises a controlled agency replacement after completion. Abrupt mid-inference failure, a machine reboot, physical devices and a live provider need separate evidence.

If the final owner sign-out throws or the local emptiness check fails, the lab checks for a leftover session entry, offline key and files while it still holds the lease. Each observation is present, absent or unknown. A session entry may be a signed-out marker, and a key may be a replacement. Presence alone cannot establish that a credential is usable. An empty result after an error still fails the rehearsal. The separate cleanup launch and disposable realm teardown cannot turn that failure into a pass.

The diagnostic stage reflects the session entry only. `idle` precedes removal, `remove` indicates that removal threw, `readback` indicates that the next read did not finish successfully, `residual` indicates a nonempty read after removal, and `cleared` indicates an empty read. Only these fixed labels and presence states are allowed in the report.

### Revoking a peer with unresolved requests

Run the same build, preflight and protocol tests as [the retry scenario](#retrying-after-replacing-the-agency-process). Use a fresh test realm on the stopped Windows fixture. Never run both profiles concurrently. The client uses the cached Dart SDK inside Flutter to resolve the lockfile offline. This avoids generating desktop plugin links for a headless test.

```powershell
node --max-old-space-size=136 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-native-revoke-pending (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check the redacted report and confirm shutdown' }
python -I -S -B scripts/verify-native-pair.py --require-revoke-pending $lab '<absolute path to this rehearsal report.json>'
if ($LASTEXITCODE) { throw 'Independent pending revocation readback failed' }
```

1. The second installation loses both confirmations. After the agency restarts, a new Flutter process verifies that the inbox and discussion both offer retry. It reads the encrypted cache and reports only a digest of the two request keys. It exits without retrying.
2. The owner revokes the closed peer. Before contacting the service, the offline reader can still show the saved transcript and draft. It must hide the pending commands and mailbox. Revocation cannot erase a disconnected device remotely.
3. The peer renews its provider session, but the agency refuses it with HTTP 401. Before any sign-out, the test checks for a missing refresh credential, cache key and files. It checks that authorization and offline reads are blocked. A separate Flutter process then verifies an empty offline view and refused restoration before removing the remaining renewal marker.
4. The owner creates a second discussion and signs out. Require 11 audited commands, no replays, one completed mock invocation, one passive delivery, no activation and both local revocations. The independent reader compares the digest to persisted admissions and checks denials and writes against the seven client lifetimes. The two strict verification options reject each other's reports.

Keep the client and database evidence distinct. The report records local vault observations. SQLite supplies the command, timing and accounting checks. The two registrations share a Windows host. Form automation, process-local trust and disposable realm removal leave installed browser use, normal provider retirement and physical-device testing open.

### Retire two connected Windows registrations

Use the [same stopped fixture, locked packages and private runtime pins](#run-from-the-repository-root). Check that ports 18181, 15432 and 18282 are available, with at least 1,536 MiB of free commit, 1,024 MiB of physical headroom and 420 MiB free disk before **each** run. Keep the installed application and its credentials outside the lab. Run one profile at a time. Review the first report and verify shutdown before starting the second.

```powershell
node --test --test-concurrency=1 tests/connected-retirement.test.mjs tests/native-identity-lab.test.mjs
if ($LASTEXITCODE) { throw 'Connected client safeguards failed' }
node --max-old-space-size=136 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-native-live (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Inspect the foreground report and check shutdown' }
```

Repeat with `--postgres-https-native-live-timer` for automatic reconnect. Each invocation compiles the native test client before starting the services. The operator registers two clients in the generated loopback realm. Each Flutter engine creates its own S256 challenge and exchanges its own callback code. The form driver supplies the synthetic owner's password and single-use OTP in sequence. The relay correlates requests using a digest of the authorization header. No native bearer or refresh token is sent through the controller's acknowledgement channel.

Review the redacted report at the path printed on exit. Require all of the following.

1. The requested `connectedReconnect` matches the observed `reconnect`. Require two successful OTP callbacks, two concurrent engines, the expected nginx and kernel digests, unexpired grants and a real 401. Verify the [stream, pending request and cold vault checks](../scripts/linux-rehearsal/STACK.md#revoke-a-connected-windows-client).
2. In `issuerChecks`, both `beforeRevocation` and `beforeRetirement` must show two enabled registrations, one persisted session for each, and one realm. This separates immediate local refusal from subsequent provider cleanup.
3. With the agency stopped, the Python reader validates both queued records. A temporary service principal is restricted to the two exact installation IDs. The worker verifies the bindings, disables and retires each client, then checks absence. A second read-only audit requires four attempts per installation, matching event history, two completed retirements and unchanged application accounting. Require `afterRetirement` to show zero registrations and zero sessions through the admin and PostgreSQL checks **while the realm still exists**.
4. Only then count the separate realm teardown. Require a passing result, zero `postgresCleanup.realmRows`, passing cluster cleanup, `recoveryCluster.fastStop` equal to 0 and `recoveryCluster.finalStatus` equal to 3. A missing observation or a failed cleanup leaves the rehearsal open.

These checks use operator enrollment, automated browser forms, temporary TLS trust, a mock model and two local Windows engines. They do not test ticket entry, installed UI, trusted network access or two physical devices.

### Interrupted registration across agency restarts

Use a clean build of this revision with the stopped disposable Windows fixture and the two independently retained runtime digests described above. This mode starts its own PostgreSQL cluster and Keycloak realm. Keep the original private ACL and clean process environment. Keep both loopback ports free. The driver supplies new temporary test trust to each process. Never substitute a shared realm or a live agency.

```powershell
node --max-old-space-size=520 --v8-pool-size=1 node_modules/typescript/bin/tsc -p tsconfig.server.json
if ($LASTEXITCODE) { throw 'Build failed' }
node --test --test-concurrency=1 tests/native-enrollment-lab.test.mjs tests/native-identity-lab.test.mjs tests/registration-faults.test.mjs
if ($LASTEXITCODE) { throw 'Registration checks failed' }
if ($env:NODE_EXTRA_CA_CERTS -or $env:NODE_TLS_REJECT_UNAUTHORIZED -or $env:NODE_OPTIONS) { throw 'Use a clean lab shell' }
$os = Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory,FreePhysicalMemory
if ($os.FreeVirtualMemory -lt 1572864 -or $os.FreePhysicalMemory -lt 1048576) { throw 'Insufficient headroom' }
if ((Get-Item -LiteralPath $lab).PSDrive.Free -lt 420MB) { throw 'Insufficient space' }
node --max-old-space-size=128 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-registration-faults (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Check the redacted report and service shutdown' }
python -I -S -B scripts/verify-registration-faults.py $lab '<absolute path to this rehearsal report.json>'
if ($LASTEXITCODE) { throw 'Registration recovery readback failed' }
```

Use the same build for readback. The independent checker requires all 22 recorded file hashes, the original fixture directory, stopped services and an unmodified trusted report. It opens both the agency and credential databases read-only. It never prints registration tokens. Keep the detailed report and its digest private.

The first agency process drops successful responses after the issuer commits a create and a profile update. A third request cancels after buffering the update, so the adapter sees a late response. All three requests must return 503. Independent SQL checks confirm which provider clients exist. A separate administrative read checks the profile flags. The second agency process repeats the same requests, confirms uncertainty without new creates, refuses delivery, and retires all three reservations. Only the canceled update has a confirmed recovery credential. The test explicitly enables the existing internal orphan cleanup for that process and permits deletion only of that one unclaimed fixture registration. A separate SQL read must confirm absence. The final process creates a fresh invitation, receives its ticket once, rejects repeat delivery and retires it without enrolling a device.

Compare the 16 command attempts, results and HTTP enrollment outcomes by request ID. The readback must reject a reused ID even if every response code matches. Provider observations and process IDs come from the driver. The independent checker cross-checks the local state and cannot independently reconstruct the network exchanges from SQLite. Review shutdown and confirm the two listeners are gone as above. The disposable realm is removed with any remaining fixture registrations. Do not interpret realm cleanup as recovery of a missing credential on a deployed service. These are controlled interruptions with ordinary process exits, using Fastify injection, real HTTPS provider calls and a synthetic owner. The next mode exercises abrupt exits.

### Abrupt agency process exit

Use the same build, test prerequisites, resource checks and stopped Windows fixture as above. Start a **new** cluster through the following mode. It writes a separate local report. The worker exits only inside this disposable test path.

```powershell
node --max-old-space-size=128 --v8-pool-size=1 scripts/verify-keycloak.mjs --postgres-https-registration-crash (Join-Path $lab 'bootstrap.json')
if ($LASTEXITCODE) { throw 'Inspect the local test report and service shutdown' }
python -I -S -B scripts/verify-registration-faults.py $lab '<absolute path to the crash report.json>' --crash
if ($LASTEXITCODE) { throw 'Crash evidence rejected' }
```

The driver uses two independent agency databases in the same synthetic realm. In one worker, the issuer returns 201 for a new installation. In the other, it returns 200 for a profile update. Each worker exits with code 86 after reading the successful HTTP response and before returning it to the adapter. This skips normal completion, request cleanup and database close. The original PostgreSQL client IDs and the profile flags must match the expected writes.

A fresh process per store retries the original key, attempts delivery, retires the local invitation and tries a new key. Expect HTTP 503, 409, 200 and 503 in that order and zero further registration calls. The checker requires five command attempts and four matched responses per store, the outstanding flag on each retired record, no new grant and separate credential custody for each failure point. Confirm cluster shutdown and listener closure after each run.

This demonstrates application process loss between a successful provider write and local capture. Power loss, interrupted disk writes and operator recovery remain open. The test never clears an outstanding marker, reuses an unconfirmed credential or grants broader rights.
