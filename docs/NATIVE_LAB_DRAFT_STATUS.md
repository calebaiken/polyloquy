# Native interoperability work in progress

This private draft preserves the opt-in native SDK/Keycloak/PostgreSQL lab on
top of verified server commit `e1c4e34f92a9502ff8e09c3405b686a35263c874`.
It is a source review target. Native installation, authentication and complete
alpha acceptance remain open.

## November 19 Windows run

Run v6 extracted the three pinned vendor archives into a fresh directory and
reached PostgreSQL and Keycloak readiness. Before any owner sign-in or client
registration, the dedicated HTTP access log contained the harmless query
marker. The runner stopped with `ACCESS_LOG_LEAKS_QUERY`. All fourteen native
cases remained unexecuted. The final inventory found zero owned Java,
PostgreSQL and command-shell processes. The compact local receipt is
`docs/local/native-resume-v6-20261119.json`, SHA-256
`af8765c4edeea159b6892999c5534cbbe82eb203906cc7d4ca04d2cccadb2706`.

The revised fixture requests the relative path with `%R`. Before it creates an
owner fixture, the runner requires an exact method, path and status line for
the synthetic request and checks the entire dedicated log for its query key
and value. A focused JVM check matched all 26 runtime JARs to the pinned
Keycloak archive. The bundled formatter produced the expected path-only lines
for a synthetic GET/404 and POST/200. Its receipt is
`docs/local/native-access-log-probe-20261119/receipt-1.json`, SHA-256
`08ab783a85b3fbbf5060d4b05b325193ed80b19d6791de4324773341ee7c82c8`.
Full provider verification still requires a fresh live run.
[Quarkus 3.40 HTTP access log fields](https://quarkus.io/version/3.40/guides/http-reference/).

The Windows MSI and enrollment client have separate installation
and credential-store evidence in the private enrollment pull request.

Source was copied from the authoritative checkout. The only code-text tidy is
removing one trailing space from the runner's command comment. The measured
results below refer to the original checkout; this new worktree was not executed.

The authoritative development checkout passed238 backend tests, strict
TypeScript, both builds and audit0. Its enrollment component passed six separate
independent groups with bounded score9.0/10. These server results are inherited
from the parent increment; they are not executed native scenarios.

The local schema3 validator passed75 builder structural checks and42 separate
independent selections, bounded9.0/10. Exact historical schema2 replay passed
three independent controls. The real current schema3 packet then passed eight
independent admission/tampering controls. None of those checks invokes an
application, provider or OS session store.

The corrected native runner check-only invocation accepted the current
238-test backend and matched all12 client inputs plus the original compiler,
kernel, snapshot, packages and arguments. It reused the existing compiled
kernel, started no compiler/provider/client, and returned
`COMPILED_NOT_EXECUTED`/`NO_PROVIDER_SPAWNED`, with all drift/unavailable lists
empty. The first caller's malformed argument was retained as an exit9 failure.
The subsequent actual-run request started no child because1200MiB available
commit was below the unchanged1536MiB provider floor.

NK01–NK14, actual SDK login/rotation/store/SQL behavior, installed Windows and
system-browser interaction remain unaccepted. Visual Studio still reports
incomplete; no administrator-repair completion receipt was found. iPhone,
Linux, real owner recovery, HTTPS deployment, encrypted offline cache and
shared-SSO isolation require their proper evidence. The approved boundary
continues to cover isolated local synthetic testing.

The evidence-bound `.mjs`/PowerShell lab tests and historical replay require
machine-local immutable receipts, snapshots and SDK artifacts under
`docs/local`; these are intentionally omitted from Git. This branch is not a
standalone reproducible acceptance bundle. The normal backend TypeScript test
suite remains the server check. A different checkout must prepare its own
dependencies, source freezes, successful build/test/audit records and exact
independent metadata packet. Kernel reuse must pass complete client/toolchain/
argument/hash correspondence, including paths; do not treat source identity
alone as proof that an old compile applies to a new worktree.

The lab CLI is explicitly opt-in. Its provider, startup, probe, cleanup and
authentication bounds remain enforced. Actual execution and attributable
cleanup are the next functional gate when fresh resources permit.
