# Upgrading

Release notes for changes that affect existing installs. Newest first.

## Upgrade to v1.2.1

v1.2.1 is a web-only layout fix on top of v1.2.0, with no database
migrations and no backend changes. Back up first as usual.

- From v1.2.0: set `APP_VERSION=1.2.1`, then run
  `docker compose pull backend web` and `docker compose up -d --no-build`.
- From v1.1.2: follow the v1.1.2 to v1.2.0 procedure below, using
  `APP_VERSION=1.2.1`. Everything there (single backend, the writer lock,
  rollback) applies unchanged.
- CasaOS: the app manifest now pins 1.2.1 images. The v1.2.0 manifest still
  pinned 1.1.2, so CasaOS installs move straight from 1.1.2 to 1.2.1.

## Compose upgrade from v1.1.2 to v1.2.0

Verify the pre-upgrade database and upload backup and retain the exact
v1.1.2 configuration and image digests. Keep the same Compose project name
and database and upload volumes throughout. Use the Compose procedure in
this section for this release transition.

Drain POS traffic, stop the old backend and web services, and apply the
new Compose definition. Once the versioned images are published, run:

```bash
export APP_VERSION=1.2.0
docker compose pull postgres db-setup backend web
docker compose build updater
docker compose up -d --no-build
```

Verify that the backend logs show the writer lock and that the web proxy
serves health and a representative POS workflow before resuming traffic.

To roll back, drain traffic, take another verified backup, and stop the
v1.2.0 backend and web services. Restore the v1.1.2 Compose definition and
select the saved 1.1.2 images using the same project and data volumes.
Start the old services and verify health and records. The new schema
objects can stay in PostgreSQL. The POS migrations add report schedule
creator metadata, checkout attempt results, gateway release and resolution
fields, and QR guest visit tables. The report schedule migration also
backfills creator metadata. The separately operated Control database has
its own migrations and deployment instructions.

During rollback, operate a single backend. v1.1.2 restores the checkout
concurrency and multiple-writer risks addressed by #391. A backup restore
is a separate recovery procedure and can discard writes made after the backup.

## Single-writer database lock (#391, v1.2.0)

**What changed.** The backend now holds a PostgreSQL advisory lock (`nventra.writer`, key `5336643887624466808`) on its own database connection for as long as it runs. Only one backend can write to a database: a second backend against the same database waits up to 60 s for the lock, logs which PostgreSQL pid holds it, then refuses to start (`Refusing to start: could not take the single-writer database lock …`, exit code 1) without serving or writing anything. If a running backend loses its lock connection (database restart, network drop, `pg_terminate_backend`), `/api/health` turns 503 and it exits at once so Docker restarts it; the restarted process must take the lock again before it serves.

**What you need to do.**
- Stock Compose, CasaOS and Debian installs: nothing. The in-app updater and `docker compose up -d` stop the old backend before starting the new one.
- Never run two backends against one database (for example a second Compose project, or a manually started `node dist/src/main.js`, pointed at the same `DATABASE_URL`). From this version the second one will not start.
- An external database must be reached directly. A transaction pooler (PgBouncer in transaction mode, Neon `-pooler` URLs) cannot hold a session lock; the backend refuses a pooler URL (`pgbouncer=true`, a `-pooler` host) and detects a shared pooled session, and refuses to start. **Use a direct connection: connection poolers are unsupported**, including ones the backend cannot recognise from the URL. Behind such a pooler, another client running `RESET ALL` on the shared server session can clear the writer lock's session token, so a second backend could briefly hold the lock too, until the first one's next heartbeat (about 5-14 s) stops it.
- Settings: `NVENTRA_WRITER_LOCK_TIMEOUT_MS` (default `60000`, maximum `600000`) is the wait for the previous backend to stop. `NVENTRA_WRITER_LOCK=off` disables the lock (a warning is logged); use it only for development or tests.
- The Render demo must be deployed manually and drain-first; see [DEPLOY-DEMO.md](DEPLOY-DEMO.md).

**If the backend keeps restarting with the lock message.** Another backend is using the database. Find it with `SELECT pid, client_addr, backend_start FROM pg_stat_activity WHERE application_name = 'nventra-writer-lock'`, stop that backend (or its container), and the restarting one takes over within about a minute. Do not terminate the session of a backend that is still running unless you have stopped it: it would exit and restart. After a hard network failure PostgreSQL ends the stale lock session within about 30 s (`idle_session_timeout`).

**In-app update failure.** If the new backend cannot take the lock, the updater sees it exit and rolls back to the previous version. Rolling back to v1.1.x starts the old backend, which takes no lock. A `rollback_failed` status after a v1.2.0-or-later rollback means a second writer still holds the lock; stop it as above, then start the backend.

**Rollback to v1.1.x (accepted risk).** The v1.2.0 migrations are additive: `20261210102100_checkout_attempt_results` adds the `checkout_attempt_results` table, `20261211120000_gateway_payment_release` adds three nullable columns (`releasedAt`, `releasedById`, `releaseReason`) to `gateway_payments`, and `20261211180000_gateway_payment_resolution` adds the enum type `GatewayResolution` and seven nullable columns (`resolution`, `resolvedAt`, `resolvedById`, `resolutionReason`, `refundReference`, `capturedAmount`, `overpaidAmount`) to `gateway_payments`. v1.1.x ignores those objects, so rolling back needs no schema reversal. After a rollback the checkout/bill concurrency races fixed in #391 and the multi-writer exposure return until you upgrade again. The owner accepted this on 11 Dec 2026. Keep the pre-upgrade backup as described below.

## Starting with published POS images

Back up and follow the installation-specific instructions below before an
upgrade. The following stock Compose example selects the published
v1.1.0 images. For v1.2.0, use the commands in the preceding section.

```bash
export APP_VERSION=1.1.0
docker compose pull postgres db-setup backend web
docker compose build updater
docker compose up -d --no-build
```

The updater sidecar is built locally from `updater/`; the release workflow
publishes backend and web images, not an updater image. A bare `docker compose
pull` also tries to pull that sidecar and can fail. If `APP_VERSION` is unset,
Compose uses `:dev` for local builds; it is not a published release tag. Use
the version you intend to install rather than assuming a newer tag exists.

Stock Compose uses fixed `container_name` values and only one stock stack can
run on a host without name conflicts. Preserve existing volume and container
identity; a second stack requires a separately planned, tested configuration.

## Image names from 1.1.0

The v1.0.0 and v1.0.1 tag builds published images under
`ghcr.io/canteenx/nodedr-restaurant-pos-backend` and
`ghcr.io/canteenx/nodedr-restaurant-pos-web`. The v1.0.1 Compose definition
and updater default already reference `nventra-pos-*`, despite those published
package names. Version 1.1.0 uses the new
`ghcr.io/canteenx/nventra-pos-backend` and `ghcr.io/canteenx/nventra-pos-web`
packages. Apply the updated installation definition as described below; the old
in-app updater cannot add `db-setup`. Do not remove existing volumes.
The v1.0.1 in-app updater can offer the new image after publication.
Do not use the v1.0.1 in-app updater for this transition. In a local-registry QA run on a stock v1.0.1 install, pressing Update now to 1.1.0 failed safe: the new backend refused to start with the stock database configuration before applying any migration, the updater rolled back to the working v1.0.1, and no database or upload data changed. Use the Compose/install.sh procedure. (Verified with locally built images, not GHCR; a non-stock DATABASE_URL was not tested.)

After the release publishes, inspect both multi-architecture manifests with
`docker buildx imagetools inspect ghcr.io/canteenx/nventra-pos-backend:1.1.0`
and `docker buildx imagetools inspect ghcr.io/canteenx/nventra-pos-web:1.1.0`.
After the owner makes both GHCR packages public, verify an anonymous pull of
each versioned image. These new image names will not exist until publication.

## Back up and roll back a v1.0.1 Docker install

Schedule downtime and stop POS writes before the backup. Preserve the existing
Compose definition, project name, volume names and configuration securely, including
the original `.env` file, along
with a verified copy of the v1.0.1 application images. Do not print credentials.
The v1.0.1 application supports S3-compatible backups via Settings > Backup;
configure a reachable bucket, create a backup, and confirm completion and the
stored database and uploads files. Test recovery on a separate disposable stack.
Keep a separate off-host copy. The local scheduled backup described in
[BACKUPS.md](BACKUPS.md) is a separate feature.

For a stock Docker Compose clone, also take a PostgreSQL custom-format dump
and copy the uploads while writes are stopped. The stock service, user and
database names below may differ for an older or customised install. Run from
the original Compose project directory, select a new private backup directory
outside the project, and ensure sufficient disk space:

```sh
umask 077
mkdir -p /secure/off-host-backup
test ! -e /secure/off-host-backup/uploads
docker compose exec -T postgres pg_dump -U nventra -d nventra_pos -Fc > /secure/off-host-backup/pre-upgrade.dump
docker compose cp backend:/data/uploads /secure/off-host-backup/uploads
```

Before upgrading, record the actual images backing the running stock containers
and export those images alongside the backup. Inspect the names first with
`docker compose ps`; substitute the correct names for a customised project.
The following stock names are fixed by the v1.0.1 Compose definition:

```sh
cd /secure/off-host-backup
docker inspect --format '{{.Image}}' nventra-pos-postgres > postgres-image-id.txt
docker inspect --format '{{.Image}}' nventra-pos-backend > backend-image-id.txt
docker inspect --format '{{.Image}}' nventra-pos-web > web-image-id.txt
docker image inspect "$(cat postgres-image-id.txt)" --format '{{json .RepoTags}}' > postgres-repotags.txt
docker image inspect "$(cat backend-image-id.txt)" --format '{{json .RepoTags}}' > backend-repotags.txt
docker image inspect "$(cat web-image-id.txt)" --format '{{json .RepoTags}}' > web-repotags.txt
docker image tag "$(cat postgres-image-id.txt)" nventra-recovery/postgres:backup
docker image tag "$(cat backend-image-id.txt)" nventra-recovery/backend:backup
docker image tag "$(cat web-image-id.txt)" nventra-recovery/web:backup
docker image save -o recovery-images.tar nventra-recovery/postgres:backup nventra-recovery/backend:backup nventra-recovery/web:backup
sha256sum recovery-images.tar postgres-image-id.txt backend-image-id.txt web-image-id.txt postgres-repotags.txt backend-repotags.txt web-repotags.txt > recovery-images.sha256
```

Confirm each ID is a full `sha256:` image ID and that `recovery-images.tar` is
nonempty. Copy the image archive, ID and RepoTags files and checksum file to protected
off-host storage together, independently retain their expected checksums, and
test loading them on the separate recovery host. Image archives may include
proprietary configuration or assets; protect them and do not export containers.

Replace the example path with a protected destination and securely copy it
off-host. Confirm the dump is nonempty and readable with `pg_restore --list`
using a compatible PostgreSQL client; verify the uploads copy. Test both on a
separate disposable restore before upgrading. Protect these files as customer
data and preserve the original backup separately.

If a rollback is required, stop traffic and take another copy of the current
database and uploads for investigation. Restoring the pre-upgrade backup loses
writes after the backup, including bills and payments. Reconcile them using
business records. Never drop or overwrite the only copy of the current database.

The following stock-clone recovery uses a **separate recovery host**, a new,
isolated Compose project name, and new database and uploads volumes. For same-host
recovery, stop the upgraded stack and use a separate project with explicitly
renamed containers and nonconflicting ports in a tested Compose override; preserve
the upgraded volumes and verify all actual mounts before destructive commands.
This same-host variant has not been tested in the independent dry run. Rehearse it
on a disposable host first. The preserved v1.0.1 definition has fixed container
names: stopped containers still reserve those names. A different project name
alone does not isolate them. Confirm the recovery host has no containers or
ports colliding with that definition. Do not use this procedure for an
external database, CasaOS, Debian, or customised service/volume names without
adapting and testing it. Use the preserved, verified v1.0.1 definition and
images, not a mutable `latest` tag. On that host, compare the transferred
checksum file against the independently retained expected checksums, then run
`sha256sum -c recovery-images.sha256` in the backup directory. Only after all
checks succeed, load the verified archive with `docker image load -i
recovery-images.tar`. Image IDs can change across Docker image store types after
save/load; compare the IDs on the same store type, but on a different store use
the checksum-verified archive and its explicit recovery tags below. Confirm all
three tags resolve locally before continuing. Export
`RECOVERY_BACKEND_IMAGE_ID=nventra-recovery/backend:backup`,
`RECOVERY_WEB_IMAGE_ID=nventra-recovery/web:backup`, and
`RECOVERY_POSTGRES_IMAGE_ID=nventra-recovery/postgres:backup` in the shell.
Despite the variable names, these values are verified local tags, not image IDs.
Do not pull or replace those verified local tags.
For example, after checksum verification and loading, set them explicitly:

```sh
export RECOVERY_POSTGRES_IMAGE_ID=nventra-recovery/postgres:backup
export RECOVERY_BACKEND_IMAGE_ID=nventra-recovery/backend:backup
export RECOVERY_WEB_IMAGE_ID=nventra-recovery/web:backup
docker image inspect "$RECOVERY_POSTGRES_IMAGE_ID" "$RECOVERY_BACKEND_IMAGE_ID" "$RECOVERY_WEB_IMAGE_ID" --format '{{.Id}}' >/dev/null
```

In a separate recovery directory containing the preserved Compose definition,
create a `recovery-images.yml` override (not an environment file):

```yaml
services:
  postgres:
    image: ${RECOVERY_POSTGRES_IMAGE_ID:?set verified PostgreSQL image ID}
    pull_policy: never
  backend:
    image: ${RECOVERY_BACKEND_IMAGE_ID:?set verified backend image ID}
    pull_policy: never
  web:
    image: ${RECOVERY_WEB_IMAGE_ID:?set verified web image ID}
    pull_policy: never
```

For the untested same-host variant, add the following overrides to that file,
after confirming Compose supports `!override` (Compose 2.24.4 or later) and
that these names and port are free. Merge these settings into the existing
`postgres`, `backend`, and `web` service mappings; do not add duplicate service
keys. Select another unused loopback port if 21995 is occupied. Keep the
original project and its volumes intact. Do not start the updater service.

```yaml
services:
  postgres:
    container_name: nventra-recovery-postgres
  backend:
    container_name: nventra-recovery-backend
  web:
    container_name: nventra-recovery-web
    ports: !override
      - "127.0.0.1:21995:3000"
```

On the same host, replace `nventra-pos-postgres` and `nventra-pos-backend` in
the inspection commands below with `nventra-recovery-postgres` and
`nventra-recovery-backend` respectively. Record the original mounts before
stopping the original stack, then verify the recovery mounts do not match.
Check `docker compose -p nventra-recovery config --images` and inspect the
rendered service names and published ports without printing environment values.

Run `export COMPOSE_FILE=docker-compose.yml:recovery-images.yml` and export the
three RECOVERY variables in the POSIX shell
(on Windows use the platform's Compose path separator; this was not tested). Check `docker compose
config --images` resolves to the three verified recovery tags before starting; if it
includes the unused updater, do not start that service. Do not print the full
Compose configuration because it may include credentials. Use `--no-build
--pull never` with every `up` command. Run from that recovery directory with its
required configuration already available. Substitute the secure backup path:

```sh
( set -e
docker compose -p nventra-recovery up -d --wait --no-build --pull never postgres
docker compose -p nventra-recovery exec -T postgres pg_isready -U nventra -d postgres
docker compose -p nventra-recovery exec -T postgres psql -v ON_ERROR_STOP=1 -U nventra -d nventra_pos -c 'SELECT 1'
docker inspect --format '{{json .Mounts}}' nventra-pos-postgres
)
```

Stop and inspect the PostgreSQL mount against the original volume record as
described below. Continue only when it is a new recovery volume. The next block
replaces its database. Do not run it if the mount is unclear.

```sh
( set -e
docker compose -p nventra-recovery exec -T postgres dropdb -U nventra --if-exists nventra_pos
docker compose -p nventra-recovery exec -T postgres createdb -U nventra -O nventra nventra_pos
docker compose -p nventra-recovery exec -T postgres pg_restore --exit-on-error --no-owner --no-privileges -U nventra -d nventra_pos < /secure/off-host-backup/pre-upgrade.dump
docker compose -p nventra-recovery up -d --no-build --pull never backend
docker inspect --format '{{json .Mounts}}' nventra-pos-backend
)
```

Stop and verify that the uploads mount is a new recovery volume. Only then copy
the matching backup and start the web service:

```sh
( set -e
docker compose -p nventra-recovery cp /secure/off-host-backup/uploads/. backend:/data/uploads/
docker compose -p nventra-recovery up -d --no-build --pull never web
)
```

Stop if any command fails; do not start the backend before the database restore
succeeds. Inspect and verify the mounts between the blocks before proceeding.

The `--no-owner --no-privileges` options restore objects as the stock `nventra`
superuser without importing grants for roles that may be absent. Custom grants
must be reviewed and restored separately; this runbook is for stock installs.
Before `dropdb`, inspect the running recovery PostgreSQL container's actual
mounts with `docker inspect --format '{{json .Mounts}}' nventra-pos-postgres`.
Confirm `/var/lib/postgresql/data` is a newly created recovery volume, not the
original or an existing volume. Before copying uploads, inspect the backend's
actual mounts with `docker inspect --format '{{json .Mounts}}' nventra-pos-backend`
and confirm `/data/uploads` is a separate new recovery volume. Compare the
source volume identities to those recorded for the original project; stop if
either source matches or is unclear. A project name or `compose ps` alone is
not proof of isolation. The drop applies only to that recovery
database. Check every command for errors. Compare restored row counts and
uploads checksums against the backup, then verify login, orders and served
uploads on the isolated recovery instance before directing users to it. Preserve
both old and upgraded volumes until recovery and reconciliation are complete.
The independent QA drill restored the pre-upgrade dump to the old definition
and verified its data; adapt the exact recovery project and routing to the site.

The old backend runs with the stock database superuser again. The roles
`nventra_owner`, `nventra_runtime` and `nventra_restore` can remain in the
database after rollback. Preserve them for a subsequent upgrade; do not delete
roles or volumes as a cleanup step. CasaOS and Debian upgrade/rollback paths,
external databases and a GHCR-backed updater rollback were not covered by this
Docker-clone drill. Updater rollback was verified against a local registry, not GHCR.

## Separate database logins for stock Docker installs (#249)

Apply the updated Compose project, CasaOS manifest or Debian package for this
upgrade. The earlier in-app updater preserves the old container's configuration
and cannot add the database setup service. For a cloned install, run `git pull`
and `./install.sh`. For CasaOS, stop the backend and apply the new store
definition with the same AppData paths and existing Postgres password. For an
existing Debian installation, upgrade the package. Keep your existing database
and uploads volumes and take a backup before upgrading.
The installer builds local images and may repoint mutable `ghcr.io/canteenx/nventra-pos-updater:latest`
and `:dev` tags. Preserve the verified pre-upgrade images before running it.

The one-shot `db-setup` service keeps the existing PostgreSQL bootstrap
password. It handles pre-rename volumes and migrates the app schema as
`nventra_owner`. The backend uses a generated `nventra_runtime` login from a
read-only volume. Restore uses its own restricted login. Subsequent in-app
updates run `db-setup` from the selected backend version before starting it.
The updater pins setup and the backend to the same downloaded image. If an
update fails, it reruns setup from the previously running image before
restarting that backend. A `rollback_failed` status means the database
still needs operator attention. If the previous setup failed, the backend
stays stopped. Correct the cause and apply the matching Compose definition.

If setup fails, inspect `docker compose logs db-setup` and verify the database,
the original bootstrap credentials and migration state. Correct the problem
and rerun the installer or `docker compose up -d`. An existing `DATABASE_URL`
using an external database follows the existing operator-managed startup path.

## Multi-branch sync: per-branch keys, ownership, store-credit ledger (#82)

**Upgrade HQ first, then each branch.** A branch whose app version differs
from HQ's pauses transfer (Settings > Sync shows "App versions differ … Update
this branch") and keeps queuing its changes until both match. Nothing is lost
or rejected while paused.

**Branches register once.** A branch that was syncing with the shared
`SYNC_API_KEY` registers itself at HQ on its first cycle after the update and
from then on uses its own key. HQ stores that key only as a hash, and
the branch forgets the shared key. If HQ has more than one branch, that first
cycle asks which branch this install runs ("Choose which branch …"). Enable
sync again from Settings > Sync and pick the branch. HQ allows one install per
branch. A lost or replaced branch PC is cut off at HQ with
`POST /api/v1/sync/peers/:id/revoke`, without changing anyone else's key.

**HQ only takes what a branch owns.** A branch can no longer change the menu,
prices, roles, staff or another branch's data through sync. Such changes are
reported as `not-owner` conflicts and kept on the branch in `sync_rejected`.

**Store credit has a ledger.** The migration `20261105100000_sync_apply` adds
`customer_wallet_entries` and opens it with one `OPENING` entry for each
customer with a non-zero `walletBalance`, so the balance equals the ledger
from day one. Store-credit refunds now add an entry and set the balance to
the rounded sum, under the customer row lock. The migration only adds tables
and columns. `prisma/migrations/20261105100000_sync_apply/down.sql` reverses
it, and `walletBalance` keeps its value either way.

**HQ checks settled orders.** HQ does not reprice a branch's orders. A PAID
order whose lines, total and payments don't add up is flagged. Flagged orders
are counted in `GET /api/v1/sync/status` (`flaggedOrders`) and listed in
`GET /api/v1/sync/flags`.

## Nventra rename: Postgres user and database (#4, #143)

**What changed.** The compose files (`docker-compose.yml`,
`casaos/docker-compose.yml`, `packaging/deb/docker-compose.yml`) now create the
Postgres role `nventra` and database `nventra_pos`, and the backend's
`DATABASE_URL` points at them. Earlier installs have `nodedr` /
`nodedr_restaurant`.

**What happens on upgrade.** Postgres applies `POSTGRES_USER` / `POSTGRES_DB`
only when it creates an empty data directory, so an existing volume keeps the
old names. The backend container now runs a one-off step before its database
migrations (`apps/backend/src/system/db-identity-upgrade.ts`):

1. If `nventra` can log in, nothing happens (new installs, or already upgraded).
2. Otherwise, if `nodedr` can log in with the same password, it renames the
   role `nodedr` -> `nventra` and the database `nodedr_restaurant` ->
   `nventra_pos`, and sets the role's password again from `DATABASE_URL`.
   Tables, data, ownership and grants are unchanged. An install that never set
   `POSTGRES_PASSWORD` uses the compose default, which changed from
   `nodedr_dev_pw` to `nventra_dev_pw`. In that case the old default is also
   tried for `nodedr`, and the role gets the new default. To do this it creates a
   short-lived helper superuser `nventra_identity_upgrade` with the same
   password, and drops it when it is done.
3. If neither can log in, it changes nothing and `prisma migrate deploy` reports
   the connection error as before.

On builds that ran the rename from the backend, `DbIdentityUpgrade` logged one line, for
example `renamed Postgres role nodedr -> nventra and database
nodedr_restaurant -> nventra_pos` on the first start after the upgrade and
`database identity is current` afterwards. The step is idempotent: if the
container stops halfway, the next start finishes the job.

It only acts when `DATABASE_URL` uses exactly the `nventra` user and the
`nventra_pos` database. A custom `DATABASE_URL` (another user, database or
external Postgres) is left alone.

**Healthcheck.** The Postgres healthcheck is `pg_isready -U nventra -d
nventra_pos`. `pg_isready` checks only that the server accepts connections. It
does not log in, so the check passes on an old volume before the rename and
after it. The backend therefore starts, and the rename can run.

**Sign in again.** The session cookie is now `nventra_session`, so everyone
signs in once after the update.

Apply the current Compose project for the database-role upgrade above. Its
setup job runs the identity rename before applying the new roles.

**Local development.** If your dev Postgres volume predates the rename, point
`apps/backend/.env` at `nventra` / `nventra_pos` (see `.env.example`) and run
`pnpm --filter ./apps/backend db:upgrade-identity` once.

**If it reports a problem.**
- `role "nventra" already exists but DATABASE_URL's password does not log in to
  it`: a separate `nventra` role was created by hand. Remove it or fix its
  password, then restart the backend.
- To check the upgrade path yourself: `scripts/test-db-identity-upgrade.sh`
  starts a throwaway old-identity Postgres with demo data, upgrades it, and
  checks the data, the healthcheck and the login.


## Moving an unversioned install to a published release

The in-app updater refuses to replace containers tagged `latest`, `dev`, or
any other unversioned tag. It cannot establish that the replacement is newer.
Before switching manually, identify the running image IDs and the source
revision used to build them. Review the target release's database compatibility
and back up and verify both the database and uploads. Test the upgrade using a
copy of that data in a separate Compose project. If the source revision or a
supported database path cannot be established, keep the original deployment
running and validate a migration or export/import path first.

Use the published-image Compose procedure above once compatibility is verified.
Keep the original images and backup available. If migrations have run, do not
restart the old application against the changed database unless its
compatibility is documented. Use the tested recovery procedure instead.
