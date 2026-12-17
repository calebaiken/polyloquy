# Fixed-realm enrollment administration — local component

This opt-in increment implements the approved server-side registration path.
The corrected V5 application source passes35 targeted cases and the complete
238-case regression, strict TypeScript, both builds and audit0. A separate
reviewer passes six adversarial groups and scores this bounded component9.0/10.
The earlier237-pass/two-memory-failure run and subsequent resource refusals are
retained separately from the later complete successful run.
See the [component review](E1_ENROLLMENT_ADMIN_REVIEW.md) for exact scope and
retained failures. Production startup loads no enrollment administration
credentials. The complete E1 and private-cloud alpha remain open.

`KeycloakEnrollmentAdmin` supplies the existing provision and profile-reader
interfaces. It uses the pinned26.8.2 registration service with a separate
create-only service account and per-client registration access tokens (RATs).
Admin REST creation checks client-management permission; granting that broader
role is not this implementation's solution. See the
[pinned creation resource](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/resources/admin/ClientsResource.java)
and [registration authentication](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/clientregistration/ClientRegistrationAuth.java).

The adapter submits one exact installation profile, captures the returned RAT
in private durable custody, then obtains a fresh profile from the fixed realm.
The registration endpoint addresses the public client ID; the returned UUID
must match the captured resource and the local pending claim. Profile validation
retains the existing complete policy check. Only the RAT field is removed from
the profile returned to the coordinator. Provider credentials never become an
invitation, device token, ordinary Principal or application snapshot.

The default registration provider is deprecated since26.8. This draft is pinned
to26.8.2 and requires executable compatibility/permission checks before use or
upgrade. The OIDC registration replacement does not automatically establish the
same complete profile contract. [Keycloak registration guide](https://www.keycloak.org/securing-apps/client-registration).

## Credential custody and application ownership

`RegistrationCredentialVault` keeps raw provider administration credentials in
a separate SQLite file protected by OS access controls. Windows initialization
permits the current owner and SYSTEM; existing entries are checked too. POSIX
code requires owned0700/0600 paths and validates the journal. Actual Linux
acceptance remains unperformed. Deployment must select local durable storage and
protect credential backups separately.

The vault uses full synchronization and exclusive ownership, a fixed format,
an exact schema-object allowlist, four-MiB database/five-MiB journal bounds,
128 retained operations and16-KiB credential values. It retains uncertain
credentials and refuses exhaustion rather than evicting unresolved operations.
Configured capacity and retained-history maintenance remain operator concerns.
Existing files undergo readonly schema/issuer admission before writable use.
A hot journal requiring writes is preserved for explicit stopped recovery.
Automatic crash recovery and actual backup/restore acceptance remain open.

`createApp.enrollmentFactory` constructs the adapters using the actual
`AgencySecurity` and Store. Its context validates the private directory before
allocation, including canonical existing ancestors and dangling aliases.
Custody must be outside tool workspaces, static-web roots and ordinary app data;
startup checks the returned paths again. The owner closes on later startup
failure and normal shutdown. An ignored-abort operation retains a custody lease
for late credential capture. Pending shutdown is reported as uncertain; it
cannot be labelled closed merely because cancellation was requested.

Static-file delivery additionally checks each selected file against the fixed
canonical web root, rejects linked child paths and multiply linked files, and
requires an ordinary confined index. This covers an existing static-directory
junction to externally configured custody, where placement checks alone fail.
Both builder and independent execution include an unconfined-library positive
control using synthetic credentials. The independent control actually served
the synthetic RAT bytes; signed-owner candidate GET/HEAD/range and hardlinked
canary requests returned404 without those bytes, while an ordinary asset
returned200. Agency requests use Fastify injection. This is local component
evidence, not an installed application or deployed-host acceptance result.

## Uncertainty and cleanup limits

A failed or lost create response is never retried or adopted as an existing
installation. The durable intent remains uncertain. Captured credentials survive
unsafe/mismatched readback and late cancellation for operator inspection.

An explicitly enabled internal cleanup method can directly delete a known,
still-enabled, durably retired unconsumed orphan. It rechecks the full local
binding, absence of every matching device grant and fresh provider identity
before deletion. A positive DELETE response is recorded as acknowledged;
provider/session absence is not inferred and custody is retained.

RATs cannot manage a disabled client. Missing credentials, disabled resources,
and401/403 responses require retained operator recovery. This path does not
replace the existing scoped active-device retirement worker or establish its
permission provisioning. [Pinned registration authorization](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/clientregistration/ClientRegistrationAuth.java).

The reference tests use synthetic responses, actual private SQLite/Windows
access controls, signed loopback IdP HTTP, and Fastify injection. They supply no
real Keycloak, installed-client, native session-store, iPhone or Linux acceptance.
Required live tests include effective create-only role export, representative
foreign-client/user/realm/role-write denials, anonymous registration rejection,
profile round trips, lost responses, key changes and attributable cleanup.

The immutable pre-source and source-review records are under ignored
`docs/local/enrollment-permission-review-1dcdeb1c-f2bc-4092-9eda-7d8677035ec1`.
Builder evidence is separate under
`docs/local/enrollment-adapter-build-c0d5eb1b-9ba9-4d17-a0ac-1eae27c9a9f9`.

## Pinned registration round trip, 2026-12-17

The [single-use enrollment rehearsal](POSTGRES_IDENTITY_LAB.md#single-use-windows-enrollment) now covers a real Keycloak 26.8.2 registration in a disposable realm. Production startup still has no creation credentials. This test changes neither the owner grant model nor the installed client.

The test principal has only the non-composite `realm-management/create-client` role in both the effective mapping and the scope mapping. The test checks the signed token, the service subject, role and audience. It checks six administrative denials, refusal of an anonymous request and refusal of an unrelated client scope. These samples cannot prove that arbitrary registration requests are safe. The credential must remain isolated. The [service-account scope](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/managers/ClientManager.java#L176-L183) is expected on the creator. The owner scope is never added to it. In this dedicated realm the [authenticated policy](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/clientregistration/policy/impl/ClientScopesClientRegistrationPolicy.java#L109-L119) permits only `basic`, `acr` and `polyloquy:owner` for registrations. The anonymous policy must compare equal before and after.

Keycloak's [creation defaults](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/protocol/oidc/OIDCLoginProtocolFactory.java#L723-L727) set `backchannel.logout.revoke.offline.tokens` to false when the native client has no backchannel URL. Strict validation initially withheld the invitation. The isolated fixture explicitly sets `enforceNativeRevocationOnCreate`. When this is the only mismatch in the approved checks and no logout or administrative endpoint is configured, the adapter may submit the original exact profile once with the new client's own registration credential. It saves a replacement credential even after late cancellation. A new GET must pass the original validator before delivery. Claim performs a separate strict read. No correction occurs on an existing registration or as a retry after an ambiguous write.

## Lost responses and cancellation, 2026-12-17

The [isolated registration fault rehearsal](POSTGRES_IDENTITY_LAB.md#interrupted-registration-across-agency-restarts) exercised three failures against the pinned issuer. Each provisioner returned 503. Retrying with the original request key after restart returned the same uncertain registration. Ticket delivery failed with 409 in every case and retirement removed the local ticket hash. None of these paths created a device grant.

| Failure point | What survived | Recovery evidence |
| --- | --- | --- |
| Create committed, response lost | Reservation and custody intent only | The issuer retained a client with no captured registration credential. The app did not adopt it. |
| Profile update committed, response lost | Credential observed before the update | The lab retained this credential without assuming it was still usable. No update or delete was retried. |
| Update canceled while its completed response remained readable | Updated credential retained before cancellation took effect | After local retirement, a separate agency process verified the binding and used the existing internal cleanup operation. PostgreSQL independently confirmed removal of that one client. |

Two unresolved provider registrations remained until fixture disposal. Treat them as requiring trusted operator investigation. A missing or uncertain response never justifies issuing a device grant or inferring provider absence. This exercise does not enable the registration adapter in ordinary startup. Signing-key changes, disk failures during credential replacement and cleanup on a deployed issuer remain open.

## Process loss and availability

The [abrupt exit rehearsal](POSTGRES_IDENTITY_LAB.md#abrupt-agency-process-exit) demonstrated a durable admission block. When the agency exits before the adapter receives a committed response, the next process cannot tell whether the remote operation completed. The original request and a fresh invitation both return 503. Local retirement removes the invitation secret and leaves `createOutstanding` set. **All new invitations on the affected agency stay blocked**, including ones requested after retirement. A successful local retirement gives no assurance of upstream deletion.

Retain the agency and credential stores together. Use the reservation ID and client ID to investigate the issuer through a trusted operator. Avoid manual flag edits, blind retries and adoption by matching name. The disposable test removed its private realm. An operational procedure to resolve a proven orphan and resume issuance safely still needs design and verification.

## Read-only operator inspection

Stop the service cleanly and keep it stopped. Use the same account that owns the database and protected registration directory. Build the server for the exact revision first. On Windows with an explicit data directory and the separate registration credential directory already selected, run the following. On Linux see the [package instructions](../packaging/linux/README.md#inspect-interrupted-device-registrations).

```powershell
$agency = (Resolve-Path -LiteralPath (Join-Path $env:FORUM_DATA_DIR 'forum.sqlite')).Path
$vault = (Resolve-Path -LiteralPath $credentialDirectory).Path
node dist/server/inspect-enrollments.js $agency $vault
if ($LASTEXITCODE) { throw 'No usable inspection result' }
```

Use this only on an agency with an existing enrollment vault. The command reads the on-disk state without starting the server or contacting the issuer. It requires canonical, single-link files, a private credential directory, a matching issuer and matching registration targets. It will not remove a stale lock or replay a journal. If the last process crashed, complete normal database recovery and shutdown first. A busy database, missing directory, nonempty agency WAL, conflicting grant or invalid record results in a generic refusal with no report. Keep both stores and the output private.

The inventory covers every local creation blocking issuance and the retained vault entries for unconsumed, non-ready registrations. It is bounded by the 128-entry vault and a separate 128-row limit for outstanding creates. A larger outstanding set makes inspection fail rather than return a partial count. The report omits subjects, labels, request keys, tokens, invitation secrets and filesystem paths. The issuer digest helps distinguish fixtures without printing the issuer URL.

| Field | Interpretation |
| --- | --- |
| `outstandingCreates` and `blocksIssuance` | The same durable condition the live coordinator checks, including legacy provisioning and uncertain rows without an explicit marker. Zero says nothing about a running process, the availability of the issuer or whether other checks will pass. |
| `currentEpoch` and `registrationEpoch` | Compare before investigating restored agencies. A retired reservation can predate the current epoch. |
| `credential` | `not-captured` means no credential was saved. `present-unverified` means stored metadata matched, with no claim that the credential remains usable. `identity-mismatch` withholds untrusted provider identifiers. `unknown` means no matching vault entry was available. |
| `custody` and `observedProviderId` | The local operation phase and a recorded provider ID where available. Even `delete_acknowledged` does not prove provider absence. |
| `providerStatus` | Always `not-checked`. Use trusted independent issuer evidence. |

### Recovery boundary awaiting approval

The proposed stopped-operator action would apply only to a permanently retired, unconsumed invitation with no matching grant and no delivery material. Require an exact agency, current epoch, invitation, original registration epoch, client and custody match. The operator must have independently confirmed both completion of the original issuer operation and absence of its registration. An outstanding request could still commit after a single negative lookup. An incorrect confirmation could leave an orphan. Preserve the original reservation and credentials for audit. Record the decision and settle only that marker in one local transaction. Replay must return the same decision. Any stale, conflicting or ambiguous evidence must leave the block intact.

No such action is exposed by the inspector. It cannot issue an invitation, change a grant, modify a local marker or delete a provider client. The operational recovery step remains open.
