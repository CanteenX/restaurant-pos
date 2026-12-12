# Nventra Control Center: deploy runbook

Control Center is the vendor-side service: staff dashboard and helpdesk
(`apps/control`), the customer portal, and the API (`apps/control-api`) on its
own PostgreSQL 16 database. It is **not** part of the POS. Customers never
receive it: it is not in the POS `docker-compose.yml`, `install.sh`, the CasaOS
bundle or the published POS images. Everything here lives in
[`deploy/control/`](../deploy/control/) and uses its own compose project, volumes
and images (`nventra-control-*`). A POS stack running on the same host is not
touched.

Free tier only: every component is free software run on hardware you own
(Docker, PostgreSQL, Next.js, optionally Caddy). Nothing here creates a cloud
resource or needs a paid service.

## What runs

| Service | Image | Role | Published |
| --- | --- | --- | --- |
| `postgres` | `postgres:16-alpine` | Control database, volume `control_pg_data` | no |
| `control-migrate` | `nventra-control-migrate` | one-shot: roles, prisma migrations, grants | no |
| `control-api` | `nventra-control-api` | NestJS API, port 4002 inside | no |
| `control-web` | `nventra-control-web` | Next.js UI, proxies `/api/control/v1` to `control-api` | `127.0.0.1:3802` |
| `caddy` (profile `tls`) | `caddy:2-alpine` | optional HTTPS front door | `127.0.0.1:4843` |
| `control-provision` (profile `ops`) | API image | owner-run staff provisioning | no |
| `control-audit` (profile `ops`) | API image | audit checkpoint export and verify (read-only `control_api` login) | no |
| `control-mail-inbox` / `-outbox` (profile `mail`) | API image | one-shot mail jobs, **disabled** | no |

The web container proxies `/api/control/v1/*` to the API itself
(`http://control-api:4002` over the private compose network), so the browser
only ever talks to one origin and the API is never published. `next.config.mjs`
accepts plain `http` only for loopback or that exact service name; any other
API origin must be `https`. Because the web reaches the API by service name,
an API restart (new container IP) does not strand the UI: Docker DNS resolves
`control-api` again on the next request. The web container can reach postgres
on that network but holds no database credentials.

### Database roles (least privilege)

`control-migrate` creates these on every run; nothing is shared between them.

| Role | Kind | Used by | Can do |
| --- | --- | --- | --- |
| `control_admin` | superuser (postgres image bootstrap) | `control-migrate` only | create roles, hand over the DB |
| `control_owner` | login, owns DB and `control` schema | `control-migrate` only | migrations, apply `operator/*.sql` |
| `control_api` in `control_runtime` | login | `control-api` (`CONTROL_DATABASE_URL`) | runtime grants; cannot create staff, no ownership |
| `control_portal` in `control_portal_runtime` | login | `control-api` (`CONTROL_PORTAL_DATABASE_URL`) | portal auth functions and read-only portal views |
| `control_operator` in `control_staff_operator` | login | `control-provision` | execute `control.provision_staff` only |
| `control_mail` in `control_mail_worker` | login | mail jobs | append inbound mail, leases, outbox |

`control-migrate` re-asserts `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
NOBYPASSRLS` on every login each run, and refuses passwords that are not
lowercase hex. The provisioning command and the portal and mail logins also
check at startup that they are not superusers and not members of each other's
groups (the staff `control_api` login relies on the bootstrap above). Do not
merge roles. Inside the compose network the application logins use plain TCP to
`postgres` (no TLS): acceptable on a single host whose bridge only your
containers share, not across hosts.

## Install

Requirements: Docker Engine with the compose plugin, `openssl`, a host you control.

```sh
git clone <repo> && cd <repo>/deploy/control
cp .env.example .env && chmod 600 .env
```

Fill every placeholder in `.env` (the file documents how to generate each:
`openssl rand -hex 32` for the two auth keys, `openssl rand -hex 24` for the six
database passwords). Back the secrets up somewhere safe now: losing
`CONTROL_AUTH_KEY` invalidates all sessions and forces staff 2FA re-enrolment.

`CONTROL_ORIGIN` must be the **exact HTTPS origin** users will type (no path, no
trailing slash). The API refuses to start otherwise, and session cookies are
`__Host-` prefixed and `Secure`, so signing in over plain HTTP cannot work.

```sh
docker compose up -d --build      # postgres, bootstrap, api, web
docker compose ps                 # control-api and control-web become "healthy"
docker compose logs control-migrate   # bootstrap: ... done
```

Defaults bind to `127.0.0.1`. The web UI is then at `http://127.0.0.1:3802` on
that machine, but it is only usable for sign-in through an HTTPS origin; see
the next section. First-run order is automatic: postgres healthy, then
`control-migrate`, then the API, then the web UI.

### HTTPS

Pick one. All are free.

1. **Bundled Caddy, local proof** (`CONTROL_ORIGIN=https://localhost:4843`):
   `docker compose --profile tls up -d`. Caddy uses its own local CA
   (`CONTROL_CADDY_TLS=tls internal`), so the browser warns until you trust it:
   `docker compose exec caddy cat /data/caddy/pki/authorities/local/root.crt`.
2. **Bundled Caddy, public hostname**: point a DNS name you own at the host,
   forward ports 80 and 443 to it, set `CONTROL_HOSTNAME=control.example.com`,
   `CONTROL_CADDY_TLS=` (empty: an empty value stays empty, only an unset one
   falls back to the local CA),
   `CONTROL_CADDY_HSTS=header Strict-Transport-Security max-age=31536000`,
   `CONTROL_TLS_BIND=0.0.0.0`, `CONTROL_TLS_PORT=443`,
   `CONTROL_ORIGIN=https://control.example.com`. Caddy fetches a free Let's
   Encrypt certificate. Publish port 80 too if you need the ACME HTTP challenge
   (add `"80:80"` to the caddy service); the TLS-ALPN challenge works on 443 alone.
3. **Tailscale or a Cloudflare Tunnel** (both have free tiers; check their
   current terms before relying on them): terminate TLS there and point it at
   `http://127.0.0.1:3802`. Set `CONTROL_ORIGIN` to the HTTPS name they give you.
   This needs no inbound port forwarding.
4. **Your own reverse proxy** (nginx, Traefik): forward the whole origin to
   `127.0.0.1:3802`.

**Client address and rate limits.** Sign-in rate limits key on the client
address. By default (`CONTROL_TRUSTED_PROXIES` empty) it is the socket peer
and `X-Forwarded-For` is ignored. Through `control-web` the peer is always the
web container, so **everyone shares one quota, and one caller can use it up and
lock everyone out of sign-in.** `control-web` must never be trusted: it passes a
client's own `X-Forwarded-For` through unchanged, so trusting it would let any
caller pick its own key and defeat the limit entirely.

With the bundled Caddy (option 1 or 2) you get per-client limits: Caddy routes
`/api/control/*` straight to `control-api` (not through `control-web`),
overwrites `X-Forwarded-For` with the real client, and sits at the pinned
address `CONTROL_CADDY_IP` (default `172.29.77.2`, subnet `CONTROL_SUBNET`,
dynamic addresses only from `CONTROL_IP_RANGE`, which must exclude it).
Set `CONTROL_TRUSTED_PROXIES=172.29.77.2` and the API then reads the header
from that one peer only, takes the right-most hop that is not itself trusted
and, on anything odd (malformed hop, no usable hop, every hop trusted), falls
back to the peer address, never to a client-written entry. For options 3 and 4
leave it empty: a proxy in front of port 3802 cannot be trusted per client
because the web port is also reachable directly. Anyone who can reach the web
port or `127.0.0.1:3802` directly shares the one quota. That is an owner
decision: for a public portal add edge rate limiting (Caddy rate-limit module,
Cloudflare). If you must serve staff over the internet, prefer a private
network (Tailscale) over a public endpoint.

## First owner provisioning

There is no signup and no owner bypass. The owner is created from the host with
the operator command (`apps/control-api/operator/README.md`). The password and
the enrollment proof go through **independent channels**.

```sh
# 32 random bytes as unpadded base64url. Hand this to the owner out of band.
PROOF="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
printf '{"operation":"create","email":"owner@example.com","role":"admin","password":"<12+ chars, max 72 bytes>","proof":"%s"}' "$PROOF" \
  | docker compose --profile ops run --rm -T control-provision
echo $?    # 0 and no output on success; 1 and a fixed message on rejection
```

- The first owner takes the locked system role `admin` (all grants). Valid
  `role` keys come from the database (`admin`, `manager`, `support`,
  `marketing`). An unknown key fails; a repeat fails
  without changing the account.
- Keep the JSON out of shell history and logs (`set +o history`; no `set -x`).
  Prefer streaming it from a secret manager or a file with mode 600.
- The proof expires in 10 minutes and is consumed by the first sign-in
  challenge. The owner then signs in at `CONTROL_ORIGIN`, enrols an
  authenticator and saves the recovery codes. If the proof lapsed, run the
  `rotate` operation (`{"operation":"rotate","email":"...","proof":"<new>"}`).
- Invite further staff from the UI (`cc.staff.manage`), or repeat `create`.

## Mail (held)

Live Gmail is held until the owner supplies credentials and approves
retention. The mail services are in profile `mail` and `CONTROL_MAIL_ENABLED`
defaults to `false`, so even if started they exit immediately without opening a
database or mail session. Staff invitations default to showing the link once in
the UI. To enable later, follow `apps/control-api/operator/mail-scheduler.md`
(retention procedure first), then set `CONTROL_MAIL_ENABLED=true`,
`CONTROL_GMAIL_USER`, `CONTROL_GMAIL_APP_PASSWORD` and
`CONTROL_MAIL_RETENTION_DAYS` in `.env` and schedule from the host, one inbox
and one outbox run every 2-5 minutes, never overlapping, hard-capped:

```cron
*/3 * * * * cd /opt/nventra/deploy/control && flock -n /tmp/control-inbox.lock timeout --kill-after=15s 105s docker compose --profile mail run --rm -T control-mail-inbox
1-59/3 * * * * cd /opt/nventra/deploy/control && flock -n /tmp/control-outbox.lock timeout --kill-after=15s 105s docker compose --profile mail run --rm -T control-mail-outbox
```

A timed-out send can have an ambiguous outcome: check the mailbox's Sent folder
before retrying. Keep `.env` mode 600, owned by the scheduling account.

## Backup and restore

Back up (daily, plus before every upgrade). `pg_dump` custom format, taken as the
admin inside the container, so no secret leaves it:

```sh
mkdir -p backups && umask 077
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d control -Fc' \
  > backups/control-$(date -u +%Y%m%dT%H%M%SZ).dump
```

Copy dumps **and** `.env` (it holds the auth keys) to separate, encrypted
storage off this host. A dump without `CONTROL_AUTH_KEY` restores data but
signs everyone out and forces 2FA re-enrolment.

### Audit checkpoint export

The audit log is a hash chain; a checkpoint (tip sequence and hash) vouches for
everything up to it. Export one on every backup and keep it **separately from
the database and the dump**: a checkpoint stored beside the data proves nothing
after a compromise.

```sh
./audit-checkpoint.sh export /path/on/another/disk     # writes audit-checkpoint-<utc>.json
./audit-checkpoint.sh verify /path/on/another/disk/audit-checkpoint-<utc>.json
```

The file is `{"sequence":"<n>","hash":"<64 hex>"}`, the shape
`verifyAuditCheckpoint` accepts. `verify` runs `control-audit` (profile `ops`,
the API image, as the read-only `control_api` login) which **recomputes every
event hash and previous-hash link** from sequence 1 up to the checkpoint and
compares the tip. A rewritten event, a truncated chain or a wrong database all
fail (exit 1). Run it after every restore. It proves integrity only up to the
checkpoint; events after it are not covered until you export a newer one.

### Restore

Into a fresh or the same host. Roles and grants come from `control-migrate`, the
data from the dump. **`CONTROL_VERSION` in `.env` must name the version that
wrote the dump** (the one running when you took it): `control-migrate` applies
that version's migrations and `operator/*.sql`, and a newer one here would move
the restored data forward again. The first command tells you to stop if any
image for that version is missing locally, because `docker compose run` would
otherwise build the old tag from the current (new) checkout. If the old image
was pruned, `git checkout` the matching old revision and `docker compose build`
there first. On an existing host migrate
runs only AFTER the restore, so the old version's grants never touch the newer
schema.

```sh
# Continue only if this prints nothing (every image of the old version exists):
docker compose config --images | xargs -n1 docker image inspect >/dev/null \
  || echo 'STOP: old images missing; build them from the old checkout first'
docker compose down                          # keep volumes
docker compose up -d postgres
# FRESH HOST ONLY (the roles do not exist yet; pg_restore --role needs them):
# docker compose run --rm control-migrate
docker compose exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d control -v ON_ERROR_STOP=1 -c "DROP SCHEMA control CASCADE"'
docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d control --no-owner --role=control_owner --single-transaction --exit-on-error' \
  < backups/control-<stamp>.dump
docker compose run --rm control-migrate             # re-assert grants after restore
docker compose up -d --no-build
./audit-checkpoint.sh verify <saved checkpoint>
```

Restore with the **same** `.env` secrets. Test a restore on a scratch project
(`-p`, different ports) before you need it.

## Upgrade

1. Take a backup and export an audit checkpoint (above). Note the current
   `CONTROL_VERSION`: it is your rollback tag. Keep its images on the host
   (do not `docker image prune` until the upgrade is accepted).
2. `git pull`, review the release notes for new migrations, roles, permission
   keys or env names, and diff `.env.example` against your `.env`.
3. **Pause the mail cron** (if enabled): with the new `CONTROL_VERSION` set and
   not yet built, `compose run` would try to pull an image that does not exist.
4. **Build first**, while the old version keeps serving: set the new
   `CONTROL_VERSION` in `.env` (the old tag's images stay on disk), then
   ```sh
   docker compose build
   ```
   A build does not touch running containers.
5. **Drain the old API before anything can grant new permission keys.** A new
   release may add permission keys that an old API process does not recognise
   and may reject, and an old process starting after a new one can backfill
   stale grants (#343). So do not run old and new APIs side by side (no rolling
   upgrade) and do not assign new keys until the old API is gone:
   ```sh
   docker compose stop control-web control-api      # drain: old API is gone
   docker compose run --rm control-migrate           # prisma migrate deploy + grants
   docker compose up -d
   ```
   Migrations are forward only; the pre-upgrade backup is the way back.
6. Check `docker compose ps` is healthy, sign in, resume the mail cron, then
   grant any new permission keys to roles (only now).

## Rollback

**The only supported rollback is: restore the pre-upgrade dump with the OLD
version.** Do not "just start the old tag" over a migrated database: starting
the old stack runs the OLD `control-migrate` (the API depends on it), which
re-applies the old `operator/install.sql` (replacing `control.provision_staff`)
and the old grant files on top of the newer schema, and an old API starting
after a newer one is the #343 backfill hazard. A plain `up -d` on the old tag
is acceptable only for a release that changed no migration, no `operator/*.sql`
and no permission key (check the release notes); in every other case:

1. Stop the stack: `docker compose down` (keep volumes).
2. **Set `CONTROL_VERSION` in `.env` back to the previous tag first**, before any
   restore step, and confirm both images exist:
   `docker image ls nventra-control-migrate nventra-control-api`. If a tag was
   pruned, rebuild it from the matching git revision.
3. Restore the pre-upgrade dump with that old version (steps in
   [Restore](#restore), same `.env` secrets). Every `control-migrate` in those
   steps now runs the old version against the old data.
4. `docker compose up -d --no-build`, then run `./audit-checkpoint.sh verify`
   against the pre-upgrade checkpoint.

Events written after the backup are lost; record them from the audit export if
needed.

## Operations

- Logs: `docker compose logs -f control-api control-web`.
- Restarts: `control-web` finds `control-api` by name, so restarting either one
  alone is safe. Mail jobs, provisioning and audit checks run as one-shot
  containers and do not stay up.
- Stop everything but keep data: `docker compose down`. Delete data too
  (destroys the database): `docker compose down -v`. Never run it on a stack
  you have not backed up.
- Disk: the database lives in the `control_pg_data` volume. Customer downloads
  (`windows-installer` = `OrderRestro.msix`, `windows-update` =
  `OrderRestro-update.msix`) are served read-only from the `control_downloads`
  volume; copy reviewed artifacts into it, see
  `apps/control-api/operator/portal-resources.md`:
  `docker run --rm -v <project>_control_downloads:/d -v "$PWD":/src alpine cp /src/OrderRestro.msix /d/`
  (file must be readable by uid 1000: `chown 1000:1000`).
- Portal and staff session keys: rotating `CONTROL_PORTAL_AUTH_KEY` invalidates
  activation codes and portal sessions; rotating `CONTROL_AUTH_KEY` forces staff
  2FA re-enrolment.

## Free hosting on your own hardware

| Option | Cost | Notes |
| --- | --- | --- |
| Always-on PC / mini PC / spare laptop at the office, Docker + this compose file | electricity | Simplest and the default recommendation. Needs a UPS or at least regular backups. |
| Raspberry Pi 4/5 (64-bit OS), same compose file | electricity | Images are multi-arch (Alpine Node and Postgres have arm64). Use an SSD, not an SD card, for the database. |
| Existing Windows host with Docker Desktop or WSL2 | none | Matches the mail scheduler doc (Task Scheduler). Keep it from sleeping. |
| Tailscale (free personal tier) in front | free | Staff reach Control over a private network, no public port. Customer portal users cannot, so a portal needs a public HTTPS origin. |
| Cloudflare Tunnel in front | free tier | Public HTTPS without port forwarding. Review terms; the tunnel operator can see traffic. |
| Public IP and port forward 80/443 with bundled Caddy | free | Needs a domain you own (the domain itself is the one recurring cost) and a static or dynamic-DNS name. |

Cloud free tiers (Render free web sleeps and blocks Gmail SMTP; Vercel Hobby is
non-commercial) are an alternative documented in "Free cloud hosting on
Render" below; no cloud resource is created by anything in this repo.

## Free cloud hosting on Render (web + API in one service) + Neon

The owner-chosen free cloud stack. **Prepared, not deployed**: nothing in this
repo creates a cloud resource; every step below is an owner action, taken only
after the owner's explicit go. It is separate from the POS demo: its own Render
blueprint and service, and a **new, separate Neon project** because this
database holds real business data. Never point Control at the POS demo's Neon
database, and never reuse the demo's Render service.

Web and API run in **one** Render free service, so Control uses one service's
worth of Render's 750 free instance hours a month (shared with the demo API;
see "Free-tier limits").

```
browser --HTTPS--> https://<service>.onrender.com   (one Render free web service, Docker)
                     |  Next.js web (apps/control) on $PORT, the only public port
                     |  proxy /api/control/v1, adds the proxy secret, over loopback
                     v
                   control-api on 127.0.0.1:4002 (never reachable from outside the container)
                     | TLS, DIRECT connection
                     v
                   Neon free project, region Singapore (Control only)
```

Files: [`deploy/control/render.yaml`](../deploy/control/render.yaml) (the one
service), [`deploy/control/render.Dockerfile`](../deploy/control/render.Dockerfile)
(image; last stage `render`, with `tini` as PID 1), `deploy/control/supervisor.mjs`
(starts the API, waits for its health, then starts the web; forwards
SIGTERM/SIGINT; any child exit or spawn failure stops the container so Render
restarts it; never logs environment values; the web child gets an allowlisted
environment only, so it never holds the database URLs or auth keys),
`deploy/control/xff-check.mjs` (go-live client-address gate),
[`.github/workflows/control-keepalive.yml`](../.github/workflows/control-keepalive.yml),
`apps/control/api-upstream.mjs` + `proxy.ts` (web proxy), `deploy/control/bootstrap.sh`.
The web on Vercel is a documented alternative ("Alternative: web on Vercel").

### Which database connection is used where

| Use | Connection | Why |
| --- | --- | --- |
| Bootstrap, migrations, grants, backups, provisioning (owner machine) | **Direct** host (`ep-xxx.<region>.aws.neon.tech`, no `-pooler`) | `prisma migrate deploy` and DDL need a real session. |
| Runtime (`CONTROL_DATABASE_URL`, `CONTROL_PORTAL_DATABASE_URL` on Render) | **Direct** as well | The API checks `current_user = session_user` and its own backend in `pg_stat_activity`, and uses `SET LOCAL ROLE`, advisory locks and per-request settings. These are session semantics; a transaction-mode pooler (the `-pooler` host) is not verified for them, so do not use it. The API is low traffic; cap the pool with `connection_limit=5`. |

Runtime URL shape (never commit it, never paste it into chat):
`postgresql://control_api:<RUNTIME_PW>@<direct-host>/control?schema=control&sslmode=require&connection_limit=5&connect_timeout=30`
(`connect_timeout=30` covers Neon waking from suspend). The portal URL is the
same with `control_portal` and `<PORTAL_PW>`.

### Neon: what is not available, and how bootstrap copes

The Neon project owner role (`neondb_owner`) is a member of `neon_superuser`: it
has CREATEROLE and CREATEDB but is **not** a true superuser. `bootstrap.sh`
needs nothing else. Audited statements: the Prisma migrations, `install.sql`,
`mail-worker-grants.sql` and `portal-runtime-grants.sql` use only `CREATE
SCHEMA`, tables, `SECURITY DEFINER` functions and `GRANT`/`REVOKE`; there is no
`CREATE EXTENSION`, `ALTER SYSTEM`, `COPY ... PROGRAM`, replication or
BYPASSRLS use. The one superuser-flavoured step was handing the database to
`control_owner` (`ALTER DATABASE ... OWNER` needs membership of the new owner):
for a non-superuser admin the script now grants the admin `SET` membership of
`control_owner` first (the admin holds ADMIN OPTION on the roles it created).
Do not skip handing over ownership: the API refuses runtime logins that are
members of the database owner.

Checked against PostgreSQL 16 with a CREATEROLE/CREATEDB non-superuser admin
(the role SQL of `bootstrap.sh`): the first run and an immediate re-run both
succeed, the database ends up owned by `control_owner`, every login has
SUPERUSER, CREATEDB, CREATEROLE, REPLICATION and BYPASSRLS off, and the admin
keeps only the ADMIN OPTION PostgreSQL gave it on creation (no inherited owner
privileges; the temporary `control_owner` membership is revoked on every run).
Attribute drift is repaired by a superuser admin and makes a non-superuser
admin fail loudly. PostgreSQL 16 or newer is required (`WITH SET TRUE`).

The no-Docker path (`deploy/control/bootstrap-local.sh`) was run end to end
the same way, twice, against a throwaway local PostgreSQL 16 with a simulated
Neon owner and TLS checked against a private CA (`verify-full` for psql,
`sslaccept=strict` for prisma), and then provisioned a first owner with
`node --env-file`.

Not checked against Neon itself (no cloud call was made): watch the first run
for a Neon-specific refusal and
report it instead of working around it with a superuser role.

### Runbook (owner actions, in this order)

You need accounts at Neon, Render and GitHub, and on your machine either Docker
or, without Docker, Node.js 22+, pnpm 11 and psql 16+ with a repo checkout
(steps 3 and 5 show both ways).
Generate secrets on your machine and keep them in a password manager, not in
chat, tickets or the repo.

1. **Generate the secrets** (once):
   ```sh
   openssl rand -hex 32   # CONTROL_AUTH_KEY
   openssl rand -hex 32   # CONTROL_PORTAL_AUTH_KEY  (different)
   openssl rand -hex 24   # x5: owner, runtime, portal, operator, mail database passwords (all different)
   ```
   `CONTROL_PROXY_SECRET` is **generated by Render** (`generateValue`, base64 of
   256 random bits); you never see or type it. Back up `CONTROL_AUTH_KEY` and
   `CONTROL_PORTAL_AUTH_KEY` offline: losing them signs everyone out and forces
   staff 2FA re-enrolment.
2. **Neon.** Create a **new** project (name it e.g. `nventra-control`), Postgres 16
   or newer, region **AWS Asia Pacific (Singapore)**. Create a database named
   `control`. From the connection details copy the **direct** host and the owner
   role name and password. Leave the demo's Neon project alone.
3. **Bootstrap from your machine** (roles, migrations, grants). Put this in a file
   outside the repo with mode 600, e.g. `~/secrets/control-neon.env`:
   ```sh
   # PGHOST is the DIRECT host (no -pooler). One KEY=VALUE per line, no quotes,
   # no comment after a value.
   PGHOST=ep-xxxx.ap-southeast-1.aws.neon.tech
   PGDATABASE=control
   PGSSLMODE=verify-full
   PGSSLROOTCERT=system
   CONTROL_ADMIN_USER=<neon owner role>
   CONTROL_ADMIN_PASSWORD=<its password>
   CONTROL_OWNER_PASSWORD=<hex-24>
   CONTROL_RUNTIME_PASSWORD=<hex-24>
   CONTROL_PORTAL_PASSWORD=<hex-24>
   CONTROL_OPERATOR_PASSWORD=<hex-24>
   CONTROL_MAIL_PASSWORD=<hex-24>
   ```
   Then, from the repo root:
   ```sh
   docker build -f apps/control-api/Dockerfile --target migrate -t nventra-control-migrate .
   docker run --rm --env-file ~/secrets/control-neon.env nventra-control-migrate
   ```
   `verify-full` with `PGSSLROOTCERT=system` (psql 16+) checks Neon's certificate
   and host name against your system's trusted certificates; prisma gets the
   same check (`sslaccept=strict`). If a run fails on the certificate, do not
   switch TLS off: `PGSSLMODE=require` (encrypted, certificate not checked) with
   the `PGSSLROOTCERT` line removed is the weakest allowed setting.
   It ends with `bootstrap: done`. It is idempotent: run it again before every
   deploy of a new release (the order is always **migrate, then deploy**).
   After the **first** bootstrap, check the role grants (go-live checklist below).

   **Without Docker (any OS with Node 22+, pnpm 11, psql 16+).** Same env file,
   same steps, same SQL, same order: `deploy/control/bootstrap-local.sh` checks
   your tools and the file, then runs the very script the migrate image runs
   (`deploy/control/bootstrap.sh`) with the repo's own pinned prisma. From a
   checkout of the release you are deploying, at the repo root:
   ```sh
   chmod 600 ~/secrets/control-neon.env
   pnpm install --frozen-lockfile
   sh deploy/control/bootstrap-local.sh ~/secrets/control-neon.env --check
   sh deploy/control/bootstrap-local.sh ~/secrets/control-neon.env
   ```
   `--check` validates without connecting and ends with `bootstrap: check passed`;
   the second command ends with `bootstrap: done`, and is just as safe to repeat.
   The script reads the secrets only from the file you name, never from the
   command line, and never prints them. psql and prisma start from an empty
   environment: only `PATH`, `HOME`, your locale and the keys from the file
   reach them, so stray `PG*`, `DEBUG` or `NODE_OPTIONS` settings in your shell
   cannot change the connection. It stops with a plain message if:
   - psql is older than 16 or missing (macOS: `brew install postgresql@16`,
     then put its `bin` folder on `PATH`), or Node is older than 22;
   - the file is readable by anyone but you, or has an ACL (macOS: `chmod -N`);
   - a variable is missing, unknown or set twice;
   - `PGHOST` is a pooler (`-pooler` or pgbouncer): bootstrap needs the direct host;
   - `PGSSLMODE` is missing or weaker than `require` (`disable` is accepted
     only for a local rehearsal database on `localhost`).
4. **Render.** New Blueprint from `deploy/control/render.yaml`. It creates only
   `nventra-control` (free plan, Singapore, manual deploys from the `staging` branch, so Control ships independently of POS releases on `master`) and generates
   `CONTROL_PROXY_SECRET`; `CONTROL_EDGE=render` and
   `CONTROL_REQUIRE_PROXY_SECRET=true` are preset (leave both). When asked,
   enter, as dashboard values only:
   - `CONTROL_ORIGIN` = the service's exact URL, `https://nventra-control.onrender.com`
     (no path, no trailing slash). If Render assigns a different name (it adds a
     suffix when the name is taken), set the final URL and redeploy **before the
     first owner signs in**: it is baked into cookies and the origin check.
   - `CONTROL_AUTH_KEY`, `CONTROL_PORTAL_AUTH_KEY`: the two hex values from step 1.
   - `CONTROL_DATABASE_URL` / `CONTROL_PORTAL_DATABASE_URL`: the runtime URLs above.
   - `CONTROL_PORTAL_SUPPORT_EMAIL`: optional.
   Run **Manual Deploy**. Healthy when
   `https://<service>.onrender.com/api/control/v1/health` returns `{"status":"ok"}`
   (the first request after idle takes about a minute).
5. **Provision the first owner** from your machine, through the Neon direct host
   as the dedicated operator login (only after step 4 is healthy). Put the
   operator URL in its own file with mode 600 (never on the command line), e.g.
   `~/secrets/control-operator.env`:
   ```sh
   CONTROL_OPERATOR_DATABASE_URL=postgresql://control_operator:<OPERATOR_PW>@<direct-host>/control?schema=control&sslmode=require&sslaccept=strict
   ```
   Keep `sslmode=require&sslaccept=strict` in that URL: it makes prisma check
   Neon's certificate. Then prepare the proof and the new owner's password in
   your shell. Neither ends up in shell history or in any process's argv:
   `read -s` does not echo, and `printf` is a shell builtin. The password must
   not contain `"` or `\` (they would break the JSON):
   ```sh
   PROOF="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
   printf 'New owner password (12+ chars): '; read -rs PW; echo
   ```
   **With Docker:** (this runs only the provisioning command, never migrate)
   ```sh
   docker build -f apps/control-api/Dockerfile --target runtime -t nventra-control-api .
   printf '{"operation":"create","email":"owner@example.com","role":"admin","password":"%s","proof":"%s"}' "$PW" "$PROOF" \
     | docker run --rm -i --entrypoint node --env-file ~/secrets/control-operator.env \
         nventra-control-api dist/operator/provision.js
   ```
   **Without Docker (any OS with Node 22+, pnpm 11, psql 16+).** From the same
   checkout, at the repo root, with the operator file at mode 600. Node loads
   the file itself (`--env-file`), so the URL is never on a command line.
   `env -u` drops any `CONTROL_OPERATOR_DATABASE_URL` already set in your shell,
   which would otherwise win over the file. Write `$HOME`, not `~`: the shell
   does not expand `~` after `=`.
   ```sh
   pnpm install --frozen-lockfile
   pnpm --filter ./packages/types build
   pnpm --filter ./apps/control-api build
   printf '{"operation":"create","email":"owner@example.com","role":"admin","password":"%s","proof":"%s"}' "$PW" "$PROOF" \
     | env -u CONTROL_OPERATOR_DATABASE_URL node --env-file="$HOME/secrets/control-operator.env" apps/control-api/dist/operator/provision.js
   ```
   Do not set `DEBUG` or `NODE_DEBUG` in that shell (the command refuses to run
   with them).

   Then run `unset PW`. Exit code 0 and no output means success (both ways); a
   failure prints only `Staff provisioning failed.`. The proof lasts 10 minutes;
   the owner then signs in at `CONTROL_ORIGIN`, **enrols an authenticator
   (2FA)** and saves the recovery codes (same rules as "First owner
   provisioning" above, including `rotate`).
6. **Keep-alive.** In GitHub: Settings, Secrets and variables, Actions, **Variables**
   (a variable, not a secret) `CONTROL_HEALTH_URL` =
   `https://<service>.onrender.com/api/control/v1/health`, exactly (no trailing
   slash or query string). Until it is set the workflow skips.

### Go-live checklist

- [ ] After the first bootstrap, list the role grants as the Neon admin (password
  from `~/.pgpass`, see "Backups"): `psql "host=<direct-host> dbname=control user=<neon owner role> sslmode=require" -c '\drg'`.
  Expect exactly one group per login (`control_api` in `control_runtime`,
  `control_portal` in `control_portal_runtime`, `control_operator` in
  `control_staff_operator`, `control_mail` in `control_mail_worker`) and, for the
  admin, only the `ADMIN` option on the roles it created: **no** `INHERIT` or
  `SET` membership of `control_owner`. Then run the same command with `-c '\du'`:
  **no** role may show `Superuser`. Inspect all nine bootstrap roles (`control_owner`, `control_api`, `control_portal`, `control_operator`, `control_mail`, `control_runtime`, `control_portal_runtime`, `control_staff_operator`, `control_mail_worker`) and the Neon owner role
  (the Control roles come from `deploy/control/bootstrap.sh`). Neon may list its
  own internal roles too: exempt only roles named `neon_*` or `cloud_admin` that neither the bootstrap nor you created.
  One more Neon role is exempt: `token_roles`, which Neon creates with the
  project (before the owner role; `\du` shows `Cannot login`). Accept it
  only if it is `NOLOGIN` with no other attributes, no memberships and no
  privileges:
  ```sh
  psql "host=<direct-host> dbname=control user=<neon owner role> sslmode=require" -At -c "SELECT NOT r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolbypassrls AND r.rolconfig IS NULL AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE r.oid IN (m.member, m.roleid)) AND NOT EXISTS (SELECT 1 FROM pg_shdepend d WHERE d.refobjid = r.oid) AND NOT has_database_privilege(r.oid, current_database(), 'CONNECT') AND NOT has_schema_privilege(r.oid, 'control', 'USAGE') FROM pg_roles r WHERE r.rolname = 'token_roles'"
  ```
  Expect exactly `t` (no login, no attribute, no membership either way, owns
  and is granted nothing in any database, no `CONNECT` on `control`, no
  `USAGE` on schema `control`). `f` means it changed: stop and report it.
  Any other role, or a `Superuser` flag on any role above: stop and report it.
- [ ] `https://<service>.onrender.com/api/control/v1/health` returns 200.
- [ ] The owner signed in, enrolled 2FA and saved the recovery codes.
- [ ] **HARD GATE: client address.** Render does not document its forwarding
  headers (what it was measured to forward is in "Client address and the proxy
  secret"), so prove a client cannot pick its own rate-limit address. From your
  machine, at the repo root:
  ```sh
  node deploy/control/xff-check.mjs https://<service>.onrender.com
  ```
  For staff and portal sign-in it makes 25 failed attempts, each with a
  **different non-existent** `.test` email (so the per-account limit of 8 never
  trips) and a **different forged** `X-Forwarded-For` and `True-Client-IP`. The per-address limit is
  24 per 10 minutes, so a safe edge returns **429 by attempt 25**. Only the
  app's own limiter answer counts: a 429 whose body is exactly
  `Too many attempts` with `Content-Type: text/plain`. Redirects are not
  followed: any 3xx is `inconclusive`. A 429 from anything else (for example Render's edge)
  proves nothing and gives `inconclusive`. Then a third pass, `cf-pair`, forges `True-Client-IP` and `CF-Connecting-IP` with the same value
  (the pair the web trusts) on staff sign-in: only Cloudflare's `403` (`error code: 1000`) or the app's own `429` counts as `safe`;
  all 401 is `spoofable` and anything else `inconclusive`. It prints only
  status codes and a verdict per pass, and exits 0 only when all three are
  `safe`. `spoofable`
  (exit 1, all 401) means attempts landed in different address buckets (a
  client-chosen value, or Render's changing balancer hop, was used): **do not
  go live**; report it. `inconclusive` (exit 2) means a 404/403/5xx, a network
  error or a 429 that is not the app's: fix that and run it again. Running it
  locks your own address out of sign-in for 10 minutes.
  **Re-run `xff-check` after any custom domain, DNS or proxy change** (for
  example a custom domain on the service, your own Cloudflare zone in front
  of it, or any other proxy): the measured edge behaviour holds only for the
  plain `onrender.com` path.
- [ ] Then, while the lockout is still active, first confirm that signing in
  from your own network now says `Too many attempts`, and sign in from another
  network **straight after the check**, for example a phone on mobile data with
  Wi-Fi off. The limiter bucket expires 10 minutes after its **first** attempt
  (later attempts do not extend it), so the window is shorter than 10 minutes
  after the run ends. Success shows the lockout hit only your address. If your
  own network no longer says `Too many attempts`, this proves nothing: run the
  check again first.
- [ ] `CONTROL_HEALTH_URL` is set and the keep-alive run shows `status=200`.

### Client address and the proxy secret

Sign-in rate limits key on the client address. In the combined service the API's
socket peer is the web in the same container (127.0.0.1), so the web vouches
for the client with the shared secret, as on Vercel:

- `apps/control/proxy.ts` reads `CONTROL_EDGE` and `CONTROL_PROXY_SECRET` at
  request time. For `/api/control/v1/*` it refuses (400) any path with a `.` or
  `..` segment, an encoded dot or an encoded slash, drops any client-sent
  `x-control-proxy-secret` and `x-control-client-ip`, **sets** (never appends)
  `x-control-client-ip` to the address an honoured edge vouches for, and
  **always** adds `x-control-proxy-secret` when `CONTROL_PROXY_SECRET` is set,
  then rewrites to the API (`127.0.0.1:4002` here). The secret is a request
  header to the API only: never in the build output, the page or a response.
- **`CONTROL_EDGE` selects only the client-address header** (unset by default),
  and is honoured **only on its own platform**, which sets a marker no client
  can: `render` needs `RENDER=true` (Render sets it on every service),
  `vercel` needs `VERCEL`. Anywhere else (for example a self-hosted
  `next start`, which passes any client-written header through) it is ignored,
  so a client-chosen header is never trusted.
  **Never set `RENDER` or `VERCEL` yourself on a self-hosted install** (compose,
  `next start`, any other host). They are the platform markers: with
  `CONTROL_EDGE` set (for example copied from a blueprint) either one switches
  on that platform's edge, and the web then trusts a header any client can
  write, so one person can dodge the sign-in limit or lock others out.
  - `render`: `True-Client-IP`, only when `CF-Connecting-IP` holds the same single IP
    address (IPv4 or IPv6). `X-Forwarded-For` and `X-Real-IP` are never read.
    Render's documentation does not describe its forwarding headers, so this
    rests on a measurement. **Measured on 11 Dec 2026** with a temporary
    free web service in Singapore running a header-echo image, deleted
    afterwards; requests from one machine with and without forged headers:
    - Render's edge is Cloudflare (`CF-Ray` on every request). It **overwrites**
      `True-Client-IP` and `CF-Connecting-IP` with the connecting address: a
      forged `True-Client-IP` (one or two copies) arrived replaced by the real
      address, and a forged `CF-Connecting-IP` is refused with `403`
      (Cloudflare error 1000) before it reaches the service.
    - `X-Forwarded-For` is **not** reset: whatever the client sent arrives
      first, then Render appends `<client>, <Cloudflare edge>, <Render
      balancer>`, for example `198.51.100.7,<client>, <Cloudflare edge>,
      <a private 10.x address>`. The right-most hop is one of several
      internal Render balancers (it changed between requests), the one before it is one of
      many Cloudflare edges, and the client's own entries come first, so no
      fixed position is safe. That is why the first deploy's `xff-check`
      said `spoofable`: keyed on the right-most hop, attempts spread over a
      few balancer buckets and never reached the limit.
    - `X-Real-IP` is stripped; `Forwarded` is passed through as sent.
    Anything else (either header missing, repeated, not one bare IP, or the
    two disagreeing) sends **no** client address, the fail-closed shared quota
    described below; the web then logs a fixed warning (no header values) at
    most once per 10 minutes. The go-live checklist still proves it on each
    new service.
  - `vercel`: `x-real-ip`, else the first `x-forwarded-for` entry (Vercel
    overwrites both).
  - unset, unknown (including another case) or off its platform: the web
    sends **no** client address (the secret is still sent, so the lockdown
    keeps working). The API then keys every sign-in on its peer, the web at
    127.0.0.1: **all sign-ins share ONE quota, so anyone can lock everyone
    out** with 24 failed attempts per 10 minutes. That is an emergency
    fallback for a few hours, not a safe setting; a startup warning says so
    (without values). On the compose stack, Caddy and
    `CONTROL_TRUSTED_PROXIES` do this job instead.
- The API (`apps/control-api/src/client-address.ts`) uses `x-control-client-ip`
  **only** when `x-control-proxy-secret` equals its own `CONTROL_PROXY_SECRET`
  (constant-time compare over SHA-256 digests) and the value is one bare IP
  address. Anything else falls back to the peer rules unchanged.
- Both sides refuse to start (or build) with a `CONTROL_PROXY_SECRET` shorter
  than 32 printable characters. Errors never print the value.

**Lockdown (`CONTROL_REQUIRE_PROXY_SECRET`).** Off by default, so the compose
and self-host stacks are unchanged; both blueprints set it to `true`. Accepted
values are exactly `true`/`1` and `false`/`0`; anything else, or `true` without
a valid `CONTROL_PROXY_SECRET`, refuses to start. When on, the API answers
**every** request that does not carry a matching `x-control-proxy-secret` with
a fixed `404 {"statusCode":404,"message":"Not Found"}` before routing, body
parsing or any database work. The response looks like an ordinary not-found
and never names the secret, though a determined caller may still infer that
a gate exists from its fixed body. The one exception is
`GET /api/control/v1/health` written exactly; a trailing slash, other case,
encoded or dot-segment form, or any query string is refused too. In the combined
service the API is loopback-only anyway, so this is defence in depth: every
request through the web carries the secret, and nothing else can reach the API.

**Rotating the secret.** Combined service: in the Render dashboard regenerate
(or replace) `CONTROL_PROXY_SECRET` and redeploy; web and API read the same
value, so there is no window. For the Vercel alternative use the two-secret
window: the API also accepts the optional `CONTROL_PROXY_SECRET_PREVIOUS` (same
rules, needs a current secret, constant-time compare):

1. Render: set `CONTROL_PROXY_SECRET_PREVIOUS` to the **old** value and
   `CONTROL_PROXY_SECRET` to the **new** value, then Manual Deploy.
2. Vercel: set `CONTROL_PROXY_SECRET` to the new value and redeploy.
3. Render: delete `CONTROL_PROXY_SECRET_PREVIOUS` and Manual Deploy.

### Alternative: web on Vercel

Kept working, not the primary path. Apply `deploy/control/render-api-only.yaml`
**instead of** `render.yaml` (never both): it creates `nventra-control-api`, the
API alone (image `apps/control-api/Dockerfile`, last stage `cloud`), with the
lockdown on. The differences from the runbook above:

- Generate `CONTROL_PROXY_SECRET` yourself (`openssl rand -hex 32`) and enter
  the **same** value on Render and Vercel.
- Vercel: import the repo as a **new** project, Root Directory `apps/control`
  with "Include files outside the root directory" on, Framework Next.js, Node 22,
  Install command `cd ../.. && pnpm install --frozen-lockfile`, Build command
  `cd ../.. && pnpm --filter @nventra/types build && pnpm --filter @nventra/control build`,
  Production branch `master`. Production env: `CONTROL_EDGE=vercel`,
  `CONTROL_API_UPSTREAM=https://<api-service>.onrender.com` (used at build
  time; redeploy after setting it) and `CONTROL_PROXY_SECRET`.
- `CONTROL_ORIGIN` on Render is the exact Vercel production origin.
- Vercel Hobby is for **non-commercial** use under Vercel's terms; Control is a
  business tool, so that is the owner's call.

### Free-tier limits

- **Render free**: a free web service spins down after 15 minutes without
  traffic and takes about a minute to wake. The workspace has **750 free
  instance hours a month, shared with the POS demo API**; spun-down time is
  free. The keep-alive pings only **07:00-24:00 IST**, every 10 minutes: 17 h a
  day, **about 527 h** in a 31-day month for Control, leaving **about 220 h**
  for the demo (less if people use Control at night, since any request wakes it
  for at least 15 minutes). Web and API share the one instance (0.1 CPU,
  512 MB), so there is one service's worth of hours, not two. Do not widen the
  keep-alive. The disk is **ephemeral**: nothing may be stored on it, which is
  why the portal download directory is left unset (installer downloads are off
  in the cloud) and why all state is in Neon. Outbound SMTP is blocked, so the
  mail jobs cannot run here. Render may restart a free service at any time.
- **Neon free**: limited storage and monthly compute hours, and the compute
  auto-suspends when idle. The keep-alive ping does not touch the database
  (the liveness route returns a constant), so the database can still sleep and
  the first real request after a pause adds a short wake-up. Limits change:
  check Neon's current free plan before relying on a number.
- Both can change plans or limits; the stack stays free only while it
  stays inside them.

### Data residency (DPDP)

Control stores customer business and contact data (and portal accounts, tickets
and billing records). With this stack the primary copy is in **Neon Singapore**
(outside India) and the web and API run in Render Singapore (with the Vercel
alternative, Vercel serves the web from its edge). Under India's DPDP Act,
transfer outside India is not prohibited
by default, but the owner should confirm with counsel that this meets their
customer contracts and any sector rules, and keep the choice documented. If an
India-region host is required later, the same images and runbook apply with a
different database and API host. See also `COMPLIANCE-INDIA.md`.

### Backups (from the owner's machine)

Neon's own point-in-time restore window on the free plan is short; do not rely
on it alone. Schedule (cron or launchd) a dump from your machine as
`control_owner` over the direct host, to storage off Neon and Render (and Vercel).
Keep the password in `~/.pgpass` (mode 600), not on the command line, where
other local users and process listings could see it, and not in shell history:
read it without echo, then write the file once (or edit `~/.pgpass` in an editor):

```sh
umask 077
read -rs OWNER_PW                      # type the password; nothing is echoed or saved in history
printf '%s:5432:control:control_owner:%s\n' '<direct-host>' "$OWNER_PW" >> ~/.pgpass   # printf is a builtin
unset OWNER_PW
pg_dump -Fc "host=<direct-host> dbname=control user=control_owner sslmode=require" \
  > control-$(date -u +%Y%m%dT%H%M%SZ).dump
```

Use a `pg_dump` at least as new as the Neon server major version. Also export an
**audit checkpoint** with every dump and keep it off-provider and separate from
the dump (`audit-checkpoint.sh` drives the compose stack, so use the same query
directly):

```sh
psql "host=<direct-host> dbname=control user=control_owner sslmode=require" -X -A -t -c \
  "SELECT format('{\"sequence\":\"%s\",\"hash\":\"%s\"}', sequence, event_hash) FROM control.audit_event ORDER BY sequence DESC LIMIT 1" \
  > audit-checkpoint-$(date -u +%Y%m%dT%H%M%SZ).json
```

(An empty result means no audit events yet.) Also keep the two auth keys and the
database passwords backed up offline. After any restore, verify the saved
checkpoint against the restored database.

### Upgrade and rollback in the cloud

Upgrade: take a dump and a checkpoint, then create a **Neon branch** (or note a
restore point) as a free pre-migration snapshot. **Suspend** the Render service
(drains the old version; do not run old and new side by side), run the migrate
container (step 3), Manual Deploy the new commit, check health, sign in, only
then grant new permission keys.

Rollback is the same as the compose runbook: **restore the pre-upgrade backup
with the OLD version**. Restore the pre-upgrade dump, or the Neon branch/restore
point taken before migrate, into the database, deploy the old commit on Render
(Manual Deploy of the previous commit; with the Vercel alternative also the
matching old web build on Vercel), then verify the saved checkpoint.
Migrations are forward only, so do not roll the application back without
restoring the data; events written after the snapshot are lost.

### Mail job (held)

Mail stays disabled (`CONTROL_STAFF_INVITE_MAIL_ENABLED=false`, no mail env on
Render). Render free cannot send SMTP and has no cron or jobs. When the owner
approves Gmail and retention (see "Mail (held)" above), run the two one-shot jobs
from a **GitHub Actions cron** workflow (every 5 minutes at best, and GitHub may
delay it), with `CONTROL_MAIL_ENABLED`, `CONTROL_MAIL_DATABASE_URL` (login
`control_mail`, Neon direct host), `CONTROL_GMAIL_USER`,
`CONTROL_GMAIL_APP_PASSWORD` and `CONTROL_MAIL_RETENTION_DAYS` as **GitHub
secrets**, running `node dist/helpdesk/mail/mail-main.js inbox` and then `outbox`
from the built API. That workflow is deliberately not in the repo yet, and
the keep-alive workflow needs no secrets.

## Decisions for the owner

1. **Where it runs**: which machine, and who keeps it patched and backed up.
2. **Staff-only vs customer portal reach**: staff-only can sit behind Tailscale;
   customers using the portal need a public HTTPS origin.
3. **Domain and HTTPS path** (options above) and the resulting `CONTROL_ORIGIN`.
   It is baked into cookies and the API config, so choose it before the first
   owner signs in.
4. **Off-host backup target** for dumps, `.env` and audit checkpoints.
5. **Mail go-live**: Gmail account, app password and retention days (held).
