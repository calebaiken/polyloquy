# E1 authenticated server boundary: local implementation

2026-11-06. Implemented under [the approved E1 design](E1_APPROVAL.md). This is the first security implementation increment, not completion of E1 or the private-cloud alpha. Windows administrator consent, real Keycloak/PostgreSQL integration, native login/storage, iPhone and isolated Linux acceptance remain separate gates. Runtime binding remains loopback-only; no public listener, tunnel or CORS expansion is introduced.

## Implemented

- Migration4 preserves existing data and adds unique per-installation device grants. Persistent agency/account/workspace IDs and restore epoch live in the authoritative database. This initial single-owner scope contains all existing room discussions; it does not implement multiple human accounts/workspaces.
- Trusted stopped-server operator commands bind an existing IdP owner, enroll a separately configured per-installation Keycloak public client, or deliberately invalidate every grant through an epoch reset. No anonymous HTTP bootstrap, signup, enrollment or recovery endpoint exists. A bound agency refuses startup without OIDC configuration, preventing a development-mode downgrade in this server version.
- JOSE6.2.13 verifies RS256 signatures from the fixed configured realm, owner subject, API audience, per-installation authorized-party claim, access-token type, session ID, scope, expiry/lifetime and MFA assurance. ID tokens, generic/shared/unregistered installation clients, lower-assurance tokens and token-exchange actor claims are rejected. Keycloak must emit the configured MFA ACR and auth_time claims; mapping and real mandatory-login behavior remain an IdP verification gate.
- Every authenticated request also performs confidential token introspection with no positive-result cache. Redirects are rejected; timeout is three seconds; response size is bounded. Live device/epoch state is rechecked after asynchronous validation and synchronously at handler admission. No bearer token or caller device label can select another account/workspace grant.
- Header bindings identify agency, epoch and workspace. The session metadata endpoint permits initial identity readback after authentication; other requests require matching bindings. Tokens in URL parameters are rejected. All routes, including health, replay, settings and static resources, pass authentication in OIDC mode. The current React development client lacks native/BFF login and cannot silently bypass this boundary.
- Local logout and recent-MFA device revocation commit tombstones before aborting associated streams. Old client IDs cannot be revived. IdP client disable/session cleanup remains explicitly pending in the grant record; a cleanup worker and actual IdP admin integration are not implemented here.
- Header-authenticated SSE checks active grants/expiry/freshness before each event and revalidates every second with a five-second maximum positive-result freshness window including network delay. Revocation, failed/expired validation and output overflow destroy the stream rather than flushing queued Node bytes. Already transmitted OS/network bytes cannot be recalled. Secure frames plus queued output are bounded to1MiB, with four streams per installation/32 per runtime.
- Owner device management keeps active devices visible before the bounded100-record tombstone history and declares truncation. Enrollment is capped at16 active devices. Authentication admission is bounded to32 burst/eight requests per second per runtime; denial/throttle/command attempt/result/revocation events omit tokens, secrets and prompt bodies. Exact-action approvals, task limits, provider-key custody and interrupted-run accounting remain on the existing engine/broker.

### Reviewed tool decisions

In OIDC mode, `POST /api/approvals/:id` accepts a decision of `approve` or `deny` and the lowercase, 64-character SHA-256 `digest` from the live approval the owner reviewed. The broker compares the digest and confirms that the approval is pending before accepting either decision. A stale digest or already decided action returns HTTP 409. Existing loopback development callers can omit the digest.

An accepted secure decision writes the agency, workspace, account, authenticated subject and installation identifiers to a local `security.approval_decided` event. The event and the accepted state are stored together before tool execution. The local audit excludes tool arguments and credentials. Room replay carries the resulting approval and artifacts through the existing projections.

## Operator and runtime contract

Build the existing server first. Run operator commands only through trusted local/SSH administration while the service is stopped (the SQLite owner lock enforces this):

```text
node dist/server/operator.js bootstrap-owner owner.json
node dist/server/operator.js enroll-device installation.json
node dist/server/operator.js reset-epoch --confirm-revoke-all
```

Owner JSON is exactly `{ "issuer": "https://identity.example/realms/polyloquy", "subject": "the-existing-owner-subject" }`. Installation JSON is exactly `{ "clientId": "polyloquy-device-UNIQUE_RANDOM_INSTALLATION_ID", "label": "Owner Windows" }`. These are examples, not actual credentials. The client must already be constrained in the IdP as specified by the approved design. Operator enrollment is trusted bootstrap/recovery administration; future remote enrollment requires the approved recent-MFA flow. Epoch reset is destructive to sessions and must be a deliberate operator action, never an automatic reconnect action.

Set server-only environment values `FORUM_AUTH_MODE=oidc`, `FORUM_OIDC_ISSUER`, `FORUM_OIDC_AUDIENCE`, `FORUM_OIDC_CLIENT_ID` and `FORUM_OIDC_CLIENT_SECRET`. The confidential client is for introspection, not a native-app secret. Production runtime configuration requires HTTPS and does not read the isolated test suite's HTTP-loopback option from the environment. Keep provider credentials separately on the server. Never roll a security-bound database back to an older unauthenticated binary; packaging/backup/rollback acceptance remains open.

| Endpoint | Authenticated behavior |
|---|---|
| `GET /api/session` | Agency/account/workspace/epoch/device binding metadata; no provider credentials or owner subject |
| `GET /api/devices` | Active devices first, bounded history with explicit truncation |
| `POST /api/session/logout` | Empty strict body; revoke current installation locally |
| `POST /api/devices/:id/revoke` | Empty strict body; require MFA assurance and auth_time within five minutes |
| Existing API/event routes | Bearer header plus `X-Polyloquy-Agency`, `X-Polyloquy-Epoch`, `X-Polyloquy-Workspace`; existing domain scopes and approvals continue to apply |

Revocation/expiry means subsequent commands and stream delivery are denied. Previously admitted server work may finish; cancellation is an explicit owner command. Read-only metadata and errors must not be treated as authority to retry paid inference or replay an offline approval.

## Rotate the epoch on a restored agency copy

The [encrypted agency backup command](ENCRYPTED_AGENCY_BACKUP.md) captures a consistent SQLite snapshot and rotates its epoch as part of a restore. To use the guarded operator directly with a separately prepared snapshot, keep the source agency and original backup intact. Stage the consistent snapshot as `forum.sqlite` in a fresh, private directory. Set `FORUM_DATA_DIR` explicitly to that directory and leave its service stopped. A copy of the main file alone can omit committed transactions still in the write-ahead log. Key custody and recovery of the identity provider require separate operator procedures.

Use the public agency ID and epoch recorded for the snapshot in a local JSON file. For example, `restore-check.json` can contain

```json
{
  "expectedAgencyId": "11111111-1111-4111-8111-111111111111",
  "expectedEpoch": "22222222-2222-4222-8222-222222222222",
  "confirmRevokeAll": true
}
```

With the restored directory selected, run

```text
node dist/server/operator.js reset-epoch restore-check.json
```

The guarded form requires the current agency schema and a regular, singly linked database file at its canonical staging path. An older snapshot needs a separately verified migration on a staging copy. The command checks the stored binding before rotating the epoch and revoking that copy's existing device grants. Repeating the same input refuses once the epoch has changed. The source and the staged copy initially share both identifiers, so verify the destination directory independently.

Register a fresh installation client in the trusted identity provider, enroll it using the stopped-server operator, and export its new setup. After starting the restored agency in OIDC mode, confirm the new epoch through `GET /api/session` and check a known conversation from the snapshot. Provider session retirement, external workspace files and registration credentials each require their own recovery checks.

Guarded restore also interrupts active, queued, paused and approval-waiting runs before the epoch change commits. [Review unfinished work](ENCRYPTED_AGENCY_BACKUP.md#review-unfinished-work-after-restore) before deliberately resuming any run. The unguarded `--confirm-revoke-all` command rotates grants on the current agency and does not perform this restore step.

The Windows recovery test took an online backup while committed discussion data was still in SQLite's write-ahead log. The restored API returned the original human message, recipient, delivery and event history to the newly enrolled installation. It refused both prior device grants. The source still served a later change, and the backup's hash stayed unchanged. The identity service in this test used synthetic signed tokens. [Executable recovery test](../tests/agency-recovery.test.ts).

An independent run of the compiled operator passed 27 checks, including live-store ownership, missing and unrelated targets, the legacy reset command, a successful guarded reset and refusal of the repeated request. The local receipt is `docs/local/guarded-restore-review/compiled-operator-1.json`, SHA-256 `ecdf1e0f3ba2a9dff97b1507b20cd9650eac452b53be4dc183b2ea0bcd69ac6a`.

The full backend regression subsequently passed 241/241 tests across all 29 registered files on Windows at `b8319f6bd348ba6ba98adc5d8588877e453ee2f5`. One serial command completed in 197.2 seconds with zero failed, skipped or cancelled tests. The post-run audit matched all 253 tracked file hashes and found zero remaining processes in the test job. The receipt SHA-256 is `abc78624080ca56c386d111729c3fcd4276085ea68035dfec3fc681a07dad530`, and the TAP log SHA-256 is `3f8bd51c38b395b1f7e6f9f47ad63af05f7fc04e788cc8866558148fe4cf95b0`.

## Verification scope and remaining work

The executable authentication tests use real RSA signing/JOSE verification and real HTTP JWKS/introspection/SSE fixtures. They test the API implementation, not a running Keycloak realm. They cover signed-claim failures, wrong scope/binding, password-only assurance, live introspection mismatch/redirect/malformed/oversized/outage responses, revocation races, restart/downgrade refusal, MFA age, logout/restore, stream revocation/expiry/freshness and simulated slow-consumer aborts. The original85 tests remain in the full suite. Saved reports must identify their exact source manifest and final results.

Required follow-ups before accepting E1: actual Keycloak/PostgreSQL owner creation/recovery and hardened realm/client configuration; real system-browser PKCE and redirect/state/nonce tests; refresh rotation/reuse/concurrency/lost-response handling; IdP session/client cleanup and backchannel logout; protected native credential/cache storage; native human/device audit links and exact stale-approval scenarios; HTTPS proxy deployment/load/backup/restore validation. Linux and iPhone evidence remain open by the user's instruction. This boundary is not authorization to expose the runtime publicly.

## Local agency step for lost MFA

Stop the agency service and set `FORUM_DATA_DIR` explicitly to the existing agency directory. Run `node --import tsx server/operator.ts recover-owner-mfa INPUT.json` from the project. Supply the existing `expectedAgencyId`, `expectedAccountId`, `expectedEpoch` UUIDs and the boolean `confirmRevokeAll` set to `true`. The command refuses an unbound, missing, already-owned or mismatched database.

The transaction advances the agency epoch, revokes all active installation grants, retires all unconsumed invitations, and queues the existing per-installation provider cleanup. It preserves the bound owner, agency, workspace and conversation history. The JSON receipt reports the counts and the ID of an append-only `security.owner_mfa_recovery` event. Its `bindingSha256` is the lowercase SHA-256 digest of the compact UTF-8 JSON array `[issuer, subject]` using the existing owner binding. A retry of the same intent returns the original receipt while the resulting epoch still has zero active grants and zero pending invitations.

Use this local receipt to verify the agency step. Provider session eviction, factor replacement, temporary administrator retirement, and fresh owner MFA each require separate confirmation. The database guards reject record changes through ordinary SQL. Protect the database file and its backups with operating-system access controls.

## Windows toolchain repair evidence

The 2026-11-06 repair attempt against the existing Visual Studio Community2026 installation returned installer5007 because passive repair was not elevated. A normal RunAs launch then returned “The operation was canceled by the user.” Repair did not execute; no success or native-build acceptance is inferred. Raw operation/log receipts remain local. The prepared administrator repair helper preserves installer receipts, repairs the selected installation, ensures the Desktop C++ workload, and disables automatic restart. An administrator must approve/run it before Flutter doctor and a real Windows build can validate the repair.

The helper is [scripts/repair-windows-toolchain.ps1](../scripts/repair-windows-toolchain.ps1). Run it from an administrator PowerShell session; it requires elevation, never enables a privilege workaround, and writes receipts under ignored docs/local. Its PowerShell syntax is checked, not its unexecuted installer outcome.
