# E1 real identity-server protocol increment

2026-11-06. Implemented under the existing [E1 approval](E1_APPROVAL.md). This increment supplies a credential-free Keycloak profile and an executable, opt-in protocol reference driver against the real pinned server and the unchanged Polyloquy API. It does not enroll the real owner, expose a public service, or complete E1, Windows native acceptance, iPhone or Linux acceptance.

## Candidate policy

[`scripts/keycloak-profile.mjs`](../scripts/keycloak-profile.mjs) builds a dedicated realm, owner/API scope, confidential introspection client and unique public installation client. The realm requires TLS by default. Its browser flow uses Keycloak's achieved-assurance authenticators, with password followed by mandatory TOTP and minimum ACR2. It has no cookie/identity-provider/passwordless alternatives. Every authorization requires both factors; a refresh does not establish a new human authentication time.

S256 is mandatory, each Windows callback is registered exactly, and logout has its own exact callback. Shared/generic installation identifiers, remote/ambiguous callbacks, wildcard redirects and an attempt to use the master realm are rejected by the builder. This Windows callback builder deliberately does not supply an untested iOS registration.

Access tokens last five minutes; idle sessions last at most24 hours with a30-day absolute maximum. Refresh rotation has maximum reuse zero. Native clients have no password/implicit/service-account/device-code/CIBA/token-exchange grants and no optional offline scope. Public owner registration and email-based password reset are disabled. The backend still binds one exact owner subject plus the installation's authorized client and durable local grant; an owner scope alone never grants API authority.

The confidential API client has no interactive or service-account grant. Its generated secret is server-only and used for live introspection. Bootstrap administrator credentials are neither owner credentials nor native-client credentials. This profile is a configuration building block, not an unattended production provisioning/recovery system.

## Reproduce the isolated Windows check

Use Node24 with this repository's locked dependencies, PowerShell7.2 or later, and fresh, disposable copies of these official Windows ZIP packages. The helper verifies the exact archive digest before extraction or execution:

| Archive | SHA256 |
|---|---|
| [Temurin25.0.5+8 x64 JDK](https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5%2B8/OpenJDK25U-jdk_x64_windows_hotspot_25.0.5_8.zip) | `636bdc13dc649ddc7d5921c5c7d23cca6e44fd19d662b45cc9c02135a6c96c42` |
| [Keycloak26.8.2](https://github.com/keycloak/keycloak/releases/download/26.8.2/keycloak-26.8.2.zip) | `321ffee62ec28fab18fe885d8cd62cc814edce72a35cd062dc81b504c1a406b3` |

From the application root, run the helper with the actual archive paths:

```powershell
./scripts/start-keycloak-lab.ps1 -JavaArchive '<downloaded-JDK-ZIP>' -KeycloakArchive '<downloaded-Keycloak-ZIP>'
```

The helper refuses an occupied lab port, uses a new UUID directory under ignored `docs/local`, changes no installed Java or Visual Studio, and binds HTTP only to127.0.0.1:18181. It uses local cache and disposable H2/dev-file storage; no PostgreSQL or Linux claim follows from this check. It prints a credential **file path**, never its generated password. The newly created file has inheritance disabled and permits only the current Windows user and SYSTEM. Runtime output stays in that local directory. Process environment values are restored when the foreground helper exits. No administrator elevation, purchases, downloads, cleanup deletion or unrelated process termination occurs.

Wait for the runtime log to report listening, then use a second terminal:

```powershell
node --max-old-space-size=128 --v8-pool-size=1 --import tsx scripts/verify-keycloak.mjs --loopback-lab '<printed-bootstrap-JSON-path>'
```

The driver refuses nonloopback identity endpoints, checks the exact server version, creates one random disposable application realm, and deletes only that realm afterward with an authoritative404 readback. A temporary local master-realm test administrator performs fixture setup; its credential is never embedded in a native app. The driver keeps raw test-owner passwords, OTP seeds and tokens in memory, outside diagnostic artifacts. Keycloak necessarily persists credentials and sessions in its disposable H2 database; realm deletion is not forensic erasure. Reports contain selected policy/status values and source hashes, not login HTML, token bodies, passwords or OTP seeds. Stop this owned foreground test runtime after use; its raw local evidence is retained, not shipped in Git.

## Evidence and limits

The completed corrected run passed11/11 real-IdP scenarios: policy persistence; password/TOTP setup and signed PKCE/nonce/MFA claims; admission by the real Polyloquy boundary; refresh rotation/reuse; authorization-code reuse; mandatory S256/redirect/forbidden-grant rejection; requested ACR downgrade, invalid OTP and wrong verifier; concurrent refresh; a deliberately discarded refresh response; standard RP-initiated POST logout with a foreign redirect rejected and a live stream closed within five seconds; and client disable denying still-signed access tokens. Teardown deleted the newly created realm and verified absence. The final fresh Windows helper replay also passes11/11, runtime teardown and realm deletion/404 readback; standard logout closed its live stream in1035ms (required maximum5000ms). Its source hashes and helper startup/ACL receipts accompany the independent review.

The protocol reference uses HTTP forms, not a system browser, installed client or secure native token store. A matched state/nonce is a positive interoperability observation; rejection of malicious state/nonce by the product client remains unimplemented. The driver discarding a refresh response proves server replay behavior; it does not prove native serialization, atomic replacement, deletion or recovery. Configured24-hour/30-day limits are read back, not elapsed in real time. Actual access/session expiry, wrong real owner/client variants, owner bootstrap consumption/recovery, enrollment invitation handling and persistent IdP cleanup need further acceptance evidence.

The first driver attempts are retained as failed evidence. Enrollment diagnostics corrected a raw-secret/base32 mismatch and an incomplete disposable user profile. A later run used legacy Keycloak refresh-token logout and outlived its temporary administrator token, producing a final401 and failed cleanup. The fixture realm was subsequently deleted with404 confirmation. The corrected driver renews its local test-admin session before expiry, uses standard OIDC RP-initiated POST logout, rejects foreign logout redirects, and marks runtime or IdP cleanup failure as an overall failure. A fresh-helper replay then passed all11 protocol cases but its JVM failed native memory allocation before teardown could be confirmed; the driver correctly returned overallFAIL. That instance was recovered with a smaller JVM solely to delete the retained fixture realm, confirmed by404. The final fresh helper uses bounded192MB heap, serial GC, one processor and reduced JIT/stack allocations, releases extraction allocations before startup, and completes all11 cases plus teardown. The host also recorded a separate PowerShell startup/native-memory failure. These failures remain retained; the lower-footprint test configuration is not a production sizing recommendation. Intermediate receipts are not substituted for the corrected final run.

The existing96-test API component baseline, builds/typecheck and audit0 remain separate from these real-server checks. No backend source or dependency is modified by this increment. Native Windows still requires the approved Visual Studio repair to pass Windows administrator consent; iPhone and isolated Linux acceptance remain open. HTTPS/PostgreSQL installation, production secrets/ACLs, backup/restore and recovery are not established by a local H2 lab.

## Primary references

- [Pinned Keycloak authentication/step-up flow](https://github.com/keycloak/keycloak/blob/26.8.2/docs/documentation/server_admin/topics/authentication/flows.adoc) and [minimum ACR settings](https://github.com/keycloak/keycloak/blob/26.8.2/docs/documentation/server_admin/topics/clients/oidc/con-advanced-settings.adoc): default ACR alone is insufficient; use achieved assurance plus minimum ACR and backend validation.
- [Pinned POST logout implementation](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/protocol/oidc/endpoints/LogoutEndpoint.java) and [standard endpoints](https://www.keycloak.org/securing-apps/oidc-layers): RP-initiated logout is distinct from Keycloak's nonstandard legacy refresh-token logout. The reference sends ID-token hints in the POST body, not URL parameters.
- [Pinned TOTP form model](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/forms/login/freemarker/model/TotpBean.java): its hidden enrollment secret differs from the displayed base32 seed. The reference driver is checked against an RFC6238 vector; no custom OTP implementation is installed in the product client.
