# Independent review: first E1 server boundary

2026-11-06. Reviewer: `/root/e1_boundary_critic`, separate from the implementation builder. Base revision: `b9b804964a77acd54865251eabc1b4405de81295` plus the frozen57-entry E1 source manifest.

**PASS — 9.0/10 for the local, single-owner API/device/stream boundary. No blocking source findings remain within that increment.** This is not completion of E1, the installed-client milestone, Linux deployment or the private-cloud alpha. [E1_BOUNDARY](E1_BOUNDARY.md) defines the implemented slice and remaining work.

## Method and fresh evidence

The reviewer derived identity, route coverage, revocation ordering, event freshness, secret-handling and recovery invariants from the approved design, then inspected the implementation and adversarial tests. Inherited builder context prevented complete blinding; the reference and limitations are explicit. [JOSE verification](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md), [Keycloak endpoints](https://www.keycloak.org/securing-apps/oidc-layers), [RFC7662](https://www.rfc-editor.org/info/rfc7662/) and [Node stream semantics](https://nodejs.org/api/stream.html#writabledestroyerror) supplied primary reference material. The review does not independently certify cryptographic primitives: fixture signing and candidate verification share JOSE.

The reviewer independently recalculated all **57/57 source/configuration/test hashes**, with zero mismatches, against `docs/local/verification-e1-boundary-release/summary.json` (manifest SHA256 `a6c588403c14fd212385078a81f847e7344b31a6e215f89914a99782b9dbd304`). Raw component receipts show strict typecheck, **96/96 tests**, frontend build, backend build and dependency audit all exited zero. No test failed, skipped or cancelled; audit reported zero vulnerabilities. Node runtime was24.17.0. All85 prior tests remain in the suite.

Tests use real RSA signing, JOSE validation, HTTP JWKS/introspection fixtures, SQLite and HTTP event streams. Reviewed negative cases include wrong token claims/header/algorithm/MFA assurance, identity binding, encoded paths, unregistered or revoked installations, URL credentials, malformed/mismatched/redirected/oversized introspection, outage/timeouts, revocation during validation, stale MFA, logout, restart/downgrade refusal, restore epoch, admission limits and secret-free audit records.

The reviewer also executed a separate deterministic admission-order probe. A queued action revoked one installation under another authenticated owner installation; instrumentation checked the grant at the actual room mutation. On the final source, the write occurred while the grant was active, followed by revocation commit. That is legitimate admission before revocation. Source hashes stayed stable throughout. The earlier probe's eventual-revocation flag did not establish mutation order and is not evidence of a vulnerability.

## Findings and hardening verified

- Authentication failures, expiry/freshness loss, revocation and output overflow now abort streams with destruction rather than gracefully flushing pending Node output. Tests inspect the abort path and reject another event under a simulated slow-consumer buffer and frame byte ceiling. Already transmitted OS/network bytes cannot be recalled.
- Every active device remains visible before the bounded tombstone history, even after120 historical revocations. Revoked IDs remain durable tombstones; active enrollment and stream counts are bounded.
- Ordinary owner tokens require configured MFA assurance. Recent authentication time separately gates device-policy changes, so a freshly refreshed token alone is insufficient.
- Synchronous admission and a post-audit grant recheck harden the final command boundary. The delayed-introspection and synchronous audit-revocation cases reject unauthorized writes; the independent queued-revocation probe verifies permitted ordering on the final source.
- Startup/operator diagnostic errors avoid echoing malformed issuer/input contents. Runtime errors and audit metadata omit submitted bearer tokens, introspection secrets and prompt bodies.

The first final-candidate audit found three moderate transitive dependency findings. Compatible dependency patches and a fresh full pipeline resolved them before this accepted manifest. Earlier audit failures, intermediate source mismatches and incomplete probe observations remain retained locally; they were not promoted to successful evidence.

## Explicit acceptance limits

This review accepts an opt-in authenticated boundary on the preserved loopback server. It does not verify a running Keycloak/PostgreSQL realm, owner creation/recovery, actual mandatory-MFA/PKCE/redirect behavior, refresh rotation/reuse/concurrency, IdP client/session cleanup, backchannel logout, native OS credential/cache storage, installed Windows/iPhone behavior, HTTPS proxy operation or isolated Linux installation/recovery. IdP cleanup remains explicitly pending after local grant revocation. Operator functions are exercised by fixtures; the real operator/bootstrap/OS-permission workflow remains a separate gate.

Slow-consumer coverage simulates queued writable length; it is not a physical network/load benchmark or precise end-to-end latency measurement. Cross-workspace protection is the declared single-owner/single-workspace binding; multiple account/workspace permission models are not implemented here. Actual native UI quality is not inferred from browser/DOM tests or backend checks.

Detailed independent reference, probe and JSON review are retained under ignored `docs/local/e1-*`. E1 and the full alpha must remain open until their separate requirements have actual evidence. No public exposure, paid infrastructure or expanded agent-tool authority follows from this component PASS.

The reviewer also read the prepared Windows repair helper. It requires an administrator session, verifies the selected existing installation, uses supported repair/NativeDesktop modification with no forced process closure or automatic restart, and retains local installer receipts. This read found no obvious destructive step for the current Visual Studio18 target. The helper was not executed by the reviewer; syntax checks and prepared commands do not establish a repaired toolchain or a successful native build.
