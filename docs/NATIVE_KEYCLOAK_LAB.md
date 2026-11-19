# Native SDK and Keycloak lab draft

## Windows run v10 on November 19, 2026

All 12 component checks in run v10 passed against Keycloak 26.8.2 and PostgreSQL 18.6. The outer controller exited 0. The native verifier recorded `PARTIAL_COMPONENT_CHECKS_COMPLETE` and `OWNED_FIXTURE_CLOSED`. Independent readback matched all 224 inputs in the v6 source manifest. [Private E1 result](https://github.com/calebaiken/polyloquy/issues/6#issuecomment-7002602988).

The new check exercised a failure between the OIDC SDK and the application session. Keycloak returned HTTP 200 for one refresh. The SDK validated the rotated result, including owner, issuer, installation and MFA. The test driver then withheld that result from the session. Windows Credential Manager retained the installation-bound `rotating` record without a refresh token. A new process refused to restore it before constructing a driver or contacting the token endpoint. A third process completed an explicit fresh login and read agency state. The earlier interruption before the refresh request also passed. Wire-level loss of a provider response remains untested.

| Evidence | V10 observation |
| --- | --- |
| Server work and retry | The authorized mock run completed while both clients were closed. Reconnecting returned the same run with one invocation, one request and one usage record. |
| Cleanup | Fresh readbacks found all six test credential entries absent. The final process inventory found zero owned Java, PostgreSQL or command-shell processes. |
| Windows listeners | A separate observer sampled the IPv4 and IPv6 listener tables for ports 15432 and 18181 every two seconds. Across 255 samples, every observed target listener used `127.0.0.1` and a run-specific executable. The baseline and three post-exit samples were empty. The observation covers those two ports at the sampled times. |
| Session storage | The fixture counted nine persisted user sessions and nine client sessions before deletion, and zero afterward. SQL authentication-session roots and children were zero before and after deletion. Their cleanup proof remains inconclusive. |
| Acceptance | NK02–NK13 retain partial observations. NK01 and NK14 remain unrun. Installed Windows system-browser login over trusted private HTTPS, physical iPhone, isolated Linux, and provider retirement and shared-SSO isolation remain open. |

Inspection of the pinned v9 distribution and fixture configuration identified the embedded Infinispan `authenticationSessions` cache as the configured store for in-progress browser authentication. The live test still needs to observe a fixture-owned root and child in that cache and verify their disappearance after realm deletion. Neither run sampled live cache entries.

| Retained evidence | SHA-256 |
| --- | --- |
| V10 terminal report | `0239d1f3295843790289a3d9c0b807834125c9556474d9aeb048af6e88217ee7` |
| V10 outer execution receipt | `2e19e3b813422e06d5c181568a8f6aec26e0152c0ddddf038640841dbf6332fc` |
| V6 source manifest | `c86bf18d817aef100c1288a0eed4d2724156ebb3648d8e50c4545897f2d6ef84` |
| Independent Windows listener result | `7341c9c091a823e29efeea410e7d878c2b9cc4f619ea686fa88629477fd94107` |
| Authentication-session provider inspection | `db298f11b668df2ae66a7f7fa623bb8ad61f4cf7552acf8ca0f3bd835a4d567f` |

## Windows run v9 on November 19, 2026

Run v9 exited successfully with 11 passing component observations against fresh Keycloak 26.8.2 and PostgreSQL 18.6. Two isolated native client processes authenticated with the pinned OIDC library and used separate Windows Credential Manager entries. Cold refresh rotated once, concurrent restorers produced one successful provider request, and logging out the first installation closed its stream while the second retained access. After both clients closed, one authorized mock job completed. Reconnecting and retrying returned the same run with one invocation.

The v5 source manifest covered 211 inputs. It retained full vendor extraction and added the OTP form correction after v8 stopped during the second login. The separately implemented compact PostgreSQL extraction has archive and structural test coverage. It still needs a live startup check on its own source revision.

| Evidence | Result |
| --- | --- |
| Native observation ledger | NK02–NK13 each have partial observations. NK01 and NK14 were unrun. |
| Cleanup | Six run-specific protected credentials absent. Zero remaining owned Java, PostgreSQL or command-shell processes. An independent post-run Windows check found no listener on 18181 or 15432. |
| SQL control | The authentication-session positive control observed zero rows before cleanup. Its deletion proof remains inconclusive. |
| Remaining scope | Installed system-browser sign-in over trusted private HTTPS, physical iPhone, isolated Linux, same-SSO provider retirement and live lost-refresh-response handling require separate tests. |

Terminal report SHA-256 `56ddc3f43f79d33ecc80245c039c1622a7783eab76907265e56e28eae165a144`. Source manifest SHA-256 `1dab0401a522c388458738c63c8892176de80a5093298410d1dfe5a5bea9b409`. [Private E1 evidence](https://github.com/calebaiken/polyloquy/issues/6#issuecomment-7002052398).

## Earlier lab development

Status: **unverified implementation draft**, 2026-11-07. The reviewed native
authentication component remains at `433f73344597e61635eccb40fd9763823f0cabe8`.
The published backend has since advanced to `37c3023`; its203-test build is a
separate frozen input. The current bridge/control changes remain unverified
until their own checks and actual opt-in run complete.
One fresh run initialized PostgreSQL, then the vendor batch launcher failed
before provider readiness. No native credential target or authentication case
started in that run. Its full Dart entry point compiles and refuses missing fixture input
before constructing storage or an authentication driver. No interoperability score
or installed-device acceptance is claimed.

The opt-in runner joins the unchanged production NativeSession,
NativeOidcDriver and AgencyApi with actual isolated Windows Credential Manager
targets and pinned Keycloak/PostgreSQL. A separate capability-protected HTTP
form bridge supplies synthetic password/TOTP interactions. It is not an OS
browser, a native installation, or a real owner credential flow.

The draft covers provider-issued signed tokens, whole-record size, cold refresh
in new engine processes, exclusive leases and competing processes, callback
state and signed nonce/owner negatives with corrected controls, interrupted
pending-marker recovery, local-grant logout/stream closure with a separate peer,
and admitted mock work completing after clients close with an exact retry.
Each observation remains NOT_RUN until actually executed. The runner preserves
partial and missing cases rather than promoting them to complete NK01–NK14
acceptance. Session-root SQL absence and OS listener readbacks still need work.

The SQL observer now has an independently derived twelve-case pre-source oracle
and an implementation draft based on the pinned packaged migration schema.
It checks the six live relations/keys, captures bounded client/root ID sets in
private memory, and counts children directly after deletion. Queries use fresh
read-only repeatable-read transactions with statement/lock/response bounds.
An incomplete real authorization control is planned in cleanup to establish
nonzero auth-root/child rows. Capture errors retain their outcome while owned
realm deletion and later cleanup continue. Twelve reference-input contract tests
pass; they run no SQL engine and establish no actual row-selection, persistence
or deletion result. The new observer/integration still needs frozen review and
actual Keycloak/PostgreSQL execution. OS listener observations also remain open.
Strong SQL coverage additionally requires confirmed native-client process exit;
failure to establish it keeps coverage inconclusive while deletion and resource
cleanup continue. Positive row counts require consistent complete captured sets.

The new launcher has explicit run-bound cancellation checks before startup
phases and an ownership receipt written before archive extraction. Parent
cleanup first requests cancellation, then stops only bound synthetic processes
and reads PostgreSQL status. Intentional Windows Java termination remains
labelled as forced termination. The previously accepted launcher is preserved.
These new shutdown paths still require execution and independent verification.

Child artifacts accept exact event schemas and fixed/bounded values. Engine
stdout/stderr are suppressed; only validated events enter saved artifacts. The
fixture applies an additional in-memory known-secret guard without exporting
secret values. Five focused adversarial guard tests pass; they do not exercise
the provider, browser, OS credential store or installed application.

Compilation is serial and precedes provider startup. A 512 MiB frontend heap
exhausted its limit. A 768 MiB compile of the earlier capability-only program
succeeded, and a fresh Flutter engine loaded the real session/driver types.
That capability program ran no authentication or storage. The engine rejects
the proposed custom VM heap flag; 128 MiB is a target, not an enforced cap.
Full-probe preflights first refused compilation at insufficient available commit
memory, then one succeeded with 1,601 MiB physical and 2,155 MiB commit available.
Its unconfigured runtime guard exits1 with zero driver/store creation. A later
execution preflight refused another compile. The compile policy requires 1,024 MiB physical and 2,048 MiB
commit headroom; provider floors and production authentication predicates are
unchanged. Failures and refused starts remain under ignored `docs/local`.

The compile-only entry point is:

```powershell
node --max-old-space-size=192 scripts/verify-native-keycloak.mjs --flutter-root <absolute Flutter root> --identity-archives <absolute pinned archive folder>
```

The explicit `--execute` option starts only disposable loopback fixtures. Live
interoperability is not yet verified. A source-only correction review found no
remaining P1 in the reviewed shutdown/artifact paths; it supplies no runtime
score. Each invocation creates new UUID-scoped evidence/runtime paths;
never substitute a previous fixture or replay uncertain refresh credentials.
The failed startup exposed a missing Windows `OS` variable in the sanitized
child environment. A bounded credential-free batch `--version` comparison
reproduced the class-loading failure without it and exited successfully with
`OS=Windows_NT`. The correction fixes that variable while retaining the secret
and execution-override filters. This diagnostic proves no provider login or
native interoperability; the failed run and an earlier malformed diagnostic
exit command remain retained. Early process-only shutdown is reported separately
from complete native-fixture cleanup.
A later corrected attempt lost its controller/tool handle during archive
preparation. Its unfinished report is retained; an interruption sidecar records
fresh absence of its wrapper/controller and exact runtime executables, with a
run-bound cancellation file. No authentication or credential case completed.
Separate source review then identified that a closed wrapper alone did not prove
Java absence. The new cleanup draft cancels/reaps its exact batch shell before
reconciling Java even after wrapper exit, checks fresh Java/PostgreSQL/shell
absence, and gates process-closure labels on those observations. That correction
still requires actual lifecycle execution and independent delta review.
That review also found an enumeration-to-process-handle exit race. A shared
bounded Windows helper now records already-exited processes, preserves identity
or access failures, and lets later cleanup phases and inventories continue.
Five actual Windows checks against a fresh private copy of Node pass: wrong
executable and creation-time refusals preserve the child, exact owned termination
is observed, prior exit is tolerated, and invalid binding refuses selection.
The final inventory finds zero test children. These are process-helper component
checks, not Java/provider/SQL/native-fixture lifecycle evidence. The next full
attempt refused its unchanged provider floor at1,245MiB commit, with zero spawns.
The guard tests run separately with
`node --max-old-space-size=64 --test tests/native-keycloak-frames.test.mjs`.

`--compiled-run <absolute prior run folder> --compiled-report-sha256 <exact hash>`
can reuse a completed compile-only receipt. It checks the receipt and kernel,
the complete current client path set and hashes, compiler executable/snapshot/
arguments and package configuration. A backend-only Git revision change may pass
only those exact client checks, with a separately verified current backend;
the old compile is never re-labelled as a whole-current-revision verification.
Runner/fixture source is frozen separately.
Reuse starts no compiler and preserves provider resource floors. It also checks
the kernel hash at finalization; it cannot manufacture a successful compile.

Every mode requires explicit `--backend-receipt <absolute reviewed receipt>`
and `--backend-receipt-sha256 <trusted exact SHA256>`. The bridge checks raw test,
compiler/build/audit receipts and hashes, nonzero complete passing metrics with
zero skips/cancellations/todos and a unique summary matching individual passing
case rows, the complete selected `.test.ts` argument set, full
current source and compiled file sets, and the separately reviewed metadata
update. It retains all source/output/evidence hashes through finalization.
An old114-test receipt or a changed count alone cannot authorize execution.
The historical schema2 input is `backend-correspondence-v2.json` under the ignored
`e1-http-build-7bd8118e-973e-4b7a-8547-4fb3bbfbe230` evidence directory, SHA256
`69741b390c80bdc2e2e5a31f2abaf5c2a41b794c910bf79ecc48e5199c3cbd44`.
It describes the earlier203-test/85-input/57-output backend. The enrollment
administration changes have a different runtime frame; that old receipt cannot
authorize the current lab. Generate and independently review a current schema3
manifest from the complete successful current execution before invoking the lab.

The new schema3 draft uses inner schema7 and explicit semantic families
`tests/typecheck/web/server`, whose raw phases must be
`full/typecheck/web/server`. Original attempt filenames are explicit descriptors;
failed or refused attempts are never renamed into successes. Each descriptor
binds raw logs, its entire historical input freeze and exact archived controller.
Pre-start Node executable hashes and explicit terminal/no-timeout fields are
mandatory. Earlier receipts missing those fields need fresh attempts; they are
not amended retrospectively.

The complete-suite family requires Node128, at least512MiB physical/2048MiB
available commit and the exact240s bound declared for the new suite. Current
test selection is recursive. Final documentation changes need a separate exact
metadata review binding the full evidence payload and every historical mapping.
Original receipt spelling reaches the validator from the CLI; linked paths and
dot-segment spellings are refused before normalization can conceal them.
Schema2 keeps its existing strict180s test role. Application authentication,
provider and startup limits are unchanged.

Schema3 fixture checks use invented compiler/process/output records solely to
test the validator. They execute none of those invented tools and establish no
successful real backend or native authentication result. The original backend
full-v1 allocation failures and full-v2/v3 resource refusals remain retained.
The later complete backend run passes238/238; its exact current evidence still
needs final metadata correspondence and admission. Source reviews and structural
passes remain distinct from the actual
old/current backend positives, a full lab invocation and NK01–NK14 acceptance.
The corrected V5 builder run passes75 structural cases; the independent run
passes42 selections and scores this structural component9.0/10. Source/fixture
findings and both failing builder regressions remain retained, together with the
first independent701MiB-commit refusal and its superseded outer-callsite source
conclusion. A separate byte-exact historical85-input/57-output frame passes
genuine schema2 admission and three independent controls, including refusal after
replacing only App with current source. This replays saved evidence; it does not
rerun203 old tests or establish current application behavior. Current schema3
admission and actual main/native execution remain separate gates. Raw evidence
is local under
`docs/local/backend-v3-build-54b5eb46-5178-4f3c-a85f-f72866167c3a` and
`docs/local/native-bridge-review-a4ad1cd2-0a51-4067-8d60-145d1fcf6dec`.

Startup policy3 prospectively separates archive preparation300s, PostgreSQL120s
and identity readiness240s, within a660s total startup bound. It does not extend
any historical run. An immutable-prefix monotonic phase journal binds the run
and wrapper PID. PostgreSQL and identity each wait for a matching file permit
written only after the parent rechecks the existing provider memory/disk floors.
Each version2 permit binds the exact journal SHA256 and phase start, expires
ten seconds after that phase request on the wrapper's monotonic clock, and is
atomically renamed to a non-overwriting consumed marker before proceeding.
Even an already-present permit must pass expiry and cancellation checks.
Missing/replayed/foreign permits, rewritten progress, cancellation and expired
phase/total windows fail closed. Authentication15s/introspection3s/browser180s
and storage limits are unchanged. These new controls have component tests but
no passing execution is claimed before fresh recorded results.

Provider wire counts use a dedicated method/path/status access-log pattern,
checked with a query canary before any credential-bearing request. The design
follows [Keycloak's access-log configuration](https://www.keycloak.org/server/logging)
and [Quarkus's path-format reference](https://quarkus.io/guides/http-reference/).
Actual format support remains a runtime precondition, not an assumed result.

The first alpha and E1 stay incomplete. Visual Studio still reports incomplete,
and the promised administrator repair has no completion receipt. Installed
Windows/system-browser, iPhone, Linux, TLS/host policy, real owner enrollment and
recovery, encrypted persistent cache, shared-SSO/client-retirement isolation,
and live lost-refresh-response behavior remain open.
