# Disposable Windows owner-recovery rehearsal

The recovery verifier exercises two operations in the approved single-owner model. The stopped Polyloquy operator revokes installation grants and rotates the agency epoch on a new SQLite backup. A temporary Keycloak administrator created offline revokes the bound owner’s provider sessions and is then retired. The verifier records case results only after it observes their effects.

The opt-in verifier requires both `--bootstrap-retirement` and `--recover-owner-sessions`. The established native Flutter probe, backend build receipt and three provider archives retain their existing pins and resource checks. The separately built operator requires `--recovery-operator-root`, `--recovery-operator-receipt` and `--recovery-operator-sha256`. The operator receipt checks its own source, compiled code and dependencies before executing the recovery command and again at run end.

### Evidence from a complete run

1. Two real SDK sign-ins using the disposable owner’s password and OTP bracket the retirement of the original bootstrap administrator. The observer counts both durable user sessions and client sessions before maintenance.
2. The fixture closes its agency and form bridge. SQLite backs up the original agency under the store’s exclusive lock. The stopped operator fences the backup. A separate read-only connection verifies the protected audit event, owner subject, issuer, account, workspace, rotated epoch and absence of live installations or invitations.
3. The owned Keycloak process stops while its private PostgreSQL cluster stays available. The offline command requires an empty master realm, zero master sessions, no other database connections, the original owner and factors, and fresh OS process and listener bindings. It creates a distinct temporary administrator under that private launcher. Keycloak restarts on the same loopback binding.
4. The fixture verifies that the temporary administrator’s signed ID token binds the precise access token used for the administrative operation. One logout must take the previously observed user and client sessions to zero. The Windows SDK then tries its pre-recovery refresh credential once. A refusal on the provider’s token endpoint and absence of client admission are both required.
5. The observer checks that retiring the temporary administrator leaves zero master users and sessions. A separate credential metadata query counts the original OTP and any other OTP held by the same owner. It reads no credential value.

The reported case `OWNER-RECOVERY-AUTHORITY-RETIRED` explicitly records `replacementFactorMfa: NOT_REHEARSED`. This mode retains the original factor. Acceptance of lost-factor recovery still requires the claimant to enroll a distinct authenticator and complete a new MFA sign-in for the same owner. The administrator must never receive the replacement seed. The live provider result, native device acceptance, and publication of an operator runbook each need their own evidence.

### Interrupted runs

While the launcher awaits a PostgreSQL or Keycloak startup permit, the verifier can sample capacity again after a low reading. It issues a permit only on a fresh reading that meets every existing floor. Each sample must fit the original ten-second permit lifetime and the phase and total startup deadlines. A changed journal, wrapper exit or cancellation ends the request. The additive v16 preparation script takes the independently verified local v15 freeze and refusal-summary hashes as inputs. Its `--check-only` mode calculates the overlay without writing files or starting a provider.

Private journals record intent before an administrative write. A repeated session-revocation phase can confirm independent zero counts after an interrupted response. Positive remaining rows produce an unresolved outcome and prevent a second logout request. An existing agency lock, partially copied destination, unexpected owner, another administrator, mismatched recovery epoch, unexpected factor, resource refusal or unverifiable process binding prevents a passing result. Process shutdown, local credential-target readback and source drift are recorded separately.

Keycloak documents the offline temporary-administrator operation, the stopped-node requirement and temporary-account retirement. Its versioned REST API documents per-user logout. [Keycloak administrator recovery](https://www.keycloak.org/server/bootstrap-admin-recovery) · [Keycloak 26.8.2 Admin REST API](https://www.keycloak.org/docs-api/26.8.2/rest-api/index.html)
