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
