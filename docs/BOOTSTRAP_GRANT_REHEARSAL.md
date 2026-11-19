# Reproducing the Windows bootstrap grant rehearsal

This opt-in fixture uses one synthetic installation-bound administrator on a new loopback Keycloak and PostgreSQL instance. For the last administrator grant, it requests OpenID Connect with the existing public administrator CLI. It reads the master realm signing keys from its fixed provider endpoint. The signed RS256 ID token must identify the selected temporary administrator, specify the exact issuer, audience and authorized party, and pass the time checks. Its `at_hash` must match the exact access token already accepted by the master administrator API. The read-only database checks then verify the temporary marker, user and client sessions, and the bound owner's factors before the single retirement request.

The launcher selects a fresh private writable tree from the pinned archives. It includes the full JDK and Keycloak distribution and the PostgreSQL runtime directories and five license files. Its Windows disk admission measures the current allocation unit and rounded member sizes. Each remaining extraction must fit alongside an 8 GiB free space floor and at least 96 MiB for fresh state. Provider phase gates retain the available commit and physical memory limits.

## Stage and freeze

Use the matching Windows source tree, pinned toolchain, previously compiled SDK kernel, compiled backend, clean run destination and historical v13 inputs. The source staging commands do not start a provider.

```powershell
python scripts/native-bootstrap-reference/materialize.py --output $v13Reference --observer $pinnedCapacityExe
python scripts/prepare-native-bootstrap-grant.py --historical $v13Reference --output $newV14Directory
```

The operational checkout expects the new directory at `docs/local/native-bootstrap-v14`. From that checkout, copy the versioned freeze recipe into the new directory, then run it with the path to this source branch.

```powershell
Copy-Item -LiteralPath (Join-Path $sourceBranch 'scripts/native-bootstrap-reference/freeze-v14.py') -Destination (Join-Path $newV14Directory 'freeze.py')
python -B (Join-Path $newV14Directory 'freeze.py') $sourceBranch
& (Join-Path $newV14Directory 'run-v14.ps1')
```

The freeze includes the executable JOSE implementation, relevant producer and consumer sources, tool and archive identities, and the predecessor correspondence chain. On an authorized lab host, the successful preflight receipt is a prerequisite to a separate invocation of the same controller with `-Execute`. That invocation creates its own runtime and local evidence. The human owner and real deployments have separate acceptance records.

Keycloak's password grant generates an ID token and access token hash for an OIDC request. [Pinned password grant](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/protocol/oidc/grants/ResourceOwnerPasswordCredentialsGrantType.java) · [Pinned token construction](https://github.com/keycloak/keycloak/blob/26.8.2/services/src/main/java/org/keycloak/protocol/oidc/TokenManager.java)
