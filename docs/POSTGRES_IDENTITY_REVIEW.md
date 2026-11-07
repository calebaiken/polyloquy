# Independent review: PostgreSQL identity component

2026-11-06 (owner local date). **PASS,9.0/10**, strictly greater than8.5, for the bounded PostgreSQL-backed identity/protocol component and owned database fixture lifecycle. **Host/public network isolation is INCONCLUSIVE. Production, full E1, native Windows/iPhone, Linux and recovery acceptance remain open.**

Reviewer: `/root/keycloak_protocol_review`, a separate context using the same model. The [method](local/postgres-independent-method.md) was saved before reading the new implementation and then amended openly when source inspection established database-wide ownership. I authored separate psql/catalog/transaction, DACL and CLI-mode probes rather than importing the builder SQL verifier. Builder and reviewer share the Windows host, PostgreSQL/libpq/psql, Keycloak/JDBC and Node; this is not a second implementation, external penetration test or physical-device review. Candidate/history became visible after method derivation.

## Exact sources and evidence

Base revision: `89ca6b42424e8e042ab884f05c19a986a7524dad`. All four candidate hashes, all six actual-run source hashes and every frozen artifact hash match current files. The documentation contains factual post-test result updates, not another execution:

| File | SHA256 |
|---|---|
| scripts/verify-keycloak.mjs | `e7dec46e35aa4e355c64e5079bfe66d23d2474fe83872750f697b603aecb585e` |
| docs/POSTGRES_IDENTITY_LAB.md | `e7d9a642bf25710a1ae516ec275ad741175827d00803e27c4f9e4da435b0dfbc` |
| scripts/start-keycloak-postgres-lab.ps1 | `bd3106ac6cff850069b9f05e1e36db2c9e752c3bfe811a60350e1f421cc49024` |
| scripts/postgres-lab.mjs | `e01a1029d0d97337c0c5b5b34b66498e968bdf67e29772e9e12eefc779526b39` |

The actual report `docs/local/keycloak-lab-2026-11-07T00-41-06-393Z/report.json`, SHA256 `60b0eb9eba353b0b02162fa12cca7c37b08a1db30a32b982060289dcfe3b429f`, passes13/13 with driverexit0 and Polyloquy runtime cleanupPASS. It runs the eleven real Keycloak/API scenarios plus PostgreSQL persistence/role/pool and refused-authority checks. Standard logout closes its stream in1041ms against5000ms. Realm deletion has HTTP404 and SQL count0 readback.

My independent SQL observations pass five before-cleanup cases and one after-cleanup case. They directly identify PostgreSQL18.6/180006, the dedicated application database/user, active server address127.0.0.1:15432, SCRAM configuration, all five cluster flags false, and no explicit or powerful inherited memberships. The application is a **database owner**, including CREATE authority inside that database; it is not confined to one schema. Independent queries find101 application-owned tables, three named loopback JDBC sessions and the exact generated realm changing from1 to0 while the master realm remains1.

Actual HBA catalog rows contain the two precise loopback SCRAM allowlists followed by rejection, with no parse errors. A Boolean-only catalog predicate confirms a SCRAM verifier without returning its value. A wrong password is specifically refused while a subsequent healthy read succeeds. CREATE ROLE fails with42501 in an explicitly read-write, rollback-protected transaction; the generated role is absent before and afterward. These checks distinguish authentication/authority refusal from connection, syntax or read-only errors. [HBA first-match behavior](https://www.postgresql.org/docs/18/auth-pg-hba-conf.html) and [SCRAM authentication](https://www.postgresql.org/docs/18/auth-password.html) are separate from TLS.

Five independently read DACLs pass: the fixture root is protected, and database/secrets inherit only current-user/SYSTEM FullControl. No credential value is printed or placed in process arguments. A mode-mismatch CLI exits1 with the exact binding error before creating another lab directory. Nine allowlisted fixture diagnostic files contain no known synthetic password value or full JWT-like string; this bounded scan does not cover database pages, unknown secrets or every machine log.

## Lifecycle, failures and inconclusive observations

The first launcher remains failed evidence: PostgreSQL started, but PowerShell's native pg_ctl handling stalled after its parent exited. The corrected helper waits on the pg_ctl handle, records a startup attempt early and checks owned PID/executable/data binding even after partial startup; failed cleanup cannot become PASS. The refused-role test was also corrected to rollback and classify42501. These source fixes and the corrected actual run resolve the identified blockers; arbitrary fault injection was not performed.

After live probes, the parent deliberately terminated the verified owned Java process. The identity exit is-1 and helper exit1; those are not a graceful Java shutdown result or a protocol-driver failure. The helper then records PostgreSQL fast-shutdownexit0, status3 and stoppedtrue. I verified the exact hashed process/control receipts; the reviewer did not terminate a process.

Native OS listener observations remain **INCONCLUSIVE**. Reviewer netstat, .NET and cmdlet probes supplied no fixture rows despite independently healthy SQL and HTTP200/master metadata. A separate parent follow-up observed the PostgreSQL loopback listener/PID6960, while its Java TCP state conflicted with healthy metadata. Parent observations are not relabeled independent reviewer proof. No cause, absent-process inference or host/public-isolation acceptance follows from these readings. Actual SQL binding/HBA and HTTP connectivity remain valid evidence at their narrower scopes.

The initial reviewer ACL reader assumed a UTF16 BOM; correcting BOM-less metadata decoding yielded the restricted ACL observations. That parser failure and the launcher failure remain documented. All57 prior server-baseline hashes still match; this is correspondence to the earlier96-test evidence, **not a full-suite rerun**. Earlier H211-case receipts remain bound to their original source5157 and are not retroactively PostgreSQL results.

## Remaining gates

Configured1/1/3 JDBC pool values plus an observed count3 are not a load-cap stress result. Observer/default fsync, synchronous-commit and full-page-write values do not prove every Keycloak write synchronous or crash-safe: [Keycloak documents asynchronous ephemeral PostgreSQL commits](https://www.keycloak.org/server/db). SCRAM is not transport encryption; TLS is deliberately off here. The helper checks pinned archive digests, but no Windows signer or independent signature acceptance is claimed.

Production TLS/host isolation, protected service deployment, owner bootstrap/recovery, automatic IdP cleanup, backup/restore/crash/load testing, native system-browser/token/cache/refresh integration, actual Windows installation, iPhone, Linux and full owner/cross-device acceptance remain NOT RUN or incomplete. Synthetic secrets and database pages remain protected local evidence; realm deletion is not forensic erasure. The alpha goal must remain active.

Machine-readable review: `docs/local/postgres-independent-review.json`. Frozen builder manifest: `docs/local/postgres-verification.json`. Independent raw records use the `docs/local/postgres-independent-` prefix and remain ignored private evidence. This verdict permits a clearly scoped private component publication, not alpha/release acceptance.
