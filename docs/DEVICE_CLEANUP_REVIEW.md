# Independent durable-cleanup component review

Reviewed 2026-11-07 UTC in a separate reviewer context from the builder. Base revision: `daa7f774f0db82904dd2dbb354914f1ac3a0442d` plus the frozen candidate. **PASS for the local E1 cleanup component, 9.0/10; no open blocking findings within this component.** The required threshold is strictly greater than 8.5. This verdict accepts the bounded implementation/source-publication claim, not complete E1, native, shared-session, operational or production acceptance.

## Method and correspondence

Before viewing the candidate implementation/tests, the reviewer saved an authority invariant and crash-cut transition table derived from the approved design and implementation plan. Source review then found three blockers: losing ownership of an abort-ignoring operation, treating malformed falsy responses as absence, and completing without durable retirement intent. The frozen candidate addresses all three. Later independent execution checked their adversarial boundaries.

Final correspondence matched **67 source/config/test/script files, four portable documents and 20 request-listed artifacts** before and after the local probes. The 20 artifacts include the verification manifest itself and its 19 underlying evidence references. The review request SHA256 is `d230ab2d1f023140dae5b67d916fa9e79c2daf771c8fff729fa9db7ae2d1741a`; verification manifest SHA256 is `3b3ba6a975646f24ed36cb7e9994d8b09ca8bf2aa9a43cb4fe4f65cfe653aec4`. Raw working-file hashes remain authoritative; publication must separately verify text equivalence for any Git newline normalization of `docs/IMPLEMENTATION_LOG.md`.

The independently authored local probe imported the frozen candidate as the system under test, with its own remote ledger and assertions. It did not import candidate tests. It shares Node, SQLite, installed dependencies and the approved contract, so it cannot independently validate those dependencies. The separate live reference used raw HTTP and Node crypto, importing neither candidate implementation nor fixture builders; it still shares the pinned identity/database runtime and host.

## Executed and retained evidence

| Evidence | Result and scope |
| --- | --- |
| Independent local adversarial probe | **15/15 PASS**, exit 0, no failed/skipped cases; one serial Node process with a 96 MB old-heap cap, no services |
| Independent fresh-realm live reference | **4/4 PASS**, exit 0; own realm deleted and independently confirmed absent by 404 |
| Builder final retained suite | **111/111 PASS**, no failures, cancellations, skips or todos; verified saved log and exact-source receipt, not rerun by the reviewer |
| Builder final checks | Strict typecheck, frontend/backend builds and audit exit 0; audit reports zero vulnerabilities |
| Actual pinned Keycloak/PostgreSQL driver | **16/16 PASS**; exact saved report/hash reviewed; not independently repeated in full |
| Focused Dart API interoperability | **8/8 PASS** against the newly compiled backend; unchanged client source, no installed/authenticated native acceptance |

The 15 independent local cases cover transactional rollback; six stale authority variants; binding change during an awaited read; separately injected local checkpoint failures after successful disable and retirement with actual SQLite reopen; permission denial at all four unfinished phases; eight malformed late-read values; changed upstream UUID/public ID; durable retirement intent after verified disappearance; stop during a held mutation and late settlement after store close; the real three-second deadline while a mutation ignores abort; eligible-job progress around another job's backoff; 16-record legacy backfill and continuation; permanent historical nonreuse across epoch reset; and default retirement refusal. The measured deadline was **3,004 ms**, within the declared 2,900–4,500 ms allowance. Tested uncertain outcomes reconciled without repeating a successful mutation.

Independent local report SHA256: `2cc1a709bc9a720c5a29f5979c2219b23d8dabbe77d2e17b43291053d834b34e`. Independent live report SHA256: `c2d16ad0e5fd574d52914fcc12bbcb4ad58092c1ac357ba0f195a37731e4b6ef`. Actual driver report SHA256: `c64490e353ff30ec4ee0a54f0d4d64369bb376659e1ed5c76fde8f4003cbfd94`. Exact paths, hashes, case details and terminal outcomes are retained in the ignored local review manifest.

## Authority and observed provider behavior

The approved E1 boundary supports this local implementation and isolated testing. Real credential activation and real-client deletion remain separate operational decisions. `server/main.ts` does not activate management credentials; permanent retirement defaults off. A verified revoked installation is the only worker target. Cleanup does not restore local authority; management failures retain the tombstone and pending/blocked diagnosis.

The pinned management fixture has zero effective realm roles, only the realm-management `query-clients` role, required Admin API audience/scope and UUID-specific FGAP `view/manage`. `manage` permits more target configuration than disable/delete; local revoked-only guards remain trusted code. The query role is an additional administrative capability, required here for absent-target 404. An authorization 403 remains a failure, never absence.

The independent collection read returned **200 and exactly one row: the allowed target**. Foreign peer and confidential-management entries were filtered out. The target had no credential fields, the known management-secret canary was absent, and foreign exact-read/secret endpoints returned 403. Missing foreign entries establish filtering in this fixture; their absent fields were not inspected. The earlier unconditional inference of broader foreign collection visibility is retracted. Do not infer universal metadata privacy across other configurations.

Independent target disable/delete/absence succeeded; foreign client PUT/DELETE, synthetic owner-user PUT, realm PUT and self-role escalation returned 403, with operator readback confirming unchanged peer/user/realm. The builder's actual run separately measured local stream closure in **41 ms/2,000 ms**, real management 401 retained pending, three app/SQLite reopens and controlled lost DELETE acknowledgment. Aggregate provider-table target rows changed **1→0**, peer rows **2→2**, with peer refresh/API 200. Separate fresh form sessions were used; a shared SSO root was not tested.

## Preserved failures and remaining gates

The first actual run retained 12 passes followed by FGAP failure. Focused diagnostics identified required Admin API scope/audience and missing-target 403 semantics. A too-late supplemental readback remains INCONCLUSIVE. The first independent live attempt failed because the reviewer incorrectly required foreign collection entries and asserted before recording visibility details. That was a method/expectation failure, not a candidate credential leak; its script/report are preserved beside the corrected four-case result. The final local probe had no failed attempt.

The actual identity run reused a warm private fixture and did not replay fresh archive/startup acquisition. Owned Java was deliberately stopped, identity exit -1; wrapper exit 0 does not establish graceful identity shutdown. PostgreSQL fast stop 0/status 3 and the retained process inventory show no remaining owned identity/database runtime. Earlier host-listener contradictions remain unresolved. No services were started for the final local probes.

No distributed exactly-once or cancellation-of-accepted-remote-effects guarantee is made. Delayed remote commits, shared-SSO-root/provider variants, exhaustive administrative endpoints, operational credential custody/activation, one-use owner setup/recovery, trusted HTTPS/host isolation, backup/restore, installed Windows/iPhone behavior and isolated Linux operation remain open. The component's strong source, adversarial and actual-provider evidence supports 9.0; those explicit limits prevent a broader release verdict.
