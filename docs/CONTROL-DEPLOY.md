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
non-commercial) are not used or recommended by default; no cloud resource is
created by anything in this repo.

## Decisions for the owner

1. **Where it runs**: which machine, and who keeps it patched and backed up.
2. **Staff-only vs customer portal reach**: staff-only can sit behind Tailscale;
   customers using the portal need a public HTTPS origin.
3. **Domain and HTTPS path** (options above) and the resulting `CONTROL_ORIGIN`.
   It is baked into cookies and the API config, so choose it before the first
   owner signs in.
4. **Off-host backup target** for dumps, `.env` and audit checkpoints.
5. **Mail go-live**: Gmail account, app password and retention days (held).
