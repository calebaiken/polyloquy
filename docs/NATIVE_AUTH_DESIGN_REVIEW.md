# Native authentication component design review

**PASS for the bounded Flutter source component on the final v6 bytes.** All seven dimensions score strictly above 8.5. Weighted score: **8.93/10**; lowest dimension: 8.6. No blocking component design finding remains on the reviewed bytes. Installed Windows/iPhone, real browser, real Keycloak, assistive technology, native performance and production acceptance remain open.

This independent critic established `docs/local/native-auth-design-methods.md` before inspecting the candidate UI, made no candidate edits and launched no tests, services, browsers or credential operations. The builder executed the headless component harness. The critic separately inspected its source, raw receipts, all 14 final images, known-color contrast and source/artifact correspondence. These builder assertions are not presented as independently authored behavioral tests. Security has a separate review.

## Reviewed candidate and evidence

- Freeze: `docs/local/native-auth-final-v6-review-request.json`, SHA-256 `d52e4afce0a1da8854596adf8d83e6483c6f306e51ed5c5b5a19bf3162f3ab6a`.
- `main.dart`: `b3872cec4d39444e965932a8d28e9430f84737d00d52ad16728524340f33cc6e`; `native_session.dart`: `c86e8bf4c2774a0027f62c43d2934aa505799953d7521ed81fb4e399e9914149`.
- All 157 candidate files, 15 listed builder artifacts and 14 final images matched their hashes. Capture before/after maps had no source drift. Receipt: `docs/local/native-auth-design-final-correspondence.json`.
- Headless capture receipt: `docs/local/native-auth-ui-captures-v6.json`, SHA-256 `4962513dcba4c62b84f4a712d410d7c8535b6f6f830fa750be8289081f22c46f`; matching log and exit receipt record 4 passed, 0 failed.
- Captures cover 390×844 and 1280×844 at normal text, plus 390×844 at 2x text. Segoe UI is injected into the test Roboto family; the actual MaterialIcons font is loaded. These are component renders, not native-host screenshots. All 14 v6 PNGs are byte-identical to the 14 v5 renders already inspected; the critic also directly viewed the final v6 logout, 2x error and desktop images. Between v5 and v6, the only UI-source change was an early-return brace pair: reversing it exactly reproduced the v5 source hash, recorded in `docs/local/native-auth-design-lint-delta.json`. The v5 review/correspondence remain separate snapshots.

## Scores

| Dimension | Weight | Score | Evidence and practical limit |
| --- | ---: | ---: | --- |
| Information clarity |20%|9.1|Private setup and sign-in hierarchy are clear. Safe errors and unconfirmed revocation are automatically revealed beside the controls. Development/mock limits remain explicit. |
| Interaction correctness |20%|8.9|Real source actions, current-action status guards and late-result suppression. Synthetic wait/cancel verifies storage absence, visible outcome and automatically re-enabled retry controls. A real successful native login/restore/logout walkthrough remains open. |
| Accessibility |20%|9.0|Labels, source live regions, 2px focus, 48px action height, strong contrast, simulated Tab/Enter and 2x text. Escape was checked while idle only. Native screen-reader, OS focus and browser Escape remain open. |
| Visual coherence |15%|8.9|Consistent surfaces, type hierarchy, spacing, grouped controls, restrained crimson/gold and correct icons across all 14 final renders. Inherited Material exceptions are intentional. |
| Responsive quality |10%|8.9|390px, 1280px and 390px/2x render without overflow. Actions wrap and the page scrolls. Actual error and cancellation outcome rectangles are fully visible automatically. |
| Performance |10%|8.6|Bounded source/component assessment: 14 images/four cases rendered serially in 6.634s on the 8GB laptop tier, with 7.38GiB physical memory reported. Async auth, zero-duration feedback scrolling and passive settlement observation add no UI font package or animation bundle. Installed performance remains unmeasured. |
| Design-token fidelity |5%|8.9|Declared dark background/surface/text/crimson/gold/error values match Observatory Dark tokens and spacing uses the supplied scale. Material type/control/layout exceptions preserve the existing prototype. |

Mode is **Instrument / Observatory Dark**. Typography remains inherited Material native/system type, preserving platform consistency and avoiding new font assets during authentication work. The retained 960px navigation breakpoint, 880px content constraint and Material control geometry are declared exceptions. The filled-action focus border deliberately uses dark #121115 inside crimson #E19BAD for 8.50:1 contrast; outlined controls use a light 2px border. Body/surface contrast is 14.71:1, error/surface 8.28:1, filled label/crimson 8.50:1 and the inherited rendered outline/surface 16.99:1. A read-only spot sample from the exact final focused-button PNG found border #121115 and focused fill #CC8D9E after the Material overlay, giving **7.05:1** actual border/fill contrast; its receipt is `docs/local/native-auth-design-rendered-focus-contrast.json`. The critic independently calculated the known source pairs in `docs/local/native-auth-design-source-contrast.json`.

## Findings resolved before passing

The critic withheld scores while the following defects remained. Their source/render evidence is retained in the local review artifacts.

1. **D1, hidden errors:** the original 390px setup failure appeared below the full connection card and workspace navigation. Auth feedback now sits next to setup and is brought into view.
2. **D2, unclear work:** browser sign-in, protected restore, authoritative data load and local sign-out now have distinct truthful busy text. The synthetic browser wait is directly rendered.
3. **D3, stale success:** session admission, loaded agency data and invalidation are distinguished. A revoked session cannot leave the prior signed-in success notice.
4. **D4, large-text overflow:** the fixed 28px app-bar subtitle overflowed 4px at 2x text. Its natural height now participates in the scrollable body.
5. **D5, hidden completion:** canceling from a scrolled position could hide remote-revocation uncertainty. Mounted/action-guarded feedback scrolling now reveals the actual completion text without moving keyboard focus; the final harness checks its full viewport rectangle.
6. **D6, stale disabled controls:** cancellation could finish before the old sign-in/driver-close work, leaving setup and retry controls disabled without another rebuild. Passive settlement observation now redraws current controls without applying old authority or notices. The final image visibly restores them, and the harness checks both action callbacks and field enabledness without an unrelated interaction.

The first capture also showed missing-font squares for icons; loading MaterialIcons corrected the capture environment. It was not established as a source icon defect. Original v1 below-fold error, v2 overflow, v3 offscreen completion and v4 disabled-retry images/receipts remain negative evidence.

At 2x text the empty unfocused Material field label ellipsizes; its floating focused and semantic labels retain the full text. This is a minor remaining polish limitation, not a blocked primary action or clipped error.

## Acceptance boundary

This review accepts the observed source-component design states: first run, focus, safe failure, synthetic browser wait, cancellation, disclosed unconfirmed revocation and automatic retry recovery. Source review covers the operation-specific restore/data-load/logout text. It does not establish a complete successful authenticated UI walkthrough against an installed browser or real identity provider.

The four-case 6.634s rendering run is component evidence. It does not measure installed cold startup, peak memory, frame timing or release bundle size. No native screen-reader/service was exercised. iPhone build/signing/Keychain/locked-device/callback behavior, Windows installation/browser/plugin behavior, actual Keycloak compatibility, operational enrollment/recovery, Linux recovery, encrypted persistent cache and full owner capabilities remain open.

The final builder receipt records 49 passing component cases across 10 files and static analysis reports 0 issues; those artifacts were read and hash-verified. Native build/iPhone/Linux acceptance remained `NOT_RUN`. Independent security verification and publication correspondence remain separate gates. This design review does not mark the full alpha or production accepted.
