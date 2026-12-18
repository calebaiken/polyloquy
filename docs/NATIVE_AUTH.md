# Native authentication component

The [opt-in Windows test](POSTGRES_IDENTITY_LAB.md#native-windows-sign-in-over-loopback-https) replaces the browser launch callback with an automated form driver. Discovery, PKCE, the loopback callback, token validation, Credential Manager and the encrypted cache use the shared implementation. Trust is local to the test processes. See [the observed results](ALPHA_PROGRESS.md#windows-native-session-with-keycloak-over-https-2026-12-15) for the distinction between session recreation and an installed application relaunch.

The shared Flutter client connects to authenticated agency snapshots, requests and event streams. It supports explicit browser sign-in, deliberate session restore, local sign-out, and encrypted saved discussion readings and drafts for conversations and Inbox messages. Installed Windows and iPhone authentication, complete owner capabilities and Linux deployment still require their acceptance runs. The approved design and operating requirements are in `ALPHA_SECURITY_DESIGN.md` and `E1_APPROVAL.md`.

In **Activity**, open **Actions and artifacts** for the current discussion or **Open discussion and review** for another discussion in the workspace. The [Activity list](../clients/polyloquy/README.md#finding-run-details) uses workspace summaries. Only a fresh discussion read can supply a newly selected discussion’s actions and artifacts. Review the exact arguments before approving or denying a pending tool action. The review closes if the app goes inactive or the live action changes. If a response is uncertain, the client refreshes the run. A remaining action needs a new review and decision. Text artifacts open in the same live run view.

## Trusted initial setup

Use this path for an installation that already has an active grant. An operator must first create the owner binding and the constrained per-installation Keycloak public client through the trusted administration path.

On the agency host, create a local JSON input containing only these four fields:

```json
{
  "origin": "https://agency.example.invalid",
  "deviceId": "11111111-1111-4111-8111-111111111111",
  "platform": "windows",
  "redirectUri": "http://127.0.0.1:48637/callback"
}
```

Use a distinct active grant/client per installation. The exact Windows callback port/path must already be registered on that client and available locally. For iPhone, use platform `ios` and exactly `app.polyloquy:/callback`; signing, callback association and actual device behavior remain unverified. Example addresses and IDs above confer no authority.

From the application root, with `FORUM_DATA_DIR` pointing to the intended agency data directory, run:

```text
node scripts/export-native-setup.mjs native-setup-input.json
```

The helper opens a read-only, consistent SQLite snapshot, requires the current schema and active current-epoch grant, and derives owner/agency/account/workspace/issuer/client identifiers from that database. It performs no migration or grant mutation. SQLite may maintain auxiliary WAL metadata during reads. Its output is a bounded public setup record, containing no bearer, refresh, introspection or provider secret. Deliver it through a trusted operator channel and paste it into the app's **Private agency setup** field. Configuration authenticity matters: the app trusts the selected agency origin and exact issuer/owner tuple, rather than discovering identity from a token. Production setup accepts HTTPS agency/issuer URLs only. Test-only HTTP injection exists in isolated fixture constructors, without a CLI/environment/configuration switch.

### Check the private HTTPS endpoints before sign-in

On the client machine, save the public setup record supplied by the operator as `setup.json`. From the repository root, run the following with Node 24 in the Windows profile that will use the app.

```text
node --use-system-ca scripts/check-private-https.mjs setup.json
```

The command makes three credential-free HTTPS GET requests. An agency running in OIDC mode should record one ordinary anonymous denial. The next two requests check the configured issuer’s discovery document and public signing keys. The command applies normal hostname validation and includes the profile’s system CA trust. It follows no redirects and has a 15-second network deadline. Its one-line JSON result identifies the stage and omits setup values and response bodies. [Node certificate trust](https://nodejs.org/api/cli.html#--use-system-ca) · [Keycloak endpoints](https://www.keycloak.org/securing-apps/oidc-layers)

| Result stage | What to check |
| --- | --- |
| `environment` | Use the command above in a shell with standard Node and TLS settings. Extra CA files, TLS verification overrides and debug or preload options can change what the check observes. |
| `input` | Use the exported native setup JSON, including the exact platform and registered callback. |
| `agency` | Check certificate trust, hostname, routing and OIDC mode. The agency must return its authentication-required JSON with HTTP 401 at `/api/session`. |
| `discovery` | Check issuer TLS, routing, the exact realm and endpoint URLs, and advertised S256 and RS256 support. |
| `jwks` | Check the realm’s signing-key endpoint, its certificate, and its public RSA signing keys. |
| `complete` | The anonymous agency response and public issuer metadata passed. Continue with browser sign-in to test the actual installation grant, owner identity, MFA and session binding. |

A failed network stage can also report `certificate`, `connection` or `timeout`. Inspect the named stage’s certificate and hostname, network reachability, or service availability respectively. A stage failure without a transport reason can indicate an unexpected HTTP response or metadata that disagrees with the setup.

Choose **Sign in with browser**. The client requires authorization code with S256, state/nonce, exact callback, fixed issuer/endpoints, RS256, the exact owner and installation, API audience and MFA assurance. It verifies the authenticated agency session's agency/epoch/account/workspace binding before storing an active session. Provider keys and confidential server introspection credentials stay on the server.

## Enroll a new installation

This path requires the opt-in server enrollment adapters and a ready invitation from an enrolled owner. See [owner enrollment](E1_ENROLLMENT_HTTP.md). Ordinary server startup still leaves provider registration administration disabled.

### From an enrolled owner client

1. On a signed-in installation, open **Manage installations** and select **Invite installation**. The option requires a verified current installation. Name the new device, choose Windows or iPhone and check the callback under **Review invitation**. Confirm only for an installation you control. The server requires recent owner MFA. Reverification never repeats a command.
2. Choose **Create invitation**. A reservation lasts ten minutes from creation. If the response is lost, use **Retry same request** while the panel remains open. Closing the panel discards the request key. Avoid starting a second reservation while the first is unresolved.
3. Privately transfer the selectable public setup and enrollment ID to the new installation. Verify the agency address on both devices. If you switch apps before requesting the ticket, reopen the installation list, select **Invite installation** and then **Resume invitation**. Only an idle, unexpired reservation eligible for delivery can be paused. The client keeps that public record in memory and checks the session, device and server record again before use.
4. When the receiving device is ready, choose **Prepare ticket** and **Show ticket once**. Enter the characters directly on that device in order without spaces. The client hides them after at most one minute, on expiry or on losing focus. The visual display does not send the characters to the clipboard or to a screen reader. It cannot prevent photography or screen capture. Avoid sharing the screen. Use the operator-assisted process below if visual entry is inaccessible.
5. Use **Refresh status** or **Find by enrollment ID** to check the outcome. ID lookup cannot issue a ticket. After a lost or ambiguous delivery, retire the unused reservation with **Retire invitation** and **Confirm retirement** before replacing it. If already claimed, manage the new installation in the directory instead.

### Operator-assisted setup

On the agency host, pass the same export command a JSON file containing the trusted agency origin and the ready enrollment ID.

```json
{"origin":"https://agency.example.invalid","enrollmentId":"77777777-7777-4777-8777-777777777777"}
```

The exporter reads the platform, callback and client ID from that reservation. It checks the inviter's active grant, the current agency binding and the reservation's expiry. Transfer the resulting public setup through a trusted channel. Deliver the single-use ticket separately using the owner's delivery endpoint.

### On the receiving device

On the new installation, paste the setup into **Private agency setup**, choose **Use enrollment invitation**, and enter the enrollment ID. On Windows, select **Enter single-use ticket** to open the Windows password dialog. Enter the 43-character ticket and choose **Continue**. To change it, choose **Replace single-use ticket** and enter the replacement in the empty dialog. Canceling a replacement clears the previously entered ticket. In the shared iOS form, enter the exact 43-character ticket in the masked field. An edit longer than 44 UTF-16 units clears that field, and enrollment checks the exact length and format when submitted.

Choose **Enroll with browser** to begin enrollment and complete owner authentication in the system browser. The app sends one claim to the trusted agency, verifies its receipt against an ordinary authenticated device session, then saves the refresh token to protected storage. The ticket stays in memory during the attempt.

If the connection is lost after submission and before response headers arrive, the app checks the ordinary session once. That check establishes whether the installation currently has access. Ticket consumption can be confirmed through the owner's enrollment status. When the app cannot confirm the session, use **Sign in with browser** with the same setup to check access again. An expired or retired invitation requires operator attention.

## Session ownership and uncertainty

The Windows backend uses a fixed per-user generic Credential Manager item through pinned `win32`/`ffi`; a retained byte-range file lease excludes competing processes. The lease path comes from Windows' LocalAppData known-folder API. The iOS source uses one fixed nonsynchronizing, device-only-when-unlocked Keychain item and a native ownership lease. Its Swift/plugin/Keychain behavior has not been built or exercised on an Apple device. There is no file/preferences fallback.

Only the bounded public binding and opaque refresh token persist. Access and ID tokens remain in memory. The entire UTF-8 record must fit 2,560 bytes; oversized bindings/tokens fail closed. Practical pinned Keycloak token-size compatibility and native power-loss durability require additional evidence. API write/readback is an observation, not proof of atomic persistence under power loss.

Before a refresh, the client replaces the record with a token-free `rotating` marker and reads it back, then permits one token POST. A complete newly rotated response and fresh agency-binding check must succeed before the replacement record is written/read back and authority becomes visible. An interrupted operation, lost response, failed persistence, missing/reused refresh token or invalid identity requires interactive login. A stored pending marker is never retried. Library storage is empty memory; automatic expiry/refresh listeners, userinfo and token hints are disabled. Only the owning session operation may refresh.

**Resume saved agency** is an explicit marked refresh, without a browser when valid. Startup does not read credentials automatically. Ordinary application closure preserves an active protected refresh record; local sign-out clears access authority, model data, drafts and pending intent, then attempts protected-record deletion and remote local-grant revocation. A failed deletion remains visible and attempts a token-free tombstone. Unconfirmed remote revocation is disclosed, requiring another owner device/operator. No offline authority change is queued.

### Refusal while resuming

The shared client disables both discussion and Inbox retries while it revalidates the selected discussion. A session refusal drops local authority and clears the live model immediately. As of 0.1.25 the client also tracks sign-out until protected storage cleanup and any requested revocation check settle. A concurrent refusal joins that operation. Sign-in stays unavailable during cleanup, even after the identity driver has closed.

Idle means the operation has finished. Check the cleanup warning and the remote result separately. A refused deletion still produces a warning and a failed remote confirmation still requires owner follow-up. [The suspension regression](ALPHA_PROGRESS.md#session-cleanup-after-resume-2026-12-18) holds the server response and file deletion open in separate tests.

### Saved discussions

In Connection settings, choose **Open saved discussions** before connecting. This opens a read-only copy dated by its last successful discussion read. An unlocked device and a previously verified active local pairing are required. The view closes when the app leaves the foreground. Use **Resume saved agency** separately to reconnect. A verified read of the same room and discussion restores any saved unsent conversation draft, ready for review.

The cache holds up to eight recently verified discussions for up to seven days from their last verified reads. Each entry contains bounded message display data, conversation and Inbox drafts and, when needed, one unconfirmed mock run and one unconfirmed delivery. The encrypted file holds at most 512 KiB of encoded content. It carries no approval decisions, tokens, event cursors or action permissions. It uses AES-256-GCM with a separate key in Windows Credential Manager or the iPhone Keychain for its full pairing. [Pointy Castle AES-GCM API](https://pub.dev/documentation/pointycastle/latest/impl.block_cipher.modes.gcm/GCMBlockCipher-class.html)

Since 0.1.19, before sending a mock run the client flushes the original prompt, ordered profile IDs and versions, model IDs, labels, mode and retry key to that same encrypted file. The normal draft excludes that submitted text. The offline reader removes the retry record from its view. After **Resume saved agency**, open the original workspace and discussion. Only a successful read of that exact scope makes **Retry original request** available. A different unsent draft remains separate. The owner must explicitly choose retry. If the original reached the agency, the server returns the existing run. If it never arrived, the retry can start it.

An Inbox draft saves text, message kind and ordered recipients. Before sending, the app saves the delivery key and the exact command. A forwarded response includes its source identifiers and digest. A pending delivery can coexist with a different draft and an unresolved run. The offline reader omits the Inbox data. After a fresh read of the original discussion, choose **Retry delivery** to check an uncertain delivery with the agency. A retry can deliver the message if it never arrived. It cannot activate work, restore a control action or grant approval.

Each discussion with an unresolved run or delivery retains one of the eight slots. Resolve an earlier submission before starting another when all eight are occupied. Other discussions can still be read online. A later edit in a discussion without a free slot is memory-only. A failed cache write blocks sending. If the cache cannot be read, reconnect before sending to avoid overwriting older requests. Confirmed withdrawal of access or sign-out retires the relevant saved data. Retention is measured from each verified discussion read. Physical erasure and remote removal from an offline device are outside the cache guarantee.

Resolve older submissions before downgrading. The client reads earlier seven-field discussions and eight-field entries with a pending run. When an entry contains Inbox data, it adds a ninth field and uses a null run field if necessary. Clients through 0.1.20 cannot read that format. A key that was never written before an older client exited cannot be recovered.

Successful `/api/session/logout` revokes this installation's local agency grant. The separately documented Keycloak retirement adapter remains disabled in production wiring, so this UI result does not prove IdP client/session cleanup. Re-enrollment needs a new registration; never reactivate the revoked one.

The cache reserves each retained discussion's draft and metadata first. The remaining bytes hold the newest messages in each discussion, starting with the most recently verified discussion. Long conversations can have a shorter offline history. If the drafts and metadata alone exceed the byte limit, the client reports a save failure and keeps the last readable file. An unsaved edit may then be lost on exit. A confirmed withdrawal of access still takes priority over retaining drafts.

[Windows process verification](../packaging/windows/README.md#protected-draft-recovery-in-flutter-processes) exercises the lease, encrypted storage, lost receipts and confirmed device revocation with disposable credentials.

On Windows, sign-out first removes the offline key and checks that it is gone. If another reader temporarily denies deletion of the encrypted file or its staging file, the source client retries only Windows sharing error 32 after 20, 40, 80 and 160 ms. It checks the directory and file type again before each attempt. A persistent lock, an unexpected file type or a key removal failure still produces a cleanup warning. Close any reader and retry sign-out. This change follows the 0.1.23 installer.

### Managing a second installation

From signed-in connection settings, **Manage installations** reads the authenticated session and its device list. The owner can inspect the full ID, label and grant state of each installation. To retire a peer, select **Revoke** and confirm its full ID. The current installation uses the separate sign-out action.

**Revoked** means the installation has lost agency access. The revocation response can report identity-provider cleanup as pending. After a list refresh, the row shows the latest cleanup status the agency has recorded.

| Cleanup shown on a revoked installation | What it means |
| --- | --- |
| Pending | The agency has recorded unfinished identity-provider cleanup. Check the list again for progress. |
| Blocked | Automatic cleanup has stopped. Contact your agency operator with the full device ID so they can investigate. |
| Complete | The agency recorded that identity-provider cleanup finished. |
| No cleanup status | Older records may report only the local revocation. Provider cleanup is unknown. |

Version 0.1.2 also displayed a blocked cleanup job as pending. The 0.1.3 client identifies blocked jobs on refresh. The operator can inspect the recorded cause and follow the [device cleanup procedure](DEVICE_CLEANUP.md).

If the server requires recent MFA, choose **Verify owner MFA**. The client opens the existing system-browser login with the current installation's verified pairing. After sign-in the owner opens the list and confirms a new selection. If a write loses its response, refresh the list to find out whether the server applied it.

On Windows, commit `03e43293f7c757699338c2babd9b8da45840e220` passed all 79 Flutter tests. Twelve focused tests covered the device list, confirmation, MFA, cancellation, enrollment and secure-storage flows. In an independent Dart and Fastify/SQLite check, a synthetic signed owner received HTTP 403 for stale MFA, then HTTP 200 on confirmed revocation with recent MFA. The acting installation retained access and the revoked peer received HTTP 401. The database contained one attributed revocation event, with provider cleanup pending. These checks used isolated loopback services and synthetic identity data. Installed private-HTTPS sign-in and physical iPhone acceptance remain open.

Every normal request/event carries bearer and agency/epoch/workspace headers, with captured connection identity checked before sending and before delivering asynchronous results. A 401 or recognized binding conflict clears the session namespace and stops reconnect. Uncertain ordinary commands retain their original idempotency keys for explicit retry only. The source still restricts execution controls to verified mocks and lacks full owner-flow parity.

### Windows sign-out readback

The Windows client checks the session entry and offline key under the existing exclusive lease. In cold Flutter processes, a failed credential read sometimes arrived with last-error code zero immediately after deletion. The client repeats only this inconclusive read, once. A successful read still means the entry exists. Only a failed read reporting `ERROR_NOT_FOUND` confirms absence. Access denial, another inconclusive response or any other error keeps cleanup unconfirmed. The retry never repeats a write, deletion, remote logout or model request. See Microsoft's [CredReadW return values](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw) and [GetLastError timing](https://learn.microsoft.com/en-us/windows/win32/api/errhandlingapi/nf-errhandlingapi-getlasterror).

To reproduce the storage check, resolve the locked Flutter packages under `clients/polyloquy` and run the following from the repository root on Windows x64 with `FLUTTER_ROOT` set to the matching SDK. Use a per-user temporary directory, a clean Node environment and a Windows account with Credential Manager access.

```powershell
node scripts/verify-windows-retirement.mjs 20
if ($LASTEXITCODE) { throw 'Windows sign-out verification failed' }
```

The runner confirms a vacant random test slot before the first round. Separate Flutter engines sign in, restore and rotate the session, restore and sign out, and verify empty storage. Each successful round uses four processes. A fallback cleanup preserves a failure result. The check uses the Windows store and encrypted draft file with synthetic identity and service responses. Use the [restart rehearsal](POSTGRES_IDENTITY_LAB.md#retrying-after-replacing-the-agency-process) for the combined Keycloak, PostgreSQL and agency test.

## Verification boundary

Separate serial Flutter component files cover pairing, refresh/storage/lifecycle, transport, widgets, pinned-library signed OIDC over actual local HTTP and an independent Node/SQLite API process. An injected synthetic IdP and browser launcher are not actual Keycloak or system-browser acceptance. Mock Keychain channel tests do not execute Swift or Keychain. Synthetic Windows Credential Manager tests use separate random test items and remove them; no real owner item is accessed.

The unsigned Windows 0.1.1 MSI passed fresh install, upgrade from 0.1.0, Start menu launch and uninstall. The enrollment form and the Windows credential store have separate checks. [Enrollment evidence](NATIVE_ENROLLMENT_REVIEW.md) and [installer evidence](../packaging/windows/README.md).

To test the installed sign-in, use a disposable standard Windows profile and a privately reachable HTTPS endpoint already trusted by both the application and the system browser. The agency origin and the Keycloak realm may share one hostname. Register the exact loopback callback for this installation and use a dedicated owner fixture. The installed client writes a sign-in marker to its fixed per-user credential slot before discovery. Complete MFA in the browser, verify agency access, close the client, reopen it with **Resume saved agency**, then revoke that device from another enrolled installation using the authenticated device-revocation endpoint. Confirm that the revoked client loses server access. The installed flow, physical iPhone Keychain, Linux recovery and owner recovery still require execution.
