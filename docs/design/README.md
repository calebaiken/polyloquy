# Crimson Archive — first design pass

Date: 2026-10-28 (America/New_York)

The requested Crimson Archive pass is implemented in the running local forum, using your selected **balanced workspace: conversation first, compact run details**. This is an initial direction for our design collaboration, with working controls and real application data.

## Design and behavior

The interface uses **Instrument mode / Observatory Dark**, warm ivory text, restrained rose-crimson accents, EB Garamond display headings, Inter controls and JetBrains Mono technical details. The three font families are served locally, with retained licenses. No font CDN is contacted by the app at runtime.

The 248px desktop navigation gives rooms and threads a consistent place. Conversation occupies the main reading area; execution, recorded room usage, approvals and artifacts sit alongside it. On compact screens, activity moves below the conversation and navigation becomes a full-size modal drawer. The composer stays below the discussion, with a working Compose shortcut near the thread title. This preserves reading space; composer placement and density remain options for our next iteration.

- Attributed model cards remain visible side-by-side on desktop and stack on mobile. The conversation follows new content while the reader stays near the end. Long responses expand without discarding their content.
- Model selection remains explicit; instance labels, roles and reasoning settings are editable. Execution limits, attachments and workspace configuration use working disclosures.
- Pending approvals are shown before run history and announced through a visible review shortcut. Exact arguments and one-time authority remain clear. Requests from another thread have a real navigation action.
- Active work appears before recent completed runs. Older runs, past decisions, artifacts, provenance and references remain inspectable. Recorded usage is labelled as all-room accounting, including estimates when present.
- Mobile navigation supports Tab/Shift+Tab, Enter, Escape, background inertness and focus restoration. Creating a thread closes the drawer and returns focus. Controls have hover, pressed, selected, disabled, loading, success and error rules; reduced-motion support is retained.

## Verified results

Independent design QA: **PASS — 9.0/10 weighted, with all seven dimensions at or above 8.8/10** (required minimum 8.5/10 each).

**66/66 automated tests pass, with zero failures, skips or cancellations.** The real-backend React test was extended to switch between two populated rooms and verify isolation without errors. Strict whole-project typechecking, frontend and backend production builds, and the dependency audit all pass. The audit reports zero known vulnerabilities. Current source hashes match the build/test receipt; server and shared-contract sources are unchanged from the accepted foundation.

Actual browser checks used the compiled React application and real Fastify/SQLite/SSE backend, with deterministic mocks in the existing separate QA data directory. They covered room/thread creation, a selected two-model panel, exact-action approval and artifact opening, visible unsupported-configuration error and recovery, keyboard navigation, mobile drawer behavior and an 80-character instance label. Desktop 1280px and mobile 390px checks have no horizontal page overflow. The long label stays within its card. The final browser console error list is empty.

Contrast calculations cover 27 text/control pairs from the actual CSS tokens: minimum tested text ratio **6.86:1**, minimum tested control-boundary ratio **3.73:1**. The intentional boundary-token exception is documented in [design decisions](DECISIONS.md). Quiet structural borders remain decorative. Keyboard focus uses the gold ring; the host reported 1.6px for a CSS 2px ring, and the captured focus is visible. This is targeted accessibility verification, not certification.

The [independent seven-dimension review](independent-review.md) records the separate critic's scores and the **minimum 8.5/10 per-dimension gate**. It distinguishes independent source/evidence review from the browser interactions performed by the implementation agent. The current [verification receipt](final-check.json) links the exact source, checks and screenshot hashes.

The final pass repaired a real room-switch race: automatic selection now verifies that a candidate thread belongs to the selected room. It also closes navigation after mobile thread creation, preserves focus correctly and wraps long supported labels. These are retained fixes with corresponding test/browser evidence.

## Preview and evidence

[Open the local forum](http://127.0.0.1:4317). The preview remains available while its task-owned server is running. It uses the existing separate browser QA data, including the Crimson Archive review room. For a normal local launch, follow [README launch instructions](../../README.md); avoid starting a second server on the same port/database.

![Desktop design](desktop-final.jpg)

![Mobile design](mobile-final.jpg)

Other evidence: [mobile navigation](mobile-navigation.jpg), [long-name mobile check](mobile-long-label.jpg), [pending approval](desktop-approval.jpg), [configuration error](configuration-error.jpg), [keyboard focus](keyboard-focus.jpg), [browser observations](browser.json), [raw tests](verification/tests.log) and [contrast calculations](contrast.json).

## Scope and remaining limits

Backend APIs, stored user data, provider configuration, credentials, authentication policy, budgets and tool permissions are preserved. No paid inference was used. Live OpenAI/Anthropic/Gemini quality and billing remain unverified without credentials, as recorded in the foundation acceptance.

All five local WOFF2 files were served successfully with exact recorded hashes, and the browser confirms all three base font families. **Inter 600 remains unconfirmed in the available FontFaceSet probe**; no claim is made that this individual face was used or that fallback occurred. Latin subsets use native fallbacks for other scripts. Reduced-motion behavior is supported by the CSS rule; the user's OS preference was not changed during verification. There is no broad load benchmark or formal accessibility certification.

The original [foundation handoff](../../FRONTEND_DESIGN_HANDOFF.md) and its source manifest remain historical; the current visual iteration has separate evidence under docs/design. Components are mapped in [frontend notes](../FRONTEND.md). Active theme styles live in web/design.css, with the original web/style.css retained as a baseline.

No new Goal, push, deployment or publication was created. The next visual iteration awaits your review of density, reading width, composer placement and the treatment of model-to-model discussion.

