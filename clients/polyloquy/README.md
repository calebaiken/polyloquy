# Polyloquy shared client prototype

This is the unfinished Windows/iOS Flutter source spike for the same Polyloquy agency. Its current development interface connects only to explicit HTTP loopback origins and can submit only explicitly selected mock agents. Authentication, protected tokens/cache, remote pairing and full owner capabilities still need integration. It is not the secure installable alpha, and the Flutter architecture remains provisional until real Windows and iPhone builds/installations are verified.

The client never owns a scheduler or provider key. It reads authoritative scoped snapshots, treats durable room events as invalidation signals, retains bounded in-memory drafts, and submits work only after an explicit action. New submissions and run controls are restricted to verified mock models. A failed/uncertain submission retains its original target, prompt and command key. The interface shows that original request for an explicit retry before accepting another request in the discussion; a newer draft is preserved. Discussion selections and cached intents are origin-scoped. Navigation and same-origin reconnection do not resubmit drafts or replace unresolved keys. Twenty pending intents are retained; reaching that limit refuses new submissions rather than evicting uncertainty. This is development behavior, not encrypted persistent offline storage or E1 agency/epoch binding.

## Local component checks

The tested SDK is Flutter3.47.8 / Dart3.13.7, Flutter revision737ba8f885dc774b53b442759999a312c9461e4e. Use this checkout's locked dependencies and build the TypeScript backend before the interoperability case. From this folder:

```text
flutter pub get
flutter analyze --no-pub
flutter test --no-pub test/agency_api_test.dart --concurrency=1 --reporter=expanded
flutter test --no-pub test/agency_model_test.dart --concurrency=1 --reporter=expanded
flutter test --no-pub test/widget_test.dart --concurrency=1 --reporter=expanded
```

Run the files sequentially as separate processes on this memory-constrained Windows host. The final individual runs pass all fourteen cases: eight transport/API cases, four uncertain-command/controller cases, and two390/1280 widget layouts; analysis reports no issues. An earlier combined run passed six cases then crashed loading the widget suite because native memory/thread allocation failed. That failure remains recorded separately; separate process execution does not establish production resource reliability.

The transport cases include quiet/immediate SSE cancellation, whole-connection closure while opening, active/paused stream closure, and an oversized line without a newline. A dedicated per-stream HTTP client is aborted before waiting for cancellation, with an explicit cancellation signal raced against opening/headers and late opening results aborted. Whole-connection closure copies/clears its tracked connections before invoking callbacks and signals pending openings too. Ordinary API requests remain usable when one stream is canceled. Incoming event bytes are bounded before line decoding, including unterminated lines. A focused actual HTTP probe changed from exceeding2000ms to cancellation in6ms. The original controller test's30-second hang is no longer observed.

Separate review found and drove fixes for a stale agent target after navigation, a connection-set mutation during close, and opening cancellation. Regressions now cover two agents/discussions with uncertain responses, edited drafts, same-origin reconnect, twenty unresolved requests, pending retention through draft eviction, and refusal of live/malformed run controls. Earlier failed stress/close checks remain local evidence. A direct probe also established that the test server must disable HTTP output buffering to flush a first live event; correcting that fixture retains the event-arrival precondition for paused/active-close tests. See the component review in `../../docs/NATIVE_PROTOTYPE_REVIEW.md` for exact artifacts, independence and remaining gates.

The interoperability case launches its own independent Node/SQLite process in temporary storage, uses two Dart clients, closes both while authorized mock work finishes, reconnects to the same authoritative state, and verifies an explicit retry does not cause a second invocation. Those are command-line clients on one Windows machine, not installed Windows/iPhone applications or an authenticated cross-device cloud test.

## Platform and security gates

The current native Windows build is blocked by the existing incomplete Visual Studio C++ installation. The prepared administrator repair is in the application root's `scripts/repair-windows-toolchain.ps1`; acceptance requires actual installer results, Flutter doctor, build, installation and launch. A user saying they will run the helper is not a successful repair. No iOS build, signing, device, protected storage or real iPhone acceptance is claimed. Linux deployment/recovery remains open.

The approved E1 backend and real Keycloak protocol checks are documented separately in `../../docs/E1_BOUNDARY.md` and `../../docs/KEYCLOAK_PROTOCOL.md`. They have not yet been integrated into this prototype. Keep the loopback guard and visible development banner until native system-browser PKCE, exact state/nonce/issuer/owner checks, serialized crash-safe refresh, device revocation, encrypted cache and fresh approval handling are implemented and tested. Never use a security-bound database in an unauthenticated development server or weaken the backend to make this prototype connect.
