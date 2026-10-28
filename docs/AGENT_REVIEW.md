# Independent A1 implementation review

Review date: 2026-10-28 (America/New_York).

## Scope and current gate

This review compares the actual A1 changes with the preserved foundation commit `6ba8409` and the observable acceptance criteria in [the roadmap](POLYLOQUY_ROADMAP.md). The reviewer did not author the implementation. The historical foundation design score is not reused as an A1 score.

**PASS — scoped A1 score: 9.0/10.** No unresolved blocking source or UI finding. This accepts the bounded A1 increment against the retained foundation and roadmap criteria. It does not accept the entire A–E product vision, live provider behavior or cloud deployment.

## Inspected behavior

- The existing SQLite store receives an additive version-two migration for room-scoped agent records. Existing version-one tables and data are retained. The migration/reopen regression constructs the prior schema, retains an ad-hoc run/message, upgrades, creates an agent-linked run, then reopens it again.
- The directory generates stable IDs and immutable version references for executions. Two distinct profiles may share one model configuration. Creation/update accepts only bounded editable fields; client-supplied permission grants and contradictory saved-agent run overrides are rejected.
- Selection resolves on the server against the requested room and enabled state. Duplicate saved identities within one run are rejected; independent identities require distinct profiles. Foreign-room selection, updates and history fail without partial state.
- Profile context, responsibilities, role and version are copied into the existing run participant snapshot. Model configuration remains frozen in the existing run model snapshot. Editing or disabling a profile does not mutate queued, active or historical executions. Generated message identity comes from the resolved participant, not model-generated text.
- Existing scheduling, context admission, positive-cost reservation, unknown-price blocking and exact-action approval authority are reused. A profile is not a permission grant. No second scheduler, message store, provider registry or autonomous inference loop is introduced.
- The composer sends saved references as agent IDs, while retaining the legacy ad-hoc participant path. Agent-created/updated events refresh authoritative room state. Directory history is room-scoped; disabled profiles remain inspectable.

## Review-driven corrections

The first UI pass exposed two concrete usability gaps: history results appeared below the long profile form without moving focus, and an editor could retain an old expected version after another tab changed the profile. The final implementation focuses a labelled history heading for every request, including immediately resolved and repeated selections. Stale-profile recovery preserves the draft, disables stale saving and replaces it only through an explicit reload action. Automated regression and actual two-tab browser behavior verify these corrections. Abort/sequence guards reject late history responses.

## Final verification reviewed

The final raw receipt reports **74/74 passing tests**, zero failures/cancellations/skips. All five verification steps exit0: strict typecheck, the complete suite, frontend build, backend build and full dependency audit. Audit reports zero vulnerabilities. The original66 tests remain; seven agent domain/API cases and one UI regression extend the suite. The reviewer independently rehashed all46 source/config/test entries and all5 screenshot hashes: zero mismatches.

The first final sandbox run recorded73 passes and one EPERM while constructing the required hardlink fixture. The unchanged complete suite passed outside the sandbox; the failed attempt remains local negative evidence. It was not waived or skipped.

The reviewer independently inspected all five saved desktop/mobile images and the browser receipt. Observatory Dark and the conversation-first layout remain intact. The receipt supports same-model independent identities, persisted versioned history, history focus, actual two-tab stale-draft preservation and explicit reload. Mobile390px viewport has document scrollWidth375px; desktop/mobile captured console error lists are empty. Prior renderer/server interruption and sandbox preview reachability failure were recovered against retained QA data, without terminating unrelated processes. These checks used deterministic mocks, not paid provider inference.

The reviewer independently read the current repository metadata through the authenticated GitHub connector: the exact repository is `calebaiken/polyloquy`, visibility is private, default branch is `main`, and the connected account has push permission. The repository-local author uses the account's GitHub noreply address.

## Publication inspection

Independent exact-stage inspection covered81 files:76 text files and5 font binaries,713402 bytes, before this final report update. Inventory fingerprint: `7248d20fd3bcbc2d7d692f7a846c48b11cb1d86a14d5d8cac30a9f9d9ef3a1fa`. No unexpected runtime/generated/environment/key paths, provider/GitHub/cloud token, private key, home path or personal email match was found. The credential-assignment match in `tests/security.test.ts:108` is the unchanged synthetic redaction fixture. No publication blocker remains. Final staging/preflight after this report update is a separate coordinating-agent check.

## Limitations and next work

- Agent history caps the returned response at 50 runs and 500 messages, with a visible truncation indicator. It still loads the room's records before filtering; SQL pagination/indexed agent retrieval and large-history load validation remain future work.
- The profile's working context is manually maintained bounded data. This does not establish curated long-term memory, retrieval or an agent OS/process sandbox.
- Agent availability means selectable identity while idle. Durable inboxes, typed mentions, cross-run task activation, project integrations and proactive scheduling are not implemented by A1.
- This remains a loopback, single-local-user application. Internet authentication, remote mobile access, supervised multi-process workers and PWA delivery require the separately planned architecture and validation.
- Provider contracts and deterministic mocks support these checks. Live provider inference, semantic collaboration quality, actual account billing and hosted operation remain unverified.
- The original separately named specification has not been read. This review establishes no conformance to that unavailable document.

Machine-specific raw logs and browser receipts are intentionally ignored by Git. Portable findings and reproducible tests remain in the repository; fresh clones do not include local runtime conversations or screenshots.
