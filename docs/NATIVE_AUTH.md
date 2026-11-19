# Native authentication component

This is an E1 implementation increment for the shared Flutter source. It connects the client UI to authenticated agency snapshots, requests and event streams, with explicit browser sign-in, deliberate session restore and local sign-out. It does not accept the installed Windows/iPhone application, production authentication, complete owner capabilities, encrypted persistent offline cache or Linux deployment. The approved design and its separate operational gates remain in `ALPHA_SECURITY_DESIGN.md` and `E1_APPROVAL.md`.

## Trusted initial setup

An operator must already have created the owner binding, constrained per-installation Keycloak public client and corresponding active local device grant through the approved trusted administration path. This increment exports an existing grant; it does not implement invitation-based enrollment, create clients, consume bootstrap authority, recover the owner or activate remote networking.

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

## Session ownership and uncertainty

The Windows backend uses a fixed per-user generic Credential Manager item through pinned `win32`/`ffi`; a retained byte-range file lease excludes competing processes. The lease path comes from Windows' LocalAppData known-folder API. The iOS source uses one fixed nonsynchronizing, device-only-when-unlocked Keychain item and a native ownership lease. Its Swift/plugin/Keychain behavior has not been built or exercised on an Apple device. There is no file/preferences fallback.

Only the bounded public binding and opaque refresh token persist. Access and ID tokens remain in memory. The entire UTF-8 record must fit 2,560 bytes; oversized bindings/tokens fail closed. Practical pinned Keycloak token-size compatibility and native power-loss durability require additional evidence. API write/readback is an observation, not proof of atomic persistence under power loss.

Before a refresh, the client replaces the record with a token-free `rotating` marker and reads it back, then permits one token POST. A complete newly rotated response and fresh agency-binding check must succeed before the replacement record is written/read back and authority becomes visible. An interrupted operation, lost response, failed persistence, missing/reused refresh token or invalid identity requires interactive login. A stored pending marker is never retried. Library storage is empty memory; automatic expiry/refresh listeners, userinfo and token hints are disabled. Only the owning session operation may refresh.

**Resume saved agency** is an explicit marked refresh, without a browser when valid. Startup does not read credentials automatically. Ordinary application closure preserves an active protected refresh record; local sign-out clears access authority, model data, drafts and pending intent, then attempts protected-record deletion and remote local-grant revocation. A failed deletion remains visible and attempts a token-free tombstone. Unconfirmed remote revocation is disclosed, requiring another owner device/operator. No offline authority change is queued.

Successful `/api/session/logout` revokes this installation's local agency grant. The separately documented Keycloak retirement adapter remains disabled in production wiring, so this UI result does not prove IdP client/session cleanup. Re-enrollment needs a new registration; never reactivate the revoked one.

Every normal request/event carries bearer and agency/epoch/workspace headers, with captured connection identity checked before sending and before delivering asynchronous results. A 401 or recognized binding conflict clears the session namespace and stops reconnect. Uncertain ordinary commands retain their original idempotency keys for explicit retry only. The source still restricts execution controls to verified mocks and lacks full owner-flow parity.

## Verification boundary

Separate serial Flutter component files cover pairing, refresh/storage/lifecycle, transport, widgets, pinned-library signed OIDC over actual local HTTP and an independent Node/SQLite API process. An injected synthetic IdP and browser launcher are not actual Keycloak or system-browser acceptance. Mock Keychain channel tests do not execute Swift or Keychain. Synthetic Windows Credential Manager tests use separate random test items and remove them; no real owner item is accessed.

The independent review and final receipts are recorded separately in `NATIVE_AUTH_REVIEW.md` after candidate freeze. Earlier failed analysis, fixture, package-resolution and process-cleanup attempts remain local negative evidence. The administrator repair helper is `scripts/repair-windows-toolchain.ps1`; the owner's intent to run it is not a successful repair. Windows C++ build/install/browser, iPhone signing/Keychain/callback, Linux deployment/recovery, production TLS/owner enrollment/recovery, persistent encrypted cache and full owner capabilities remain open until tested directly.
