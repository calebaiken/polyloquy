# Windows PostgreSQL identity component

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
