# Local owner enrollment HTTP component

Approved E1 local implementation. Current verification passes203 backend tests,
full strict TypeScript, both builds and dependency audit0. Separate review
passes14 signed-loopback HTTP groups and11 internal lifecycle cases, with a
[bounded component score9.0/10](E1_ENROLLMENT_REVIEW.md). The earlier lifecycle
source-only and predecessor173+6 evidence retain their historical scopes.
Full E1 and alpha acceptance remain open.

`createApp` accepts trusted fixed-issuer provisioning/profile adapters through
its internal `enrollment` option. Both must match configured authenticated
agency security. Ordinary startup has no adapter or credential activation;
`server/main.ts` continues its existing loopback-only binding. Actual constrained
Keycloak creation permissions, profile compatibility and uncertain-resource
cleanup must be implemented and demonstrated before operational activation.

| Method and path | Authority and result |
|---|---|
| POST `/api/enrollments` | Active enrolled owner, exact binding, recent MFA; one bounded reservation/create attempt |
| GET `/api/enrollments/:id` | Active enrolled owner with recent MFA; non-secret status |
| POST `/api/enrollments/:id/delivery` | Active owner with recent MFA, empty object; once-delivered ticket and expiry |
| POST `/api/enrollments/:id/retire` | Active owner with recent MFA, empty object; local retirement retaining immutable cleanup facts |
| POST `/api/enrollments/claim` | Exact pending new-client signed same-owner proof, live introspection and trusted profile readback; one atomic consume/grant |

Only the exact raw POST claim URL, with the exact registered literal route and
no query, receives an internal pending marker after outer guards. It receives
no ordinary Principal. Encoded aliases, other methods/paths and requests without
configured adapters follow ordinary active-grant authentication. Existing Host,
Origin, fetch-site, global32-burst/8-per-second and URL credential guards run
before this exception; ticket query fields are also rejected globally in OIDC
mode. No wildcard CORS or forwarded-header trust is introduced.

Enrollment bodies are bounded to4096 bytes and must be UTF8 JSON flat objects of
strings, or empty objects where required. A bounded grammar uses native JSON
string decoding and rejects decoded duplicate keys, overwritten nested values,
malformed encoding and non-string values. Domain schemas reject unknown fields.
Enrollment validation errors are redacted; no upstream diagnostic or submitted
ticket/token/value is logged. HTTP admission allows a burst of8 and refills one
token per second, with at most4 live HTTP requests. Existing coordinator
concurrency, three-second I/O bounds and ignored-abort ownership remain intact.
Admitted responses/aborts receive one redacted audit result; early outer-guard
rejections do not create an unbounded new audit path.

After admission, only an opaque instance-bound internal receipt can pass the
synchronous success-send check. Copied JSON cannot substitute. Current full
agency identity, active grant, expiry and live-introspection freshness are checked
again before sending. A failed response never resets a consumed invitation.
The new client reconciles an uncertain outcome through ordinary authenticated
state. The [native client enrollment path](NATIVE_AUTH.md#enroll-a-new-installation)
exports ready setup and checks the active agency session before saving credentials.

The application owns and closes its HTTP coordinators and ledger. Partial
initialization failures run the same idempotent teardown, independently attempting
each cleanup phase and preserving the primary startup failure. Complete-request
transport disconnection releases the HTTP lease; the domain still retains its
original in-flight provider operation. A transport-close audit failure makes
enrollment unavailable until restart and does not escape the Node event callback.
Source review, builder tests, independent HTTP execution, full typechecking/builds
and actual provider/native/operational acceptance are separate evidence gates.
Earlier low-memory refusals, the first full compiler's four errors and the
independent reference's two over-specified404/409 assertions remain retained.
Corrected runs met the original physical/commit floors; no floor was lowered.
Windows C++ repair, installed Windows/browser, iPhone and Linux acceptance remain
open. No credentials, broad admin roles, paid/public service or expanded agent
authority are activated by this candidate.
