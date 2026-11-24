# Polyloquy Linux agency package

This package installs one supervised Polyloquy agency for validation on an isolated Linux host with systemd. Node listens on `127.0.0.1:4317`. The unit requires OIDC with a previously configured, trusted HTTPS issuer and a bound owner. Linux installation, service supervision, backup recovery, and lifecycle acceptance require a run on that host. Network ingress, Keycloak and PostgreSQL provisioning, and installed client acceptance are separate work.

## Build and verify the release

Use a clean checkout of the exact private-repository revision to release, Node 24 within the range in `package.json`, npm 11, and Python 3.12 or newer. Install the locked development dependencies in that checkout. Use an existing output directory outside the checkout.

```sh
npm ci
python packaging/linux/build.py /absolute/path/to/output-directory
```

The output is `polyloquy-linux-<full-commit>.tar.gz` and a matching `.sha256` sidecar. `release.json` inside the archive records the source revision, build tools and package file hashes. Use an independently trusted copy of the expected SHA-256 and source revision when transferring the archive. A sidecar obtained through the same untrusted channel as the archive only checks for accidental damage. Before extracting the archive, run `python packaging/linux/verify.py "$RELEASE_TAR"` from a trusted checkout, with `RELEASE_TAR` set to the archive's absolute path. Keep the release archive and trusted digest for rollback. [npm clean install](https://docs.npmjs.com/cli/v11/commands/npm-ci)

## Prerequisites for an isolated installation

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

Create `/etc/polyloquy/runtime.env` as a root-owned mode `0600` systemd environment file. Set `FORUM_OIDC_ISSUER`, `FORUM_OIDC_AUDIENCE`, `FORUM_OIDC_CLIENT_ID` and `FORUM_OIDC_CLIENT_SECRET` with the exact realm, audience and confidential introspection client. For Milestone C/D read-only project bindings and proactive monitors, `FORUM_APPROVED_PROJECT_ROOTS` defaults to `/var/lib/polyloquy/workspaces/projects` inside `StateDirectory=polyloquy` (compatible with `ProtectSystem=strict` and `ProtectHome=yes`); set `FORUM_ALLOWED_GITHUB_OWNERS` (comma-separated owner allowlist) if restricting GitHub bindings. Provider keys, if authorized, also belong in server-side configuration. Keep them out of Git, release archives, shell history, setup exports and tickets. The current runtime reads secrets from its process environment, so use a dedicated account and protect host diagnostics. Never configure a certificate-validation bypass. The unit fixes the runtime mode, data path and port in its launch command, independently of file values. [systemd execution and environment handling](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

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

## Back up and restore

Use [the encrypted backup command](../../docs/ENCRYPTED_AGENCY_BACKUP.md). A live copy of `forum.sqlite` can omit WAL commits. Use a trusted recipient certificate and operator-owned encrypted scratch space outside all service or agent workspaces. Give the capture operator read access to the database and SQLite sidecars, and write access only to the separate scratch and destination parents. For a live capture run as the dedicated agency account where needed for SQLite ownership. Retain the ciphertext, SHA-256, agency ID, source epoch and certificate fingerprint in trusted storage. Keep the private key offline and outside the service account's access.

```sh
/usr/bin/node /opt/polyloquy/current/dist/server/agency-backup.js \
  capture "$DATA_DIR" "$SCRATCH_DIR" "$RECIPIENT_CERT" "$NEW_BACKUP_DIR"
/usr/bin/node /opt/polyloquy/current/dist/server/agency-backup.js \
  restore "$ARCHIVE" "$ARCHIVE_SHA256" "$RECIPIENT_CERT" "$OFFLINE_KEY" \
  "$AGENCY_ID" "$SOURCE_EPOCH" "$NEW_DATA_DIR"
```

Use absolute, canonical local paths. The output directories must be new. Restore as the trusted operator in a private directory and keep the destination service stopped. Capture and restore cover SQLite only. Separately preserve workspace files and artifacts, Keycloak configuration and PostgreSQL, enrollment custody, runtime secrets and CA trust material. Confirm their recovery with the same agency snapshot and published run IDs. Backups must preserve the system account permissions and keep secrets separate from operator receipts.

For approved workspace writes, bind the separately sealed file snapshot to the same stopped-agency recovery point and verify both digests before restore. [Coordinated workspace and database recovery](../../docs/ENCRYPTED_AGENCY_BACKUP.md#coordinate-workspace-files-with-the-database)

Before cutover, verify the restore receipt (`pausedMonitors` records how many `active` monitors were automatically transitioned to `paused`) and the new epoch, confirm old local grants are revoked, and arrange the corresponding identity-provider recovery and any required session retirement. Restoring a schema v9 snapshot preserves A2 objectives, C project bindings and evidence, and D monitor definitions/proposals while pausing all restored `active` `project_monitors` (`monitor.paused_on_restore` audit event) until the operator explicitly resumes them after cutover. Transfer only the staged agency state and reviewed workspace files to a fresh service-owned state directory. After stopping the original runtime, retain its entire state directory under a distinct protected name and position the prepared directory at the real `/var/lib/polyloquy` path. For a dedicated mount at that path, retain the original volume and use a separate prepared volume for the cutover. Enroll a fresh installation through the trusted operator path, confirm it sees known history under the new epoch, and verify an old installation is rejected. Resubmit the original interrupted request to check idempotency. Inspect uncertain usage before resuming any run because explicit resumption can call a provider again.

## Upgrade and rollback

1. Stage and verify the target revision alongside the currently selected release. Save both revision and archive digests, then capture a verified backup and preserve the separately protected state listed above.
2. Stop the service and verify it has released SQLite. Change the root-owned `current` symlink to the already staged release using a new symlink followed by a same-directory rename. Keep the previous release and configuration for inspection. Keep unit changes explicit and repeat `systemd-analyze verify` and `daemon-reload` if the installed unit changes.
3. Start and repeat the listener, authentication, persisted history and interrupted work checks before reissuing work. Record the reached schema and any migrations. A failed upgrade may already have migrated the database. Roll a release back against existing data only if compatibility was verified. Otherwise use the verified pre-upgrade backup and the documented new-epoch restore process before restarting, with matching IdP and workspace recovery. Never run two binaries against the same production state.

## Provider-neutral container build (`Containerfile`)

An alternative provider-neutral image definition is provided at `packaging/linux/Containerfile`. Always run `python packaging/linux/verify.py "$RELEASE_TAR"` first, verify the expected SHA-256 and source revision, extract the archive into a clean staging directory, and build without baking credentials into image layers:

```sh
python packaging/linux/verify.py "$RELEASE_TAR"
staging=$(mktemp -d)
tar --extract --file="$RELEASE_TAR" --directory="$staging" --no-same-owner --no-same-permissions
docker build -f "$staging/packaging/linux/Containerfile" -t "polyloquy:$SOURCE_REVISION" "$staging"
```

At runtime, bind only to loopback (`127.0.0.1:4317:4317`) behind an operator-controlled HTTPS/OIDC proxy, mount a dedicated persistent directory at `/var/lib/polyloquy`, and pass `/etc/polyloquy/runtime.env` via `--env-file`. A container is **not** an agent-tool sandbox; all tool-approval, root-path, and monitor caps remain enforced by the Node runtime.

## Linux acceptance still to run

On an authorized isolated host, retain the exact package digest and the outputs from unit verification, cold start, authorized health check, real SIGTERM and stop, restart after a forced failure, reboot, interrupted work recovery, staged upgrade, rollback, isolated container execution (`Containerfile`), and encrypted backup/restore. Verify one process and one SQLite owner, unchanged loopback binding, old-grant refusal, fresh re-pairing and no extra inference from the original request key. Record resource ceilings from that host rather than inferring them from this Windows machine. Authenticated private HTTPS, real owner recovery and installed cross-device convergence have their own acceptance checks.
