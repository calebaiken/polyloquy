# Enrollment administration component review

Reviewed2026-11-08 by separate context `/root/enrollment_permission_critic` using
Independent Verification Bench. The reviewed V5 frame contains91 exact inputs,
SHA256 `1973c128f51a870619af13c3681c18a15847b3a0b74037dc72ed8277a6efc3b8`.
The verdict is **BOUNDED_COMPONENT_PASS,9.0/10**, strictly above8.5. This score
covers opt-in administration, private credential custody and static confinement.
It supplies no release, complete E1 or alpha acceptance.

The reviewer derived endpoint/permission expectations from pinned Keycloak26.8.2
source before implementation, then authored separate adversarial probes. The
six current groups pass with zero failures, cancellations, skips or todos;
all91 source hashes match before and after. The owned Node128 process exited0
after16.65s, and all fixture directories were removed. Windows file permissions,
SQLite, JOSE and a loopback synthetic IdP are exercised directly. Agency HTTP
uses Fastify injection; no real Keycloak or installed client is involved.

## Independently observed behavior

- Custody survives reopen, enforces exclusive ownership and retains a lease
  until release. Wrong issuer leaves bytes unchanged.
- Unexpected triggers, views and manual indexes are refused before writable
  admission; bytes are preserved and inspection handles close.
- Workspace/static/data overlap, Windows case variants, inward/outward aliases
  and dangling aliases are refused before allocation. Safe disjoint paths and
  a prefix cousin are accepted by the path guard.
- Missing agency security prevents factory invocation; a returned wrong issuer
  closes its owned resource once and releases the application Store lock.
- An unconfined static positive control returns200 and actual synthetic RAT
  bytes from private SQLite through an outward directory junction. The candidate
  returns404 for signed-owner GET/HEAD/range and a hardlinked canary, with no RAT
  bytes. An ordinary asset returns200. Candidate teardown permits vault reopen.

Five earlier source findings remain recorded: premature writable admission,
missing POSIX journal checks, private-path allocation order, unexpected schema
objects and outward static aliases. They are corrected at source scope; the
current independent probes support their bounded runtime disposition. Shared
domain/profile code, Node and OS filesystem behavior remain correlated
dependencies.

## Other checks and retained failures

The builder's corrected source passes35 targeted tests, strict TypeScript,
frontend/backend builds and a fresh npm audit with zero vulnerabilities.
Targeted cases also exercise an owned synthetic process interruption, preserved
hot journal and explicit stopped SQLite recovery. That is not OS reboot,
power-loss or Linux recovery acceptance.

The first full regression attempt is **FAIL**:237 pass/2 fail, zero cancelled,
skipped or todo,180.421s under the predeclared240s bound. Foundation and frontend
test processes reported respectively native Zone Allocation and Committing semi
space memory failures. No assertion failure was reported, but this failed run
did not establish full-regression acceptance. The first server build was refused
before launch at956MiB commit; server-v2 later passed at1640MiB. Receipts are
retained separately. A later passing subset never replaces the failed full run.

After that failure, the prospective complete-suite reserve was raised to
512MiB physical/2048MiB available commit. Node128 heap and240s bound remain;
earlier execution is unchanged. No authentication or provider limit changed.

The later full-v4 run passes238/238 with zero failures, cancellations, skips or
todos,190.616s under240s, terminal exit0 and no source drift. It used the
93-input V7 frame, whose application/test/dependency/build-configuration bytes
match the reviewed V5 application source. Fresh typecheck-v3, web-v2 and
server-v3 pass with pre-start executable hashes and explicit lifecycle fields;
audit-direct-v2 again reports zero vulnerabilities. This closes the complete
local regression gate while preserving the earlier failed and refused attempts.
Documentation-only changes after execution require exact final correspondence.

## Open gates

Exact final backend correspondence and actual provider/native checks are still required.
Independent execution does not cover the full deferred helper-close/late-create
matrix, every transport race or complete active/pending-owner protocol. These
remain builder/source subsets or NOT_RUN as applicable.

Actual create-only Keycloak permission negatives, complete profile compatibility,
RAT key changes/disabled resources, native pending enrollment and sessions,
installed Windows/iPhone, Linux, owner bootstrap/recovery, HTTPS, backup and
shared-SSO isolation remain open. The deprecated default registration provider
and operator-required recovery limits remain explicit. Main loads no new
administration credentials or routes.

Raw reviewer reports and immutable probes are local under
`docs/local/enrollment-permission-review-1dcdeb1c-f2bc-4092-9eda-7d8677035ec1`;
builder receipts are separate under
`docs/local/enrollment-adapter-build-c0d5eb1b-9ba9-4d17-a0ac-1eae27c9a9f9`.
The raw independent receipt SHA256 is
`6fd9fc2b3391a14caebf81e34a6c70e97cb9c4addef8ba7ebf3a8019ad25b6e1`.
