# Windows bootstrap administrator retirement rehearsal

On 19 November 2026, two fresh Windows rehearsals completed an owner password and OTP sign-in through the real Keycloak 26.8.2 provider. The SDK exchanged its PKCE code, validated the response and read the local agency. Both rehearsals stopped at the temporary administrator identity check. The administrator removal, its SQL readback and the second owner sign-in remain open.

| Attempt | Observed outcome |
| --- | --- |
| v11 | PostgreSQL admission measured 1,346 MiB of available commit against the 1,536 MiB minimum. The launcher closed before database or fixture setup. |
| v11r1 | The initial provider check measured 1,501 MiB. No provider process started. |
| v12 | The first owner sign-in passed. The administrator binding guard refused to proceed. Its report captured only the aggregate failure. |
| v13 | The first owner sign-in passed. The temporary account name, internal identifier lookup, enabled status, issuer, authorized client and distinction from the agency owner all matched. Its lightweight access token omitted the subject. The master realm UserInfo endpoint returned 401 for that same bearer. One provider event explicitly reported that lightweight tokens were disallowed at UserInfo. The guard stopped before the SQL positive control and any deletion request. |

Both live runs closed the owned processes and confirmed all six test credential targets absent. The real provider exchanged one token request successfully per observed owner sign-in. The Windows SDK used an injected HTTP form bridge. Installed system-browser login, host network isolation, lost-MFA recovery, iPhone and Linux acceptance remain open. The four execution receipts, provider gate readings, observed flags and source hashes are recorded in [the redacted Windows evidence](evidence/native-bootstrap-retirement-windows-2026-11-19.json).

## Fixture boundaries

The opt-in `--bootstrap-retirement` mode binds the launcher PID, new run identifier, protected runtime directory and generated administrator name. It performs an exact account lookup against the fixed loopback master realm. It requires a canonical subject proof from the same accepted bearer and refuses a contradictory token subject. The proposed removal also requires a read-only PostgreSQL count of exactly one temporary master account with the provider marker, live master sessions, and an intact owner password and OTP. A successful request would be followed by a fresh second installation sign-in and another read of the same agency identity and provider counts.

Keycloak configures its default `admin-cli` for lightweight tokens. Its UserInfo endpoint applies an additional provider policy to these tokens. The observed refusal is recorded as a failed rehearsal. [Pinned admin CLI setup](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/services/managers/RealmManager.java) · [Pinned UserInfo policy](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/protocol/oidc/endpoints/UserInfoEndpoint.java) · [Keycloak bootstrap administrator lifecycle](https://www.keycloak.org/server/bootstrap-admin-recovery)

## Reconstructing the tested v13 mode

The WIP launcher extracts its PostgreSQL runtime subset. The v13 execution used the complete pinned vendor ZIPs, the previously validated backend and real Dart SDK kernel, and a small Windows `K32GetPerformanceInfo` reader for the inner resource gates. The outer controller sampled CIM. Every provider stage required 768 MiB available physical memory, 1,536 MiB available commit, and 8 GiB free disk space.

From this branch, use a new output directory and supply either the historical observer image or the pinned framework compiler. The following examples only stage sources.

```powershell
python scripts/native-bootstrap-reference/materialize.py --output $newDirectory --observer $historicalCapacityExe
python scripts/native-bootstrap-reference/materialize.py --output $anotherNewDirectory --compiler $frameworkCompiler
```

The historical route reproduced all nine staged files byte-for-byte in two independent directories. The exact verifier digest is `ff9f84748f2a1587b5f87db9ae25696434bf5675e0e7ab85d5ffd84176474617`. The exact observer digest is `2280afe74eb60149a9c0e4aa52638bd6a5bcdb2f8e65b224a9fff11207292384`. The compiler route writes and pins a freshly built image and emits its new verifier identity.

For a rehearsal, the materialized family belongs under `docs/local/native-bootstrap-v13` in the matching agency source tree. The historical outer controller also requires the retained v9 freeze, SDK and backend correspondence receipts, package configuration, local compiled backend, and pinned archives. The freeze binds 281 local files and nine external tool or archive hashes. A fresh host must establish its own build and tool correspondence before launching that mode. The private fixture databases, credential files, bearer and form exchanges, local machine paths and full operational receipts are excluded from this package.
