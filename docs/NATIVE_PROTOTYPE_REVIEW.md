# Independent review: shared client source prototype

2026-11-06 (owner local date). **PASS,9.0/10**, strictly greater than8.5, for this bounded development component. The frozen source is suitable for a private commit labeled **unfinished prototype**. It does not accept an installed Windows/iPhone architecture, full E1, Linux, cross-device security or the alpha release.

Reviewer: `/root/keycloak_protocol_review`, a separate context using the same model. This was not blinded. I derived adversarial lifecycle/scope/intent checks from the approved contract and [Dart cancellation](https://api.dart.dev/dart-async/StreamSubscription/cancel.html), [forced HTTP close](https://api.dart.dev/dart-io/HttpClient/close.html) and [line splitting](https://api.dart.dev/dart-convert/LineSplitter-class.html) contracts before accepting the builder's results. I authored and executed a separate actual-HTTP Dart probe and inspected model/UI invariants and raw final receipts. The builder ran the Flutter tests. SDK, host and AgencyApi remain shared dependencies; no second implementation, installed application or physical phone was supplied.

## Frozen source and checks

Base commit: `5157ac2ecbb9e6db898bb415a8fdc8e222c6c940`. All70 current source hashes match both request and verification manifests, and every referenced raw receipt hash matches. The complete list is in the ignored machine-readable review; principal source hashes are:

The publication check first stopped on CRLF worktree versus Git-blob differences. I independently compared every archived/current file byte for byte:41 text files differ only by removal of CR bytes immediately before LF,29 files are unchanged, and all19 PNG/ICO binaries are unchanged. All70 current bytes match their staged Gitindex blobs. The14 Flutter cases, static analysis, quiet-cancel and seven independent probes below preceded that normalization. API/model/test files were alreadyLF and remain byte-identical; main.dart and the other affected text files contain no non-EOL byte changes. This carries the existing execution evidence through verified source equivalence; **no post-normalization test rerun was performed or claimed**. Full before/after hashes and conversion checks are saved in `docs/local/native-line-ending-independent-review.json`, with the original70-file snapshot and pre-LF reports retained.

| File | SHA256 |
|---|---|
| clients/polyloquy/README.md | `a50e302a0005942721e90525a7d907a55ae3c3e111666ab3058a2db21b8aaba2` |
| clients/polyloquy/ios/Runner/Assets.xcassets/LaunchImage.imageset/README.md | `a985b626c4f7546a8ba392d135e9226c3547c8e2b46895f5f2bdf40d7b14ef9f` |
| clients/polyloquy/lib/agency_api.dart | `3df9c5608a962d0a82b4fbf8563f92c2794208d0dad5da7c07b9c9c5a8d058a6` |
| clients/polyloquy/lib/agency_model.dart | `5c9152af6b9d23849b619092566372e7aa16eb4b644dcacaa390d83379775aa5` |
| clients/polyloquy/lib/main.dart | `e18ff4da24377e1ee80cd16b0d93780f77ecd321b5cabdf3062e1ca0a43e6afc` |
| clients/polyloquy/pubspec.lock | `add66ed65ebef8bf9075c23e474c7c2944d23079d5a0282100c25815bcf4a11f` |
| clients/polyloquy/test/agency_api_test.dart | `31f7e64a45fbb1ffee61bbc2f451c423a1dd7fafb64ed661ac457ab547b742ae` |
| clients/polyloquy/test/agency_model_test.dart | `35ce1020937ca359d86c5805afbd916df74f2af0afcbcf4e6d4543ba96cc32f5` |
| clients/polyloquy/test/widget_test.dart | `fae6904ea72283d8ab3c597048359d36069d6d644dcb26eade5dd36db226607d` |

Fourteen Flutter cases pass in three serial fresh processes: API8, model4, widgets2 at390/1280. Static analysis reports0 issues. Raw cases include a real independent Node/SQLite process with two Dart clients: authorized mock work finishes after both close, clients converge, and an explicit same-key retry retains one invocation. Model HTTP fixtures test request intent and refusals; they do not establish paid inference or production authority.

The final focused quiet-cancel check is6ms against2000ms. All seven independently executed probes also pass: redirects produce zero calls to a second origin; immediate subscription cancellation takes0/1/0ms; cancellation after server acceptance/before headers takes0ms; split-CRLF events deliver only monotonic IDs1,2 and reject foreign scope; an actually received then paused stream cancels in1ms while API access remains usable; whole-agency quiet close ends the stream and rejects later requests; whole close during opening takes0ms in three variants. The reviewer process exits0 with cleanup complete. These are small component observations, not a load or production reliability benchmark.

## Findings resolved

The initial source could display agentB while retrying an uncertain command for agentA after discussion navigation. It now keeps typed immutable original intent/key, per-discussion selections and origin-scoped caches; the interface identifies the original request separately. Retry preserves newer draft text, cannot silently mint a replacement key, and twenty unresolved intents survive draft eviction while refusing new work at the limit. An actual-HTTP regression covers target changes, edited drafts, navigation and same-origin reconnect.

Independent HTTP probes also reproduced a concurrent collection mutation during whole close. Source now copies/clears tracked clients and cancellation signals before callbacks. Opening/headers awaits race an explicit cancellation signal before generator cleanup is awaited; late requests are aborted and errors observed. Immediate/paused/opening/whole-close tests pass. Live or malformed existing-run controls are now rejected by the model and UI using frozen run model/participant data. Client mock-feature guards remain distinct from server authorization or admission-version guarantees.

Incoming bytes are checked before UTF8/LineSplitter accumulation, including unterminated input, with4MiB raw frame/response ceilings. Events are monotonic scoped invalidations, never work triggers. No new automatic inference or retry path was found.

The initial paused-stream probe also had a fixture issue: Dart HTTP output buffering prevented its first-event observation, and the close exception masked that timeout. A separate diagnostic and the [SDK buffering default](https://api.dart.dev/dart-io/HttpResponse/bufferOutput.html) explain this; corrected established-stream fixtures disable buffering and still require an actually received event before pause/close. No product dispatch defect is inferred from that original fixture timeout.

## Evidence limits

Earlier hangs, stress/close failures and the combined Flutter run's native memory/thread failure remain retained. The final fourteen cases pass file by file; this is not a combined-run PASS or proof of production memory reliability. No blocking finding remains within the stated component scope.

Visual Studio repair/build/install/launch still needs actual outcome evidence. iPhone and Linux acceptance remain open. System-browser OIDC, protected tokens/cache, agency/restore binding, refresh/revocation, fresh approvals and full owner flows are not integrated. Recovery of pending intent after server/agent configuration or agency/epoch changes remains unproven. Widget smoke tests and command-line clients do not establish installed-device, authenticated cloud or UI design acceptance. The full alpha goal remains active.

Final source/evidence manifest: `docs/local/native-prototype-verification.json`. Independent probe: `docs/local/native-transport-independent-probes.json`. Machine-readable review: `docs/local/native-prototype-independent-review.json`. Raw local records are ignored rather than shipped as release artifacts.
