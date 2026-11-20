# Independent native authentication review

2026-11-07. Reviewer: `/root/native_security_review`, separate from the builder.

**PASS_LOCAL_COMPONENT — 9.0/10**, strictly above the required8.5. No blocking findings remain within the reviewed local component. This accepts the bounded source/component claim below; installed Windows/iPhone, actual native browser/Keycloak, full E1, the alpha and production remain unaccepted.

## Reviewed source and method

Base revision: `cb15f9ec81d59a3865117309ac79169d9af67ff4`. Final v6 request SHA256: `d52e4afce0a1da8854596adf8d83e6483c6f306e51ed5c5b5a19bf3162f3ab6a`. All157 candidate hashes and15 referenced evidence hashes matched before and after independent execution. The independent probe itself also matched its captured-before hash. Publication staging, normalization, secret/path scanning and remote readback are separate checks.

The reviewer adopted the saved pre-source authority/storage/crash/lifecycle oracle derived from the approved E1 design before opening implementation. Independently authored vault, driver and HTTP ledgers then faulted storage observations and paused asynchronous transitions; they imported no builder test helpers. Shared dependencies remain Dart/Flutter, the candidate runtime, maintained pinned OIDC validation and OS APIs. Builder cryptographic/provider and UI fixtures are attributed separately. No custom cryptography or real owner credentials were introduced by this review.

The claim covers trusted initial operator setup, maintained code/S256 OIDC with strict signed identity checks, application-owned refresh, protected refresh-only storage, exact agency/session binding, captured HTTP/event authorization, explicit UI login/restore/logout and late-result suppression. It does not claim later invitation/recovery enrollment or wired IdP retirement.

## Executed and checked evidence

| Evidence | Result and boundary |
| --- | --- |
| Independent adversarial Flutter probes | **15/15**, terminal exit0, one serial process with192MiB Flutter-tool heap. Duplicate/escaped setup keys; failed/mismatched pending observations; failed replacement persistence and pending restart; cancelled login; held probe/readback/driver cancellation; whole-envelope2560/2561 UTF-8 bytes; one-use token transport; redirect/response caps; raw callback ambiguity/entities; stale401/event delivery; passive idle observation and explicit recovery. |
| Independent Windows Credential Manager | **9/9 checks**, terminal exit0, cleanupPASS,128MiB Dart heap. Separate unpredictable synthetic target; same-process lease exclusion;2559/2560-byte exact native round trips;2561/empty refusal without mutation; deletion/readback. |
| Builder final Flutter regression | **49/49**, ten fresh serial files, zero drift across87 recorded inputs. Every raw log hash, terminal count and exit0 was independently checked. Static analysis: zero issues/exit0. |
| Builder Windows synthetic storage | **11/11**, captured-before/after source hashes, cleanupPASS/exit0; includes separate-process lease exclusion and persistence across process exit. |
| Builder signed OIDC/API interoperability | Real RSA-signed local-HTTP responses through the pinned library, cold refresh and the actual Node/SQLite authenticated API. Included in the49 cases; injected provider/browser and synthetic credentials are not Keycloak/system-browser acceptance. |
| Builder rendered UI | **4/4 checks,14 PNGs**, with six source hashes matching before/after/current.390/1280 widths,390 at2x text, simulated keyboard/focus, visible feedback, synthetic cancellation and automatically restored retry controls. Headless rendering only. |
| Retained backend | **114/114**, zero failed/skipped/cancelled; typecheck, both builds and audit0.69 current input hashes, five raw step hashes and32 compiled outputs independently match before/after/current. |
| Dependency advisory snapshot | No indexed OSV matches for68 locked hosted packages. This is an indexed snapshot, not a guarantee of absence of vulnerabilities. |

The independent Windows script records the historical initial request file in its own source map. Its actual storage/pairing/lock/config dependencies match final v6, and the separate157-file before/after envelope encloses execution. Its raw receipt was preserved rather than rewritten. Storage dependencies were unchanged by the later UI/passive-idle amendment, so the native checks were reused without an unnecessary rerun. All reviewer-owned probe processes stopped naturally; no unrelated processes were terminated.

The separate [design review](NATIVE_AUTH_DESIGN_REVIEW.md) supplies its own seven-dimension component verdict. Its scores do not establish security or native-device acceptance.

## Resolved findings and marker semantics

Source review identified and verified fixes for platform-wide S256 enforcement, optional access-token nbf validation, duplicate decoded setup keys, exact raw Apple callbacks, origin-form/no-entity Windows callbacks and storage ownership through driver/original-flow settlement. Earlier lifecycle/transport fixes retain immutable namespace/generation, empty library memory/lifecycle listeners and guarded UI actions. The UI critic additionally drove truthful visible auth feedback and D6's automatic retry recovery. Passive idle observation waits existing operation/closing work and only redraws current controls; it never authenticates, retries or admits a stale result.

A unique persisted operation ID is not required for this marker's safety. The native lease excludes competing writers; vault mutation serializes; current in-memory generation rejects stale work; every refresh must observe a transition from a distinct active record to token-free pending; restart never consumes pending. A UUID alone would supply neither CAS nor exclusivity. This conclusion depends on those ownership/readback invariants and does not apply to uncoordinated multiwriter or cached-read storage.

The9.0 score reflects strong fail-closed source behavior, independently faulted transitions and exact regression correspondence within this bounded claim. Platform and operational requirements below remain mandatory separate gates.

## Open gates and retained negatives

Windows Visual Studio inventory remains incomplete, with zero successful repair receipts. Actual Windows repair/build/install/launch/plugin/system-browser behavior, practical native-library Keycloak token compatibility, Apple Swift build/signing/Keychain/lock/restart/raw-callback behavior, Linux deployment/recovery, TLS/host isolation, owner bootstrap/enrollment/recovery, shared-SSO-root isolation, wired IdP retirement, encrypted persistent cache and full owner parity remain open. API write/readback does not prove power-loss durability or forensic erasure. No real owner credential, public/paid service, UAC retry, Developer Mode or expanded agent power was activated by this review.

Earlier package/symlink, analysis/lint, OIDC preparation, JWK/Node fixture cleanup, UI feedback/overflow/cancellation, backend child-status-null and null aggregate-accounting failures remain retained. They are not relabeled as successful runs. The earlier14-case independent source and receipts also remain archived alongside the exact final15-case run.

Raw local receipts and the full157-file hash map are retained under `docs/local`, principally `native-auth-independent-review.json`, `native-auth-independent-flutter-v6.log`, `native-auth-independent-windows.json`, `native-auth-independent-v6-correspondence-before.json` and `native-auth-independent-v6-correspondence-after.json`. These local artifacts are not shipped as application data.

**Full alpha acceptance: false. Production acceptance: false.**

## Session-bound creation dialogs on Windows

The workspace, discussion and persistent mock-agent creation dialogs capture the agency session that opened them. A change of session closes the dialog and discards its name. Discussion and agent dialogs also close when the selected workspace changes. A transient disconnect preserves the draft in the same session and disables Create until the connection returns.

Seven widget regressions passed on the Windows host. They cover all three dialogs across session replacement, both workspace-scoped dialogs across selection changes, explicit submission after reconnect, and an authority change immediately after a dialog returns. Strict Dart analysis reported zero issues. The complete serial Flutter suite passed 104 of 104 tests, including five interoperability tests using a compiled Node backend verified against 29 source inputs and 25 output hashes. The test job exited with zero processes remaining.

The first full run passed 99 of 104 before the isolated checkout had its backend fixture. Both attempts and the focused test log are retained in `docs/local/session-dialog-validation`. The subsequently packaged 0.1.6 Windows client includes the fix and passed fresh and upgrade package checks. Its installed UI and sign-in acceptance remain open. [Windows package verification](../packaging/windows/README.md)
