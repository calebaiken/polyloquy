# Polyloquy shared client source

This shared Flutter client connects Windows and iOS to the same private Polyloquy agency. It includes trusted HTTPS setup, system-browser OIDC, protected refresh storage, explicit restore, authenticated requests and events, and sign-out. The separate development preview accepts explicit HTTP loopback only. Execution controls are limited to explicitly selected mock agents. See the [native authentication guide](../../docs/NATIVE_AUTH.md) for trusted operator setup.

In a signed-in session, open connection settings and choose **Manage installations**. Find the installation by label and full device ID. **Revoke** shows that installation again for confirmation. Once the agency confirms revocation, that installation loses agency access immediately. Its row shows **Revoked** while identity-provider cleanup proceeds. If cleanup is blocked, contact your agency operator with the full device ID. If the server requires recent MFA, choose **Verify owner MFA** to sign in again with the same installation, then reopen the list and select the device. If a connection drops before confirmation arrives, choose **Refresh list** to check the device's status before deciding whether to try again. Use **Sign out** to retire the current installation.

The client never owns a scheduler or provider key. It reads authoritative scoped snapshots, treats durable room events as invalidation signals, and submits work only after an explicit action. New submissions and run controls are restricted to verified mock models. The protected client saves the original target, prompt, command key and ordered mock plan before sending. Up to eight discussions can retain one unresolved request each. The separate development preview keeps up to twenty requests in memory. Navigation and reconnection never auto-submit drafts.

**Open saved discussions** reads encrypted copies from a verified local pairing. Conversation and Inbox drafts return after a fresh authorized read of the matching discussion. Local logout and verified loss of access retire saved data. Development drafts stay in memory. [Offline storage and retirement](../../docs/NATIVE_AUTH.md#saved-discussions)

While the app is offline, use the workspace and discussion pickers to return to a recent reading. Cached discussions show a stale-state message. Unvisited or evicted discussions require a connection. A fresh agency snapshot enables sending again. If a run submission remains uncertain, **Retry original request** uses the same request key and only clears the pending submission after the agency confirms the matching run.

In **Inbox**, **Retry delivery** resends the original note or work request with its original recipient order and key. Reopening the discussion never performs a retry. Sending a work request leaves it in each recipient’s inbox. Starting work requires a separate activation. If protected storage fails, the client blocks the new delivery. Review unresolved requests before downgrading.

## Server compatibility

For 0.1.18 or later, update the agency server and its HTTPS proxy first. The app requests the `native-v1` view for the selected discussion and keeps the room activity list available. Reads up to 4 MiB use one response. Larger reads use up to four 4 MiB byte ranges. The client checks the complete SHA-256 digest before showing messages, reports or pending actions. A write during the transfer invalidates the partial copy. No submission is retried.

If the discussion exceeds 16 MiB including metadata, choose a smaller discussion. A server or proxy that ignores ranges still has the original 4 MiB client limit. Older servers that ignore the view may also include the entire room.

## Starting a discussion

Select a workspace and discussion. Enter the prompt in **Message draft**. Send it to one enabled mock agent or open **Group discussion** and choose two to eight profiles in the order you want them to participate. Check the model, version and call limit before starting. Agents may share a model and retain distinct identities.

| Mode | Work scheduled for N selected agents | Maximum mock calls |
| --- | --- | --- |
| Single agent | One independent reply | 1 |
| Panel | Independent replies | N |
| Roundtable | Two rounds with prior contributions available in round two | 2N |
| Debate | Two rounds of alternating positions and a final verdict from the last agent | 2N + 1 |
| Delegation | The first agent plans and synthesizes. Other agents handle one level of work. | N + 1 |

Every mode has zero automatic retries. Existing approval, concurrency and spending limits still apply. A tool continuation can consume a call and exhaust the limit. Review run status in **Activity**. The conversation labels saved agents with the name and version used during execution. A later profile rename leaves that history intact.

Update the server before the client. Starting a discussion requires the server's `mockRunPreconditions` capability. A stale selection leaves the draft available for another review. A lost response instead keeps the original request key, ordered roster, mode and limits for explicit retry, even after restarting a protected 0.1.19 client. Reconnect and reopen the same discussion. Review the earlier request separately from any new draft. If the first attempt never reached the server, retry can start work.

## Finding run details

In **Activity**, search the selected workspace by discussion title, participant name at execution time, or run ID. **Waiting for approval** counts runs in that state. A run can contain several actions. The newest 25 matches appear first. **Show older runs** expands the results.

Choose **Open discussion and review** to select the run’s discussion and fetch its current details. **Actions and artifacts** opens a run in the current discussion. Your drafts stay with their own discussions. Opening either view sends no decision. Inspect each requested action separately before deciding. If the connection drops during a switch, reconnect and open the review again.

## Using the native inbox

On an updated server, the first 25 entries are the most recent. **Older messages** keeps the current history position even as new deliveries arrive. Choose **Latest messages** to return to the live page. Earlier servers retain the original first/next page controls.

Select a workspace and discussion, then open **Inbox**. Use the mailbox selector to read the owner's or an agent's incoming and outgoing messages. Choose **New message**, select the recipients and deliver a note or work request. Delivery records the message on the server. To run the work, open the addressed work request, choose **Activate work**, review the recipient and confirm **Start mock run**.

To hand off a completed agent response, choose **Forward saved response** in the composer. Select the original response in the current discussion and review the exact excerpt before sending it to the chosen agents. Delivery records the source agent and message. An addressed work request still needs explicit activation, and its result goes to the source agent's inbox.

The agency keeps running after its clients close. Responses to messages written by the owner go to the owner's inbox. **Open discussion** returns to the associated conversation. Message details include the task, execution and result identifiers when available. If the app loses the delivery response, **Retry delivery** uses the original recipients, content and request key. When a forwarding retry becomes unavailable, **Clear local retry** clears that client action. An accepted delivery remains in Outbox.

## Local component checks

The tested SDK is Flutter3.47.8 / Dart3.13.7, Flutter revision737ba8f885dc774b53b442759999a312c9461e4e. Use this checkout's locked dependencies and build the TypeScript backend before the interoperability case. From this folder:

```text
flutter pub get
flutter analyze --no-pub
flutter test --no-pub test/agency_api_test.dart --concurrency=1 --reporter=expanded
flutter test --no-pub test/agency_model_test.dart --concurrency=1 --reporter=expanded
flutter test --no-pub test/widget_test.dart --concurrency=1 --reporter=expanded
flutter test --no-pub test/agency_inbox_test.dart test/agent_inbox_view_test.dart test/inbox_interop_test.dart --concurrency=1 --reporter=expanded
```

Run the files sequentially as separate processes on this memory-constrained Windows host. The previous mock-client review passed fourteen cases: eight transport/API cases, four uncertain-command/controller cases, and two390/1280 widget layouts. The authentication increment adds `keychain_channel`, `native_auth_widget`, `native_session`, `native_lifecycle`, `secure_transport`, `pairing_security` and `native_oidc` test files. Build the retained TypeScript backend before interoperability tests. Exact frozen results and independent acceptance belong to the component review; passing tests do not establish actual native-device acceptance. An earlier combined run crashed because native memory/thread allocation failed. That failure remains recorded separately; separate processes do not establish production resource reliability.

The transport cases include quiet/immediate SSE cancellation, whole-connection closure while opening, active/paused stream closure, and an oversized line without a newline. A dedicated per-stream HTTP client is aborted before waiting for cancellation, with an explicit cancellation signal raced against opening/headers and late opening results aborted. Whole-connection closure copies/clears its tracked connections before invoking callbacks and signals pending openings too. Ordinary API requests remain usable when one stream is canceled. Incoming event bytes are bounded before line decoding, including unterminated lines. A focused actual HTTP probe changed from exceeding2000ms to cancellation in6ms. The original controller test's30-second hang is no longer observed.

Separate review found and drove fixes for a stale agent target after navigation, a connection-set mutation during close, and opening cancellation. Regressions now cover two agents/discussions with uncertain responses, edited drafts, same-origin reconnect, twenty unresolved requests, pending retention through draft eviction, and refusal of live/malformed run controls. Earlier failed stress/close checks remain local evidence. A direct probe also established that the test server must disable HTTP output buffering to flush a first live event; correcting that fixture retains the event-arrival precondition for paused/active-close tests. See the component review in `../../docs/NATIVE_PROTOTYPE_REVIEW.md` for exact artifacts, independence and remaining gates.

The interoperability case launches its own independent Node/SQLite process in temporary storage, uses two Dart clients, closes both while authorized mock work finishes, reconnects to the same authoritative state, and verifies an explicit retry does not cause a second invocation. Those are command-line clients on one Windows machine, not installed Windows/iPhone applications or an authenticated cross-device cloud test.

For a Windows check with two independent Flutter engines, follow [the shared queue exercise](../../scripts/linux-rehearsal/STACK.md#verify-the-shared-flutter-client-on-windows). It covers a lost inbox confirmation, manual retry, newer drafts, a service outage, encrypted cold reads and live event recovery against a compiled test agency. The test uses synthetic grants and temporary keys.

## Platform and security gates

The repaired Windows C++ toolchain built the 0.1.3 installation-management client. Its unsigned MSI passed standard-user installation, Start menu launch, upgrade from 0.1.2 and uninstall. The installer guide records each subsequently verified version. Installed system-browser authentication against trusted private HTTPS, signed iPhone acceptance, full owner capabilities and isolated Linux deployment and recovery remain open. [Windows installer verification](../../packaging/windows/README.md)

The approved E1 backend and real Keycloak protocol checks are documented separately in `../../docs/E1_BOUNDARY.md` and `../../docs/KEYCLOAK_PROTOCOL.md`. The native authentication component integrates their agency/session contract; historical Keycloak backend tests do not prove native interoperability. Its signed local-HTTP IdP fixture exercises the actual pinned OIDC library, and its Node/SQLite fixture retains production API validation. Actual Keycloak native-library/browser acceptance remains open. Keep the visible acceptance limits and separate loopback-only preview. Never use a security-bound database in an unauthenticated development server or weaken the backend to make this client connect.
