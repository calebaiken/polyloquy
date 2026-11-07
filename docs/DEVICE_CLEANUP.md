# Durable installation cleanup — local E1 component

Recorded 2026-11-06 America/New_York (2026-11-07 UTC), based on `daa7f774f0db82904dd2dbb354914f1ac3a0442d` plus this increment. The [approved E1 design](ALPHA_SECURITY_DESIGN.md) and its [approval record](E1_APPROVAL.md) remain unchanged. This component implements durable local cleanup and an injectable Keycloak adapter. It does not complete E1 or activate administration of a real realm.

## Durable behavior

Migration5 adds one cleanup record per historical installation and a unique internal IdP-client UUID binding. Revocation writes the local grant tombstone, cleanup intent and audit event in one SQLite transaction before notifying streams. API rejection and stream closure do not wait for IdP availability. Completed grants remain revoked across duplicate requests, restart and epoch reset; their public client IDs cannot be reused locally.

The durable phases are `verify_binding`, `disable`, `retire`, `verify_absence`, `complete`. The worker verifies the exact issuer, agency, owner subject, device epoch, public client ID and internal UUID before and after asynchronous work. A missing UUID or an initially unknown/mismatched remote client is blocked without mutation. Only a previously verified, durably retiring target can complete on a fresh absent readback. A403 is a permission failure, never absence. Malformed false/null responses are rejected.

One worker owns one in-flight phase, with a three-second request deadline, bounded legacy backfill and capped retry delays from five seconds to one hour. Pending work survives process reopen. Lost disable/delete acknowledgments are reconciled through readback rather than interpreted as success. A late response after stop cannot commit into the closed local store. If an injected adapter ignores abort, its operation retains ownership until settlement; shutdown records uncertainty. A remotely accepted request cannot be retracted by local abort. This is not distributed exactly-once execution or proof against every delayed remote commit.

Trusted, stopped-server operator commands can supply a missing immutable binding or retry a blocked job:

```text
node --import tsx server/operator.ts bind-device-client INPUT.json
node --import tsx server/operator.ts retry-device-cleanup INPUT.json
```

Binding input contains `deviceId` and `idpClientId`; retry input contains only `deviceId`. Use the intended existing `FORUM_DATA_DIR`. Commands retain the exclusive database-owner lock and refuse changed/duplicate bindings. They neither create IdP clients nor acquire credentials. `/api/devices` exposes bounded cleanup progress/reason codes and omits the provider UUID. Tokens, secrets and raw upstream diagnostics are excluded from cleanup records and API projections.

## Adapter and authority boundary

`KeycloakDeviceAdmin` uses a separate confidential client-credentials identity, fresh short-lived management tokens and fixed exact-client endpoints. It refuses redirects, bounds request/body handling, checks the admin scope and verifies UUID/public-ID readbacks. Its disable payload is only `enabled:false`. HTTPS and a canonical dedicated realm are required except explicitly injected loopback fixtures.

Permanent retirement defaults to **disabled**. `allowPermanentRetirement:true` is used only in disposable tests here. `server/main.ts` has no management-credential environment wiring and does not activate this adapter. Real credentials, real-client retirement, effective-role export/custody and operational rollout require explicit review/authorization. No real owner binding, public endpoint, purchase or broader agent tool authority was introduced.

The pinned26.8.2 fixture uses fine-grained `view/manage` permission on one native-client UUID, with zero realm roles and exactly `realm-management.query-clients` plus its explicit role scope. `manage` permits broader configuration of that target than disable/delete; local revoked-only guards are part of the trusted boundary. `query-clients` is an additional realm-management query capability, needed here for an absent UUID to produce404. Independent actual collection readback returned only the permitted target; foreign peer and management-client entries were filtered out. Their absent fields were not inspected. Do not infer universal metadata privacy from this one configuration or reduce the effective grant to the adapter's method surface.

The initial basic-only service token returned401 because Admin API audience/`kc-admin-api` scope were missing. After that correction, deletion succeeded but scoped absent reads returned403 without query permission. The implementation kept the tombstone and pending job, preserving the permission failure. It did not disable Keycloak's audience check, interpret403 as404 or grant `realm-admin`.

## Verification and exact limits

Final retained source verification passes **111/111** tests, zero failures/skips/cancellations, strict typecheck, both builds and dependency audit0. The manifest binds67 source/config/test/script files, including the15 new cleanup/HTTP cases. The prior57-file source set changed intentionally; its old96-test receipt is historical. All70 unfinished Flutter source hashes remain unchanged. A fresh focused Dart API run passes8/8 against the newly compiled migration5 backend, including actual two-client convergence/retry with one mock invocation. Model/widget analysis results remain historical; no new installed/authenticated native acceptance is inferred. See [the independent component review](DEVICE_CLEANUP_REVIEW.md) for its separate verdict and method.

Actual Keycloak26.8.2/PostgreSQL18.6 reference-driver evidence passes **16/16** scenarios, including the13 retained cases. Redacted report SHA256: `c64490e353ff30ec4ee0a54f0d4d64369bb376659e1ed5c76fde8f4003cbfd94`. Three new cases verify effective authority/representative denials, immediate local revocation during management outage, and durable disable/retirement/reopen reconciliation. The revoked client's live stream closes in41ms against2000ms. With management credentials disabled, local API access is already401 while remote cleanup remains pending. Three real Fastify/SQLite reopens preserve agency/epoch and reconcile a deliberately discarded successful DELETE acknowledgment. This is controlled acknowledgment loss after a known provider commit, not packet loss or an OS crash.

Direct PostgreSQL aggregate `offline_client_session` rows for that exact client change1→0; peer rows remain2→2. Revoked refresh returns401 while peer refresh/API return200 at the measured point. Separate fresh form sessions with `prompt=login` were used. Shared-SSO-root session isolation, all session-provider variants and every administrative endpoint remain untested. A later, separate retained scenario intentionally disables the peer before deleting the whole fixture. Successful cleanup is confirmed by realm DELETE/HTTP404 and SQL realm rows0.

A separate reviewer independently verifies four fresh-realm raw-HTTP cases: management JWT signature/effective roles, filtered collection/secret endpoint, allowed target disable plus foreign/user/realm/role write denials, and delete/absent/retry readback. Report SHA256: `c2d16ad0e5fd574d52914fcc12bbcb4ad58092c1ac357ba0f195a37731e4b6ef`. Reviewer realm teardown is204/404. These checks do not use the candidate worker/adapter as their oracle, but share the host, pinned server/database and protocol configuration. They do not independently repeat every builder scenario.

This run reused the previously verified disposable Windows PostgreSQL/Keycloak directory and a private warm-restart helper. It did not replay fresh archive acquisition or the committed startup helper. The report's startup-helper hash is a reproduction reference. The owned Java runtime was deliberately terminated, with identity exit-1; warm wrapper exit0 is not graceful Java shutdown evidence. PostgreSQL fast stop returns0/status3, followed by a process inventory with no remaining owned Java/PostgreSQL runtime. Earlier host-listener contradictions remain unresolved; no host/public isolation acceptance follows.

Retained negative evidence includes the initial12-pass/FGAP-fail run, staged audience/permission diagnostics, a too-late supplemental readback classifiedINCONCLUSIVE, and the reviewer's initial overstrong collection-visibility assertion. The latter was a reviewer-method failure, corrected openly before the four-case pass; it was not a candidate credential leak. Earlier resource/toolchain failures remain intact.

## Reproduction and remaining work

Use the [PostgreSQL lab](POSTGRES_IDENTITY_LAB.md) setup and its restricted disposable bootstrap file, enabling pinned FGAPv2 for retirement tests. The explicit driver mode is:

```text
node --max-old-space-size=192 --v8-pool-size=1 --import tsx scripts/verify-keycloak.mjs --postgres-retirement-lab BOOTSTRAP_FILE
```

The mode refuses nonfixture realms/hosts and requires PostgreSQL. It creates synthetic clients/users/permissions only inside its new realm, and removes that realm afterward. The archive/startup instructions remain separate from this warm-run observation. Never substitute a real realm or commit its bootstrap file. Run expensive checks sequentially on constrained hosts; retain failed receipts and verify owned fixture shutdown.

Remaining gates include one-use owner setup/recovery, reviewed operational activation, native system-browser PKCE and protected token/cache storage, serialized refresh/recovery, fresh approval handling, shared-session isolation, production HTTPS/host isolation, backup/restore, actual installed Windows/iPhone parity and isolated Linux operation. Windows Visual Studio remains incomplete pending the owner-run administrator repair. The private-cloud alpha remains open.
