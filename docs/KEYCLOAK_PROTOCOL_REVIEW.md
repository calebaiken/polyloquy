# Independent review: local Keycloak protocol increment

2026-11-06. **PASS,9.0/10**, strictly above the required8.5. This accepts the bounded local profile/protocol/startup-helper increment. **Full E1, installed Windows, iPhone, Linux, cross-device and production acceptance remain open.**

Reviewer: `/root/keycloak_protocol_review`, a separate context using the same model. Review was not blinded: inherited history and candidate source were visible. I derived policy checks from the approved E1 design and pinned Keycloak references, ran a different bounded set of profile/metadata/ACL probes, and compared source hashes and redacted actual-server observations. The builder executed the eleven login/session scenarios. We share the Windows machine, Keycloak, Node and JOSE; this is not a separate cryptographic implementation, external penetration test or physical-device review.

## Exact candidate

Base commit: `b3ab0c32d83126e7efaed49638c4cc4639829ced`. Acceptance is bound to these SHA256 values, including uncommitted candidate files at review time:

| File | SHA256 |
|---|---|
| scripts/keycloak-profile.mjs | `9e47eb3f19737d240bfe776ffa2bc269df751718cb3a26d3c27835af3a4afdae` |
| scripts/verify-keycloak.mjs | `c9b6f43afce94d002b293f00796aac60a626169bef0f9d5fb58b3873de57e650` |
| scripts/start-keycloak-lab.ps1 | `6b24056198455bd50470ec04784058570c4f50488992ad06fcbb00ec9cb0db40` |
| docs/KEYCLOAK_PROTOCOL.md | `db903214750dcc6059db14109f291caf5f50890ee235fbfa32085297bec24b84` |

## Fresh evidence

- Final actual-server receipt: `docs/local/keycloak-lab-2026-11-06T23-14-36-364Z/report.json`, SHA256 `16519052145b1927141597d12125b8b50dc8d9d8d67b94129ba0220121112967`. All11 scenarios pass, runtime API cleanup passes, and deletion of the newly generated realm is confirmed by404. Candidate/request and lab source manifests have zero drift.
- Standard RP-initiated POST logout rejects a foreign redirect400, echoes the expected logout state, makes the API reject access401, and closes its existing stream in1035ms against a5000ms limit. ID-token hints travel in the POST body. This is distinct from Keycloak's [discouraged legacy refresh-token logout](https://www.keycloak.org/securing-apps/oidc-layers).
- Fifteen independently executed probes pass: master/path-traversal realm names; generic client IDs; remote, ambiguous, credential-bearing, query, fragment and wildcard callbacks; TLS defaults; enforced S256/minimum ACR2; absence of optional offline scope; confidential-client grant restrictions; exact logout callback; and live loopback discovery. [Minimum ACR](https://github.com/keycloak/keycloak/blob/26.8.2/docs/documentation/server_admin/topics/clients/oidc/con-advanced-settings.adoc) and achieved-assurance flow behavior were checked against the pinned source, rather than treating default ACR as an assurance guarantee.
- The exact final helper passes independent PowerShell AST parsing. Its actual generated bootstrap file has inheritance disabled and exactly two noninherited FullControl Allow rules: current Windows user and SYSTEM. Credential contents were not read. Independent live metadata returned200 before the root stopped its verified owned Java. That later explicit process stop is not a protocol failure or graceful-production-shutdown test.
- All57 source/config/test hashes still match the earlier96-test API baseline; its five saved checks exit0. This is fresh source correspondence, not an independent full-suite rerun. No backend source or dependency changed in this increment.
- A bounded scan of9 redacted lab report files finds zero full JWT-like strings. This does not prove absence of every secret in all logs, databases, packages or machine storage.

## Findings and retained failures

The review found an initial legacy logout probe and an expired test-administrator session/cleanup accounting defect. Both are corrected in source and the final actual run. Driver-held secrets are now clearly distinguished from Keycloak's persisted H2 credentials/session data; realm deletion is not forensic erasure.

Earlier failed enrollment/driver attempts remain available. One fresh-helper replay passed all11 protocol scenarios but the JVM then failed native memory allocation before cleanup; the driver correctly recorded overallFAIL. The orphan was removed through bounded recovery with404 confirmation. A separate PowerShell native-memory failure also remains recorded. The final lower-footprint helper completes the same eleven scenarios and teardown. Its bounded JVM settings are test-environment evidence, not production sizing or operational-reliability guidance. No open blocking finding remains within this component claim.

## Required gates still open

The HTTP form driver is not an installed client or system browser. Positive state/nonce interoperability does not prove malicious state/nonce rejection by the product. Server refresh replay behavior does not prove native serialization, atomic credential replacement or recovery. Configured24-hour/30-day lifetimes have not elapsed in real time. Real owner bootstrap/recovery, enrollment invitations, automatic IdP cleanup, additional owner/client variants and broader expiry testing remain incomplete.

The Windows C++ repair/native build still needs authoritative outcome evidence. iPhone and Linux acceptance remain open by the owner's instruction. PostgreSQL, trusted HTTPS, production permissions/secrets, backup/restore and actual physical cross-device acceptance are not established by the local H2 lab. The full alpha goal must remain active.

Machine-readable review: `docs/local/keycloak-independent-review.json`. Independent raw receipts are retained beside it under ignored `docs/local`; they are not credentials or release artifacts.
