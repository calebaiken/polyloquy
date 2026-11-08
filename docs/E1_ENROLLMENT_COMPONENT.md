# E1 owner enrollment component

Status: verified local domain and opt-in HTTP component. The approved [E1 design](ALPHA_SECURITY_DESIGN.md)
and [approval](E1_APPROVAL.md) cover this work. This does not complete owner
enrollment, recovery, E1, or the cross-device alpha.

`server/enrollment.ts` reserves a never-reused installation identity and a
ten-minute invitation verifier in SQLite. The plaintext invitation remains in
memory for one owner delivery; restart or a lost delivery requires a new
invitation. The invitation alone creates no active device grant and fails ordinary
API authentication. The active-plus-pending capacity is sixteen. Retries retain
the same intent and expiry; changed request intent refuses reuse.

Provisioning intent is durable before an external create attempt. A failed or
uncertain attempt cannot be reset into another create. Readiness requires an
exact constrained client representation: public code flow, S256, required MFA,
fixed lifetimes, exact platform callback/scopes, no extra grants, client claim
mappers or authentication-flow override. Expired invitations are not advertised
as deliverable. Retired public client IDs and provider UUIDs remain reserved.
Retirement here is a local state transition, not proof of IdP resource disposal.

All ledger callers are trusted internal code. A structural `Principal` object
is not proof of a human identity. The issuance coordinator calls
production `AgencySecurity.authenticate`, validates binding and fresh MFA,
invokes one injected trusted provisioning adapter, renews live introspection,
and checks the complete current agency binding before returning readiness.
Invitation delivery also authenticates the owner; it cannot accept a ticket or
body-asserted principal as human proof. Four owner actions and one outstanding
create are the component's concurrency limits; create has a three-second bound.
Manual provider representations in the tests are not actual Keycloak readbacks.
The iOS callback policy is source only and needs real platform verification.

Timeout and close retain ownership until the original adapter call settles.
A durable outstanding marker blocks another dispatch after SQLite reopen;
settlement of an adapter promise does not prove absence or disposal of an IdP
resource. A process-local lease also prevents a second coordinator on the same
Store from bypassing an unsettled instance. Uncertain operations are never reset
or silently retried; bounded target reconciliation and cleanup remain unfinished.

Historical predecessor evidence: thirty-six enrollment component cases and a
scoped strict TypeScript check passed before the current203-case increment.
Those coordinator tests use real production JOSE and
live HTTP introspection against a signed synthetic reference identity service,
with a synthetic provisioning adapter. One case closes and reopens actual SQLite
while an adapter is unsettled and confirms that late settlement cannot clear the
new owner's durable block through the closed old Store. This is not an OS process
crash or real Keycloak test. The retained failing case exposed a post-commit
workspace mapping change that bypassed the final old-principal check; the final
path now rechecks the full current binding. Independent review then found the
same stale-principal weakness before provider dispatch, including local retirement
of the pending operation. Two executed red cases observed one unwanted synthetic
create each. A ledger guard now rechecks full current identity, invitation binding
and expiry, provisioning state, outstanding flag, secret availability and immutable
target immediately before dispatch; both counters remained zero in the corrected
predecessor. Its review was scoped to that earlier freeze; the linked current
[component review](E1_ENROLLMENT_REVIEW.md) covers the later lifecycle/HTTP
increment with its own execution and explicit limits.
Component checks are not provider/native or release acceptance.

The claim component shares the maintained production JWT
verifier. A signed access token for the exact new client, owner, audience, scope,
time and fresh MFA must pass live introspection. An opaque internal proof object
is bound to the full pending target and security instance; a JSON copy or forged
principal cannot replace it, and it confers no ordinary API authority.

Claim processing verifies identity before trusted exact-client profile readback,
then verifies it again after that I/O. One SQLite transaction rechecks current
agency/epoch/account/workspace, inviter grant, expiry, immutable profile/target,
proof freshness, historical identities and capacity, consumes the invitation and
inserts exactly one active grant. A consumed ticket never returns to ready after
response uncertainty. Ordinary active-grant authentication checks the result
again before returning an active receipt. Eight valid-ticket proof attempts and
four concurrent claim operations are bounded; timed-out reads retain their slots
until the original operation settles.

The current candidate passes203 full backend tests without failures, skips or
cancellations, the full strict TypeScript check, both builds and dependency
audit0. An earlier builder authentication/enrollment/regression run passed112
cases before the type corrections; the current full203-case run supersedes it.
These use a signed local
reference IdP and synthetic provisioning/profile adapters. Actual SQLite
rollback, concurrent claim and close/reopen controls are component evidence,
not OS crash, actual Keycloak, system-browser or installed-device acceptance.
The full compiler's192MiB heap failure remains retained;384MiB compilation
succeeded under measured resource limits. The current full compiler first found
four nullable/implicit-type errors; corrections pass the full check. The separate
[component review](E1_ENROLLMENT_REVIEW.md) scores9.0/10, with14 independently
authored HTTP groups and11 independently authored lifecycle cases passing. Its
selected cases and explicit NOT_RUN limits do not establish the full EN22,
provider, native or operational acceptance contract. Earlier36/173-case receipts
remain historical evidence for their own frozen predecessors.

The current lifecycle increment moves the enrollment table into normal Store
migration6, with unique historical device/provider indexes and state/actor
indexes. The ledger performs no DDL. Valid version5 databases upgrade without
changing existing identity, grants, audit or application rows. An unversioned
prototype table causes a failed, rolled-back migration; its contents are retained
for deliberate operator repair, rather than silently adopted. Failed Store
construction closes its database handle and releases its own lock. The read-only
native setup exporter now requires exact schema6 and still exports only an
existing active grant, never a pending invitation.

Stopped-operator enrollment now checks the shared active-plus-pending limit in
its transaction. Operator enrollment and provider binding consult all enrollment
history; only a consumed record's own exact grant can repeat its existing binding.
Inviter revocation retires that inviter's unconsumed reservations, and epoch reset
retires every unconsumed reservation, in the same transaction as grant revocation.
Retirement erases the verifier and committed audit events clear delivery caches
in live ledgers. Immutable target IDs, profile hashes and unresolved create flags
remain. A late create settlement cannot restore invitation authority. An already
consumed grant remains independent of its inviter's later revocation; epoch reset
still revokes all active grants. Reservation rechecks committed state after audit
notifications before caching a new secret. Failed invalidation/retirement
transactions retain prior usable invitations and their verifiers. Lifecycle
validation and independent review are tracked in separate frozen local receipts.

Required next work remains the actual fixed-realm narrow administration adapter,
durable uncertain-outcome reconciliation and pending cleanup, rate-limited
native wiring, and isolated same-owner operator recovery. The current
[HTTP component](E1_ENROLLMENT_HTTP.md) wires bounded issuance/status/delivery/
retirement and literal pending-claim routes only when trusted fixed-issuer
adapters are injected into `createApp`. Normal main startup has no such adapters;
actual administration and native onboarding remain unwired. Current verification
binds82 frozen inputs and57 compiled outputs, with no mismatch; final documentation
correspondence is recorded separately. The shared security/storage code has
changed, so the old
69-input/114-test compiled receipt is historical and cannot certify the current
backend. The native lab must bind fresh regression/build correspondence before
executing against this build. No production credential or endpoint is activated.

The existing [native authentication](NATIVE_AUTH.md) keeps separate evidence.
Native SDK/Keycloak lab drafts remain unpublished and unaccepted.
Windows C++ repair/build/install/system browser, iPhone, Linux operations/TLS,
shared-session isolation, encrypted persistent cache and complete alpha
acceptance remain open.
