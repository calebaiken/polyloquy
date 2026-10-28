# Provider-neutral VPS setup and device pairing

Status: architecture reference, not implemented remote security. The owner has now [approved local implementation/testing](E1_APPROVAL.md) of [the more detailed E1 design](ALPHA_SECURITY_DESIGN.md), which resolves the identity component, enrollment, MFA, session and revocation decisions below. Current local Host/Origin protections and tool approvals remain intact. Public exposure, paid services and broader tool authority retain separate approval gates. No VPS, public endpoint or tunnel is provisioned here.

## Target first-time setup

1. The user obtains a VPS from any suitable provider and controls its OS, domain, billing and SSH access. Document resource requirements only after a measured Linux packaging test; do not assume a vendor plan or a minimum inferred from this Windows laptop.
2. A future versioned installer/container package runs a preflight for supported runtime/architecture, disk, permissions and local persistent storage. It creates a dedicated service account, agency ID and restore epoch, data/workspace directories and restricted server-secret storage. The installer must not overwrite an existing agency or database.
3. Over trusted SSH/local administration, the owner completes a one-time bootstrap and configures model providers, API keys, initial agent profiles, permission policy and budgets. Bootstrap authority expires or is consumed; it is never a permanent client credential. The current app still uses backend environment credentials; secret-store lifecycle is future work.
4. Before remote exposure, deploy the approved authentication gateway and HTTPS transport. Keep the runtime private behind it, with explicit trusted proxy/Host/Origin configuration. No wildcard CORS or unauthenticated debug/admin endpoint. Verify certificates normally; clients never offer a certificate-warning bypass as setup.
5. The owner installs Polyloquy on desktop or mobile, enters/verifies the HTTPS agency origin and confirms its identity against the trusted setup record. Pair through the system browser. Both clients receive the same authorized owner functionality; phone access is not restricted to notifications or approvals.
6. The app stores only its revocable device/session credentials in OS-protected storage, fetches the bound agency/account/workspace identity and initial snapshot, then subscribes/catches up. Provider API keys and VPS administrative credentials are never distributed to the apps.
7. A device-management screen lists paired devices, last activity and granted access. The owner can revoke a device, rotate server/provider secrets and inspect audit history from either client. Recovery remains available through deliberate operator/SSH procedures, not a public unauthenticated reset endpoint.

## Proposed authentication and pairing boundary

Prefer an established OAuth/OIDC implementation with native **authorization-code + PKCE in the system browser**, following [RFC8252](https://www.rfc-editor.org/info/rfc8252/). A device-code flow can be an optional constrained-device path, following [RFC8628](https://www.rfc-editor.org/info/rfc8628/); it is not a reason to replace a capable phone/desktop system browser with an embedded credential form. Select the actual library, owner login/recovery method and configuration during E1 review rather than building a bespoke protocol.

Require short-lived access credentials, rotated revocable refresh credentials bound to a device/account/agency, server-side session records and replay detection. Proposed starting lifetimes are 5 minutes for access and 30 days maximum for refresh, subject to explicit policy review. Store server-side refresh verifiers rather than plaintext reusable refresh secrets. Do not log tokens, put them in URLs, include them in notifications or store them in ordinary snapshot/draft files. Native streams need an authenticated transport that supports headers; today's browser EventSource/local API is not a remote bearer-token implementation.

The verified origin plus persistent agency ID/restore epoch defines a pairing. An ID alone is not authentication or proof of server identity. Unexpected origin, account or epoch changes stop synchronization and require revalidation; an old cursor is never reused against a newly paired agency. Sessions and streams must enforce workspace authorization on every read/write/delivery and close on revocation. Device privileges cannot exceed the human account's privileges.

Remote human authority is separate from agent tool authority. A device's ability to initiate runs/manage agents/decide approvals must be audited under that human/device principal. Generated text cannot acquire that identity. Exact-action broker digests, scoped paths, version checks, budgets and cancellation remain authoritative. Expired, resolved, changed or offline-cached approvals must not execute on replay. Full mobile capability is preserved for an authorized owner.

## Runtime packaging and operations

Start with a single supervised TypeScript service and one local-disk SQLite WAL database. Version-pin installation inputs/images, preserve data outside immutable application releases, document upgrade/migration compatibility and retain rollback artifacts. A database schema upgrade may require a verified restore instead of running an older binary against newer data. Container packaging and a systemd-style service are delivery options to test, not existing installers. A container is not proof that arbitrary agent tools are safely isolated.

The supervisor keeps the agency available after apps close. Restart behavior must preserve the foundation's interrupted/uncertain-call accounting and explicit resume rules. Future worker separation requires transactional claims/leases/fencing before a second scheduler can run. Project tooling and proactive checks stay behind explicit integration scopes, resource ceilings and approval policy.

Use consistent SQLite backup mechanisms or a quiesced backup with WAL handled correctly; never copy only a live main database file and assume it is complete. Restore tests include the agency identity/epoch, data, workspace artifacts and separately protected secrets. Logs/health checks omit credentials and private prompt content by default. Resource limits, graceful shutdown, disk-full behavior, certificate renewal, security updates and recovery need operator runbooks.

## Required threat and acceptance tests

Wrong-origin/agency pairing; bootstrap reuse/expiry; PKCE/redirect interception; stolen refresh credentials; refresh reuse; device revocation with an active stream; cross-workspace reads/events; stale/offline approval replay; logout/cache cleanup; model text attempting human origin/permission escalation; proxy-header spoofing; backup restoration/epoch change; unattended server work with all clients closed. Evaluate lost-device policy and cache-at-rest confidentiality before shipping offline reading.

Security proposal acceptance, actual native-device acceptance, Linux/container acceptance and paid-host deployment are separate gates. None is inferred from the current loopback transport proof.
