# Unified native-client framework evaluation

Reviewed against official documentation on 2026-10-28. This is an architectural evaluation, not a native performance benchmark or an installed-app acceptance result. No client SDK or replacement UI is introduced in this increment.

## Recommendation

Use **Flutter as the leading candidate for a small Windows/iOS native-client spike**, with a framework-neutral JSON/synchronization contract to the preserved TypeScript server. Its first-party desktop/mobile target coverage fits one installed product without making mobile a secondary accessory. This recommendation is an inference from the documented platform model and Polyloquy's requirements; final selection waits for actual spike results. It does not authorize replacing the existing React admin interface.

| Candidate | Fit and reuse | Cost/risk to validate |
|---|---|---|
| Flutter | One Dart client application across Windows/macOS/Linux and iOS/Android; native compilation and platform integration. Reuses server APIs, product flows and design intent. | Adds Dart and a new UI layer; no direct reuse of React DOM components or TypeScript client logic. Verify text/input/accessibility, desktop windows, secure credential storage, networking/replay and native notifications on actual targets. |
| React Native, with mobile Expo tooling where compatible | Reuses TypeScript knowledge and native React UI patterns; mobile plus partner-maintained Windows/macOS targets. | Existing DOM/CSS is not native UI. Desktop is out-of-tree; Expo mobile modules cannot be assumed to work on desktop. Prove version/module compatibility and feature parity before commitment. |
| Tauri2 with bundled React assets | Strongest existing UI reuse; desktop/mobile binaries with Rust/Swift/Kotlin bridges and scoped capabilities. | UI renders in an OS WebView. A packaged remote-page shortcut or resized site would fail the user's requirement. Must demonstrate a real local application lifecycle, secure cache/credential boundary, native navigation/input, notifications and offline behavior. Native IPC/plugin permissions add a security surface to review. |

One product architecture does not require identical layouts. The same accounts, agency identities, conversations, task/control state, approvals, artifacts, projects and settings must be reachable from both platforms. Shared transport/schema/acceptance tests matter more than forcing every screen into identical pixels.

## Spike acceptance before selecting a framework

1. Build and install a Windows client and an iOS client against one separate mock agency server. Display the same agency/room/thread/run IDs and server revisions.
2. Create a discussion/task from either device, configure an agent, inspect execution, review an exact approval and open a shared artifact from both. Native mobile navigation must support the complete flow.
3. Close/suspend both apps during work; reopen and converge through replay without duplicate dispatch. Exercise network loss, stale snapshots, offline drafts and account/server switching.
4. Verify keyboard shortcuts/focus and screen-reader labels on desktop; safe areas, touch targets, virtual keyboard, app lifecycle and VoiceOver on iPhone. Preserve Observatory Dark without a complete redesign.
5. Keep device session credentials in appropriate OS-protected storage, and provider keys exclusively on the server. Test revocation/logout and scoped cache cleanup after the security design is approved.

The current Windows host cannot establish an iOS native build/device result. Flutter's local iOS toolchain requires macOS; signing/distribution needs separate setup. Do not purchase build services, developer memberships or hosting automatically. Until the spike runs, report native packaging, actual iPhone UX and cross-device secure access as unverified.

## Primary sources

- [Flutter platform integration](https://docs.flutter.dev/platform-integration) and [supported platforms](https://docs.flutter.dev/reference/supported-platforms): native compilation, desktop/mobile targets and platform tooling.
- [Flutter iOS setup](https://docs.flutter.dev/platform-integration/ios/setup): macOS/Xcode development path.
- [React Native out-of-tree platforms](https://reactnative.dev/docs/out-of-tree-platforms): partner Windows/macOS targets and community variants.
- [Expo development workflow](https://docs.expo.dev/workflow/overview/): development builds, native libraries and local/cloud tooling. Expo tooling and paid hosted services are distinct.
- [Tauri overview](https://v2.tauri.app/start/) and [security model](https://v2.tauri.app/security/): system WebView, native bridges and IPC capability boundaries.

The Hermes deployment analogy informs server/device separation only. Polyloquy's built-in communications and complete installed clients are its own product requirement; no copied Hermes runtime or messaging-platform dependency is proposed.
