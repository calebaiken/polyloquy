# Independent review: local enrollment component

Independent reviewer `/root/e1_http_verifier`, separate from builder `/root`,
assessed the uncommitted E1 enrollment/lifecycle/HTTP increment based on
`433f73344597e61635eccb40fd9763823f0cabe8` and source-freeze-v3 SHA256
`cd94def8ac4e2e0f79baf6f3812573a0ec8cae88570b9a8ec1115f02c99b6dbb`.
All82 frozen inputs and57 compiled outputs matched after execution. The
20 source/test/export files assessed at v3 match that freeze; selected privacy scanning
found only explicit synthetic credential fixtures and no concerning selected
private-key, home-path, provider-token or JWT pattern. This is a bounded pattern
review, not exhaustive privacy assurance.

The reviewer froze the method before candidate inspection and independently
authored the signed loopback JWKS/introspection reference and HTTP schedules,
using actual Fastify and isolated SQLite. No builder fixture or expected-output
imports supplied the oracle. Fourteen HTTP case groups pass, including valid
issue/delivery, pending ordinary denial, genuine single-use claim, normal access
after admission, replay refusal, aliases/outer guards, duplicate/UTF8/byte limits,
owner/MFA/binding/inactive negatives, burst/refill limits, four retained claims,
complete-request socket disconnect, presend revoke/account drift and copied
receipt denial. Selected concurrency and presend cases use labeled direct-ledger
ready fixtures; they do not prove HTTP provider provisioning.

The unchanged previously authored independent lifecycle reference also passes
11 cases covering schema6 migration/rollback, shared16-slot accounting, immutable
historical identities, inviter/epoch invalidation and rollback, delivery-secret
cache invalidation/unsubscribe, and read-only setup export. Its structural
Principal/raw-ready/consumed fixtures establish internal lifecycle behavior;
they do not establish JWT/provider admission.

Historical medium finding EH-SRC-01 concerned partial-startup resource cleanup.
The current shared teardown was independently exercised with an existing-file
workspace root: ledger close occurred exactlyonce, the exclusive database lock
was released and reopen succeeded. An injected engine-stop failure still closed
the store. All owned runtime parents exited, observed children exited, all16
HTTP scratch directories were removed and the loopback IdP closed. Every child
met physical256MiB/commit768MiB floors and used heap128MiB with finite deadlines.

The first HTTP run retained11 passing groups and2 reference assertion failures:
missing invitation404 was incorrectly asserted as409. The frozen oracle permits
the appropriate denying boundary status. That run and script remain unchanged;
the immutable corrected reference passes14 groups without candidate changes.
Earlier builder TypeScript4-error evidence is also retained. The current builder
full203 tests, full TypeScript, web/server builds and zero-vulnerability npm audit
were independently checked through raw receipts and hashes, and are identified
as builder evidence rather than independent execution.

The independent component QA score is **9.0/10 for this LOCAL_COMPONENT increment**,
which exceeds the project's strict greater-than8.5 threshold. The score is
supported by the selected independent authority, race, boundary, fault and
correspondence evidence. No unresolved source blocker was found within this
narrow constructor-injected local increment. This makes the frozen increment
eligible for bounded private component publication after exact final metadata
correspondence; the reviewer performed no publication.

Actual Keycloak constrained administration/profile compatibility/permission
limits, uncertain resource reconciliation and cleanup, bootstrap/MFA/recovery,
native system-browser PKCE/state/nonce, installed Windows/protected store,
iPhone, Linux backup/restore/TLS/operations, cache and full alpha remain OPEN.
Unselected JWT/time/race/audit-failure and exhaustive route cases remain NOT_RUN
here. Shared JOSE/Fastify/SQLite/profile assumptions and trusted bootstrap can
correlate failures. Active-plus-pending16 does not establish a total historical
storage quota. Complete E1, actual host/release and cross-device alpha acceptance
are not granted, and no full-release score is assigned.

Detailed evidence, limits and history are in the ignored local folder `docs/local/e1-http-execution-review-0fb24a94-847d-4c39-9e32-91a331f92aa4/`: `verification-report.json`,
`http-result-v2.json`, `lifecycle-result.json`, `raw-validation.json` and
`correspondence-and-staged-review.json` in this review's local evidence folder.
