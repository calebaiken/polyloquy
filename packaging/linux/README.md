# Polyloquy Linux agency package

This package installs one supervised Polyloquy agency for validation on an isolated Linux host with systemd. Node listens on `127.0.0.1:4317`. The unit requires OIDC with a previously configured, trusted HTTPS issuer and a bound owner. See the [isolated Debian run](../../docs/ALPHA_PROGRESS.md#linux-service-rehearsal-2026-12-16) for tested releases, deployment scope and recovery evidence. Network ingress, Keycloak and PostgreSQL provisioning, and installed client acceptance are separate work.

On earlier releases, a command invoked through a directory symlink could return success without running. Resolve the release first with `release=$(readlink -e -- /opt/polyloquy/current)` and use its absolute path for backup, setup export and HTTPS checks. Reject empty output. Before relying on a capture, verify the archive exists and independently compare its SHA-256 with the JSON receipt. For a restore, confirm the staged database and check both the original and replacement epochs before cutover.

## Inspect interrupted device registrations

For a deployment with the optional registration adapter, stop the agency and prevent automatic restarts. Run the following as the existing service account. Supply absolute paths to the agency database and its separate private credential directory. Keep the output private. It contains installation identifiers.

```sh
release=$(readlink -e -- /opt/polyloquy/current) || exit 1
test -n "$release" || exit 1
node "$release/dist/server/inspect-enrollments.js" "$agency_database" "$credential_directory"
```

Exit 0 means a local inspection succeeded. Check `outstandingCreates` separately. A nonzero count blocks new invitations across the agency. The report includes retired entries with retained credentials even if they no longer block issuance. Every provider status remains `not-checked`. A missing or unverified credential cannot establish issuer absence. Do not modify flags, reuse an old invitation, or remove a lock or journal to make the check pass.

Exit 1 with no report means inspection failed. Confirm the service is stopped, both paths belong to the same agency, and the databases had a clean shutdown. A nonempty agency write-ahead log, hot credential journal or ambiguous binding needs separate recovery. This command has no network or repair operation. The normal release does not enable registration administration.

## Build and verify the release

Use a clean checkout of the exact private-repository revision to release, Node 24 within the range in `package.json`, npm 11, and Python 3.12 or newer. Install the locked development dependencies in that checkout. Use an existing output directory outside the checkout.

```sh
npm ci
python packaging/linux/build.py /absolute/path/to/output-directory
```

The output is `polyloquy-linux-<full-commit>.tar.gz` and a matching `.sha256` sidecar. `release.json` inside the archive records the source revision, build tools and package file hashes. Use an independently trusted copy of the expected SHA-256 and source revision when transferring the archive. A sidecar obtained through the same untrusted channel as the archive only checks for accidental damage. Before extracting the archive, run `python packaging/linux/verify.py "$RELEASE_TAR"` from a trusted checkout, with `RELEASE_TAR` set to the archive's absolute path. Keep the release archive and trusted digest for rollback. [npm clean install](https://docs.npmjs.com/cli/v11/commands/npm-ci)

### Check reply recovery in a disposable database

From a verified release directory with production dependencies available, use these scripts from the matching trusted checkout. They run against the compiled modules in the working directory. The inbox exercise starts separate local processes on loopback, saves a synthetic database under the temporary directory and deliberately fails a job update in that database. Run this exercise separately from any live service.

```sh
node ABSOLUTE_CHECKOUT/scripts/verify-inbox-restart.mjs
node ABSOLUTE_CHECKOUT/scripts/verify-cancel-restart.mjs
node ABSOLUTE_CHECKOUT/scripts/verify-restore-interruption.mjs
```

Require zero exits. The normal inbox task should finish once. The failed task must retain one invocation and one usage record after both retries, with no approval, completed reply or result. The cancellation exercise checks unsettled usage. The restore exercise checks for repeated calls and file effects.

At startup, pending tool requests from earlier interrupted batches are denied when no waiting job in the same run references them. Manual requests and intact waiting jobs remain available for review within the existing run rules. Inspect interrupted replies and compare usage and tool effects before resuming work.

## Prerequisites for an isolated installation

Release manifest version 3 pins the reviewed `packaging/linux/loopback-https.conf` with `Range` and `If-Match` forwarded to the agency. Keep both headers and pass the response ETag and Content-Range unchanged for large native reads. Version 2 pins the earlier proxy without those request headers. Version 1 has no proxy file. The verifier recognizes all three versions. Check the expected revision and independent archive digest for every release. The package contains no nginx executable, certificate or private key.

- Use a dedicated Linux test host where you control the accounts and filesystem. Install the approved Node 24 build at `/usr/bin/node` and its corresponding npm 11. Match the Node and npm versions in `release.json` for the initial rehearsal. Install OpenSSL 3 with CMS support for the operator backup workflow. Record the Linux distribution, architecture, systemd, Node, npm, OpenSSL and local filesystem versions in the acceptance receipt. [Node.js release information](https://nodejs.org/en/about/previous-releases)
- For a fresh installation, have the administrator create a fixed system account and group named `polyloquy` without interactive login for this agency alone. Create `/opt/polyloquy/releases` as `root:root` mode `0755`, `/var/lib/polyloquy` as `polyloquy:polyloquy` mode `0700`, and `/etc/polyloquy` as `root:root` mode `0700`. `/opt/polyloquy/current` selects the versioned release. Keep the database and workspace files in `/var/lib/polyloquy` on a private local filesystem with SQLite WAL and hard-link support. A shared or network filesystem is unsuitable. Confirm free space for migrations, backups and a full restore in a separate directory. Use the upgrade procedure for an existing installation.
- Use a separately provisioned, operator-controlled Keycloak realm with PostgreSQL, owner MFA and a confidential introspection client, following [the approved security design](../../docs/ALPHA_SECURITY_DESIGN.md) and [operator guidance](../../docs/E1_BOUNDARY.md#operator-and-runtime-contract). Confirm the canonical HTTPS realm and standard certificate validation. For a private CA, set `NODE_EXTRA_CA_CERTS` to a dedicated, root-owned certificate file that the service can read, such as `/usr/local/share/ca-certificates/polyloquy-issuer.crt`, and establish normal certificate trust on every test client. Keep database listeners private and enable no external ingress from this runbook.

## Stage the release as an unprivileged operator

Set `RELEASE_TAR` to the absolute path of the transferred archive. Set `EXPECTED_SHA256` and `SOURCE_REVISION` from the trusted release record. Run the steps in order and stop on any error. The shell block below installs dependencies in a new staging directory before placing files in the root-owned release location. It expects the root-owned `/opt/polyloquy/releases` directory to exist.

```sh
(
  set -eu
  umask 022
  test "$(id -u)" -ne 0
  test "${#SOURCE_REVISION}" -eq 40
  case "$SOURCE_REVISION" in *[!0-9a-f]*) exit 1 ;; esac
  test "${#EXPECTED_SHA256}" -eq 64
  case "$EXPECTED_SHA256" in *[!0-9a-f]*) exit 1 ;; esac
  test "$(basename -- "$RELEASE_TAR")" = "polyloquy-linux-$SOURCE_REVISION.tar.gz"
  printf '%s  %s\n' "$EXPECTED_SHA256" "$RELEASE_TAR" | sha256sum --check --strict -
  staging=$(mktemp -d)
  tar --extract --file="$RELEASE_TAR" --directory="$staging" --no-same-owner --no-same-permissions
  cd "$staging"
  cat release.json
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  release_dir="/opt/polyloquy/releases/$SOURCE_REVISION"
  sudo mkdir --mode=0755 -- "$release_dir"
  sudo cp -R -- ./. "$release_dir/"
  sudo chown -R --no-dereference root:root -- "$release_dir"
  sudo chmod -R go-w -- "$release_dir"
  printf 'Staged %s\n' "$release_dir"
)
```

Compare the extracted revision and tool versions with the trusted release record before promotion. Keep failed staging directories outside `/opt/polyloquy/current` and investigate them before retrying. Existing releases stay immutable. Install from the lockfile into staging each time, using the target architecture. A Node dependency directory from Windows is unsuitable.

## First start

Create `/etc/polyloquy/runtime.env` as a root-owned mode `0600` systemd environment file. Set `FORUM_OIDC_ISSUER`, `FORUM_OIDC_AUDIENCE`, `FORUM_OIDC_CLIENT_ID` and `FORUM_OIDC_CLIENT_SECRET` with the exact realm, audience and confidential introspection client. Provider keys, if authorized, also belong in server-side configuration. Keep them out of Git, release archives, shell history, setup exports and tickets. The current runtime reads secrets from its process environment, so use a dedicated account and protect host diagnostics. Never configure a certificate-validation bypass. The unit fixes the runtime mode, data path and port in its launch command, independently of file values. [systemd execution and environment handling](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

Keep the service stopped. Select the staged release for the first time and bind the exact existing owner. Use a protected bootstrap JSON file readable by `polyloquy` outside the agent workspace. The shape and operator steps are in [the authenticated boundary guide](../../docs/E1_BOUNDARY.md#operator-and-runtime-contract). Use the stopped-server enrollment command to grant a separately configured per-installation public client when needed.

```sh
sudo ln -sT -- "/opt/polyloquy/releases/$SOURCE_REVISION" /opt/polyloquy/current
sudo -u polyloquy -- env FORUM_DATA_DIR=/var/lib/polyloquy /usr/bin/node \
  /opt/polyloquy/current/dist/server/operator.js bootstrap-owner /absolute/controlled/owner.json
sudo install -m 0644 -o root -g root /opt/polyloquy/current/packaging/linux/polyloquy.service \
  /etc/systemd/system/polyloquy.service
sudo systemd-analyze verify /etc/systemd/system/polyloquy.service
sudo systemctl daemon-reload
sudo systemctl start polyloquy.service
```

Check the unit and journal, and verify a single listener on `127.0.0.1:4317`. An anonymous request to `/api/health` should return HTTP 401 in OIDC mode. This confirms the local HTTP/authentication boundary, while an authorized session is required to check the scheduler and exact owner, agency and epoch. Use the documented [native setup export and HTTPS preflight](../../docs/NATIVE_AUTH.md) when a separately approved trusted HTTPS endpoint is available. The service does not configure a reverse proxy.

```sh
systemctl is-active polyloquy.service
sudo journalctl -u polyloquy.service -n 30 --no-pager
sudo ss -ltnp 'sport = :4317'
curl --max-time 5 --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  http://127.0.0.1:4317/api/health
```

Enable the unit for boot after the start and stop checks on the isolated host. Use `systemctl stop polyloquy.service` before stopped-server operator commands and confirm the service and listener are gone. A live or ambiguous SQLite owner lock requires identifying its owner first. Leave any unrelated process and its lock intact. The unit's process state does not certify application readiness. Use its bind log and authorized health observation together. [systemd supervision](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) · [unit verification](https://www.freedesktop.org/software/systemd/man/latest/systemd-analyze.html)

## Rehearse the native API over HTTPS on one host

This optional [nginx configuration](loopback-https.conf) is for an isolated host with a trusted local process boundary. It listens on `127.0.0.1:8443` with a single upstream at `127.0.0.1:4317`. The systemd unit leaves the proxy disabled. Keep the backend in OIDC mode. Do not expose or forward either listener. Loopback relies on local host isolation, including exclusive control of the upstream port. A separate deployment review is required for any network listener.

For a manual rehearsal, use a dedicated nginx prefix and a private configuration directory. Supply the matching `agency.crt` certificate chain and `agency.key` there. The certificate must cover the IP address `127.0.0.1` and be trusted by the test clients. Restrict the key, prefix, temporary files and logs to the test account. Include the file inside a dedicated nginx `http` block with no inherited routing or access logging. Check the configuration with `nginx -t` against that prefix. Verify both listener owners and loopback bindings before connecting. Stop the proxy before releasing the backend port.

The proxy accepts only the native API path and expected authority. It refuses browser origins and fetch metadata, forwards an explicit set of headers and disables upstream retries, response buffering and caching. It does not serve the web application or identity provider. Keep the identity service on its own trusted HTTPS origin. See the [nginx proxy settings](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) and [TLS configuration](https://nginx.org/en/docs/http/ngx_http_ssl_module.html).

### Automated Windows exercise

In the trusted checkout at the release revision, run `flutter pub get --offline --enforce-lockfile` in `clients/polyloquy` with the pinned packages cached. The standalone Dart reader uses that checkout's package configuration for SHA-256. Run the command below from the built server root or the extracted release with locked production dependencies installed. Supply absolute paths to independently verified nginx and Dart executables. The exercise requires OpenSSL 3 as described in the [backup guide](../../docs/ENCRYPTED_AGENCY_BACKUP.md). Run without Node preload, proxy, debug or custom trust environment overrides.

```text
node --max-old-space-size=128 ABSOLUTE_CHECKOUT/scripts/verify-loopback-https.mjs ABSOLUTE_NGINX ABSOLUTE_DART
```

The script uses private temporary data, random loopback ports and disposable certificates trusted only in the test processes. It starts the compiled agency and a synthetic HTTPS issuer, validates the proxy configuration with port substitutions, checks the exported setup and runs two shared Dart API processes. Both clients must exit while the task is running. A separate read-only SQLite connection must observe completion before the runtime restarts and the clients reconnect. The exercise also checks retries, revocation, loss of issuer connectivity and proxy logs. A separate fixture verifies 80 multibyte messages and one active token check per range through the proxy. It does not provision an operating system service or change a trust store.

Windows verification used Dart 3.13.7 and [nginx for Windows 1.30.9](https://nginx.org/download/nginx-1.30.9.zip) with the [detached signature](https://nginx.org/download/nginx-1.30.9.zip.asc) checked against the [published signing key](https://nginx.org/en/pgp_keys.html). The ZIP SHA-256 was `db2abd0f1a9fcee92a07ecaeb929a721fe40efe1171ea8cecb3317297791559a`. Protect the signing-key provenance independently when obtaining test binaries. These are isolated Windows results. Real system-browser login, device credential storage, physical iPhone behavior, network deployment and Linux service operation require separate checks.

## Back up and restore

For an isolated agency with a dedicated local PostgreSQL 18 identity database, the [identity recovery procedure](../../docs/ENCRYPTED_AGENCY_BACKUP.md#recover-the-agency-and-its-identity-database-together) covers `capture-with-identity` and `restore-with-identity`. It requires both the agency and Keycloak stopped, the database service running and a fresh empty destination. Keep all ingress closed until provider sessions have been invalidated, earlier clients retired and the new agency epoch checked. The [offline PostgreSQL rehearsal](../../scripts/linux-rehearsal/IDENTITY.md) covers database recovery from Windows to Debian and a second restore from Debian. It leaves Keycloak stopped. The [live issuer procedure](../../scripts/linux-rehearsal/KEYCLOAK.md) tests real MFA, provider logout, client disablement and replacement enrollment with a separate synthetic realm.

Use [the encrypted backup command](../../docs/ENCRYPTED_AGENCY_BACKUP.md). A live copy of `forum.sqlite` can omit WAL commits. Use a trusted recipient certificate and operator-owned encrypted scratch space outside all service or agent workspaces. Give the capture operator read access to the database and SQLite sidecars, and write access only to the separate scratch and destination parents. For a live capture run as the dedicated agency account where needed for SQLite ownership. Retain the ciphertext, SHA-256, agency ID, source epoch and certificate fingerprint in trusted storage. Keep the private key offline and outside the service account's access.

```sh
release=$(readlink -e -- /opt/polyloquy/current) || exit 1
/usr/bin/node "$release/dist/server/agency-backup.js" \
  capture "$DATA_DIR" "$SCRATCH_DIR" "$RECIPIENT_CERT" "$NEW_BACKUP_DIR"
/usr/bin/node "$release/dist/server/agency-backup.js" \
  restore "$ARCHIVE" "$ARCHIVE_SHA256" "$RECIPIENT_CERT" "$OFFLINE_KEY" \
  "$AGENCY_ID" "$SOURCE_EPOCH" "$NEW_DATA_DIR"
```

Use absolute, canonical local paths. The output directories must be new. Restore as the trusted operator in a private directory and keep the destination service stopped. The commands above cover SQLite and its inline artifacts only. Separately preserve any external files, Keycloak configuration and PostgreSQL, enrollment custody, runtime secrets and CA trust material. Confirm their recovery with the same agency snapshot and published run IDs. Verify system account permissions and keep secrets separate from operator receipts.

For approved workspace writes, stop the service and all other writers. Run `capture-with-files` as the agency account with access to its database lock, sidecars and complete workspaces tree. Keep scratch, output and the public recipient certificate outside that tree. Use `restore-with-files` with the resulting `agency-with-files.cms` and its independently retained receipt. Follow the [coordinated recovery procedure](../../docs/ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database) for disk sizing, path restrictions, key custody and the required checks before cutover.

Before cutover, verify the restore receipt and the new epoch, confirm old local grants are revoked, and arrange the corresponding identity-provider recovery and any required session retirement. Transfer only the staged agency state and reviewed workspace files to a fresh service-owned state directory. After stopping the original runtime, retain its entire state directory under a distinct protected name and position the prepared directory at the real `/var/lib/polyloquy` path. For a dedicated mount at that path, retain the original volume and use a separate prepared volume for the cutover. Enroll a fresh installation through the trusted operator path, confirm it sees known history under the new epoch, and verify an old installation is rejected. Resubmit the original interrupted request to check idempotency. Inspect uncertain usage before resuming any run because explicit resumption can call a provider again.

## Upgrade and rollback

1. Stage and verify the target revision alongside the currently selected release. Save both revision and archive digests, then capture a verified backup and preserve the separately protected state listed above.
2. Stop the service and verify it has released SQLite. Change the root-owned `current` symlink to the already staged release using a new symlink followed by a same-directory rename. Keep the previous release and configuration for inspection. Keep unit changes explicit and repeat `systemd-analyze verify` and `daemon-reload` if the installed unit changes.
3. Start and repeat the listener, authentication, persisted history and interrupted work checks before reissuing work. Record the reached schema and any migrations. A failed upgrade may already have migrated the database. Roll a release back against existing data only if compatibility was verified. Otherwise use the verified pre-upgrade backup and the documented new-epoch restore process before restarting, with matching IdP and workspace recovery. Never run two binaries against the same production state.

## Linux verification and remaining acceptance

Follow the [disposable systemd rehearsal](../../scripts/linux-rehearsal/README.md) to run two pinned releases without a network adapter. The December 2026 run used an isolated HTTPS test issuer. The service checks included cold start, rejection of anonymous users and a second database owner, client-independent completion, clean stop, forced restart, rollback, reboot and live encrypted SQLite backup. The host independently compared the stopped databases and encrypted archive after recovery. An older candidate failed to create the backup through the release symlink. Use the corrected release identified in the [evidence ledger](../../docs/ALPHA_PROGRESS.md#linux-service-rehearsal-2026-12-16).

The [live provider check](../../docs/ALPHA_PROGRESS.md#live-keycloak-recovery-2026-12-16) used the compiled agency in process. Repeat the complete deployment with the supervised agency, real issuer, PostgreSQL and private HTTPS. Test enrollment and recovery from installed clients and measure memory, disk and CPU limits for the actual workload.
