# Polyloquy — current development status

Updated: 2026-10-28 (America/New_York).

Authoritative target: one installed desktop/mobile application connected to a persistent AI R&D agency on a user-provided VPS. The server owns state, credentials and authorized execution independently of client lifecycle. React remains the development/admin interface; browser evidence is not native-device acceptance. The first private-cloud alpha goal remains active and incomplete.

## Current verified increment

[Durable communication](AGENT_COMMUNICATION.md) adds typed passive inbox/outbox delivery, read state, explicit mock-task activation, owner-authorized agent relay, bounded causal lineages, linked asynchronous results and restart/read projection repair. Migration3 preserves legacy tables/data; all existing forum modes, providers, stable identities, frozen snapshots, budgets and exact-action approvals remain.

Fresh checks: **85/85 tests passed**, zero failures/skips/cancellations; strict typecheck, frontend/backend production builds and full dependency audit passed; zero vulnerabilities. All54 source/config/test hashes match the verification manifest. [Independent source/recovery review](AGENT_COMMUNICATION_REVIEW.md) passed9.0/10. [Independent actual compiled browser review](AGENT_COMMUNICATION_UI_REVIEW.md) passed all seven dimensions above8.5 with real keyboard, desktop/mobile and exact-relay flows; no blocking findings, horizontal overflow or captured console errors. Native/auth/Linux acceptance is not inferred.

[E1's concrete security design](ALPHA_SECURITY_DESIGN.md) has [explicit owner approval](E1_APPROVAL.md) for local implementation and isolated testing after independent9.1/10 approval-readiness review. Authentication, device pairing and protected native storage are not implemented by the inbox increment. Public exposure, paid infrastructure, credential acquisition and expanded tool powers retain separate approval gates. The runtime stays loopback-only.

## Persistent project record

The existing checkout and private [calebaiken/polyloquy repository](https://github.com/calebaiken/polyloquy) remain authoritative. Historical revisions: foundation6ba8409 (66 tests), A1381d9c1 (74), E02e29d2f (77). Their reports retain their original scope; all retained tests are in the current85-test suite.

| Work | Evidence/status |
|---|---|
| A1 stable identities | Delivered: room-scoped versioned profiles, same-model independent agents, reusable selection, immutable run snapshots and attributed history |
| B inbox foundation / issue3 | Local mock-only implementation and85-test source acceptance; typed delivery is passive, each explicit activation admits one run, results never auto-activate |
| E0 runtime/sync | Retained actual child-process proof passes: both clients exit, server finishes with zero HTTP connections/one invocation, reconnecting clients converge,17 events replay in6 pages and uncertain-response retry does not duplicate inference |
| E1 / issue6 | Concrete design approved; security implementation/actual IdP acceptance remain open |
| E2 / issue8 | Flutter3.47.8/Dart3.13.7 initialized at pinned737ba8f885; analytics disabled. Doctor detects Windows and existing C++/SDK but reports Visual Studio installation incomplete. No installed native app or actual iPhone acceptance yet |
| E3 / issue9 | Docker/Podman absent; WSL reports not installed. Isolated Linux installation, supervision and recovery remain unverified |
| Wider agency | Search/objectives, project integration, proactive monitors and broader coordination remain roadmap work |

## Evidence and limitations

Current raw receipts are ignored under docs/local/verification-alpha-inbox-reviewed; targeted14/14 and StrictMode HTTP/UI1/1 receipts and detailed independent review are also local. Earlier192/256/320MB and native-allocation OOM failures remain visible. The first full inbox attempt passed80/81; the artificial legacy-v1 fixture omitted removal of new migration tables and cleanup masked the migration exception. Correcting the fixture preserved its historical compatibility assertion; fresh full verification subsequently passed. No baseline test was removed or skipped.

Historical E0/A1 evidence remains intact under docs/local/verification-byovps, byovps-poc-receipt.json and earlier verification directories. The prior sandbox hardlink failure and renderer/server interruption remain historical negative evidence. Fresh clones receive portable docs/tests, not machine-specific raw receipts, private runtime conversations or credentials.

Inbox pages are row-bounded; large-history byte/load checks remain open. Agent history caps50 runs/500 messages but still loads room rows before filtering. Browser inbox drafts use a bounded20-entry in-memory navigation store, not persistent encrypted offline storage. Live provider inference/quality/billing, remote auth/TLS, native Windows/iPhone behavior, Linux operations, physical cross-device acceptance and paid hosting remain separate unverified gates. A container does not establish safe arbitrary agent tools.

The separately named original specification remains unread; the user adopted the pasted foundation contract and later vision/alpha requests. Do not claim conformance to the unavailable document. iPhone acceptance needs appropriate macOS/Xcode/signing/device access. No public endpoint, paid service or expanded tool authority has been enabled.

## Next work

See [ALPHA_PROGRESS](ALPHA_PROGRESS.md) for the active continuation ledger. Finish current actual browser review/publication, then implement the approved security boundary and a measured real native-client spike. Continue safe work around hardware/tooling gates and retain precise missing evidence. E1/E2/E3 and the full end-to-end installed-device scenario remain open.
