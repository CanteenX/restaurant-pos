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
| `control-web` | `nventra-control-web` | Next.js UI, shares the API's network namespace | `127.0.0.1:3802` |
| `caddy` (profile `tls`) | `caddy:2-alpine` | optional HTTPS front door | `127.0.0.1:4843` |
| `control-provision` (profile `ops`) | API image | owner-run staff provisioning | no |
| `control-mail-inbox` / `-outbox` (profile `mail`) | API image | one-shot mail jobs, **disabled** | no |

The web container proxies `/api/control/v1/*` to the API itself, so the browser
only ever talks to one origin and the API is never exposed. (It joins the API's
network namespace because `next.config.mjs` accepts plain `http` only for a
loopback API; this keeps that check intact.)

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

The API and the provisioning command verify at startup that these logins are
not superusers and not members of each other's groups. Do not merge roles.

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
   `CONTROL_CADDY_TLS=` (empty), `CONTROL_TLS_BIND=0.0.0.0`, `CONTROL_TLS_PORT=443`,
   `CONTROL_ORIGIN=https://control.example.com`. Caddy fetches a free Let's
   Encrypt certificate. Publish port 80 too if you need the ACME HTTP challenge
   (add `"80:80"` to the caddy service); the TLS-ALPN challenge works on 443 alone.
3. **Tailscale or a Cloudflare Tunnel** (both have free tiers; check their
   current terms before relying on them): terminate TLS there and point it at
   `http://127.0.0.1:3802`. Set `CONTROL_ORIGIN` to the HTTPS name they give you.
   This needs no inbound port forwarding.
4. **Your own reverse proxy** (nginx, Traefik): forward the whole origin to
   `127.0.0.1:3802`.

Rate limits key on the socket peer, so everyone behind one proxy shares one
quota, and `X-Forwarded-For` is ignored by design. Keep the stack reachable only
through the proxy (leave `CONTROL_BIND=127.0.0.1`). If you must serve staff over
the internet, prefer a private network (Tailscale) over a public endpoint.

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
`verifyAuditCheckpoint` accepts. `verify` checks the stored event hash at that
sequence against the live database. Run it after every restore. It confirms the
prefix by its hash link; recomputing the whole chain is the library function
`verifyAuditCheckpoint` in `apps/control-api/src/audit/audit.ts` (no operator
command exposes it yet).

### Restore

Into a fresh or the same host. Roles and grants come from `control-migrate`, the
data from the dump.

```sh
docker compose down                          # keep volumes
docker compose up -d postgres
docker compose run --rm control-migrate      # roles, schema, grants (idempotent)
docker compose exec -T postgres sh -c \
  'psql -U "$POSTGRES_USER" -d control -v ON_ERROR_STOP=1 -c "DROP SCHEMA control CASCADE"'
docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d control --no-owner --role=control_owner --exit-on-error' \
  < backups/control-<stamp>.dump
docker compose run --rm control-migrate      # re-assert grants after restore
docker compose up -d
./audit-checkpoint.sh verify <saved checkpoint>
```

Restore with the **same** `.env` secrets. Test a restore on a scratch project
(`-p`, different ports) before you need it.

## Upgrade

1. Take a backup and export an audit checkpoint (above). Note the current
   `CONTROL_VERSION`.
2. `git pull`, review the release notes for new migrations, roles or env names,
   and diff `.env.example` against your `.env`.
3. **Drain the old API before anything can grant new permission keys.** A new
   release may add permission keys that an old API process does not recognise
   and may reject, and an old process starting after a new one can backfill
   stale grants. So do not run old and new APIs side by side (no rolling
   upgrade) and do not assign new keys until the old API is gone:
   ```sh
   docker compose stop control-web control-api      # drain: old API is gone
   ```
4. Build and migrate: set a new `CONTROL_VERSION` in `.env`, then
   ```sh
   docker compose build
   docker compose run --rm control-migrate           # prisma migrate deploy + grants
   docker compose up -d
   ```
   Migrations are forward only; the pre-upgrade backup is the way back.
5. Check `docker compose ps` is healthy, sign in, then grant any new
   permission keys to roles (only now).

## Rollback

Application only (no migration ran, or the migrations were backward compatible):
set `CONTROL_VERSION` back to the previous tag in `.env`, `docker compose up -d`
(the old images are still on the host unless you pruned them).

If a migration ran, the schema moved and the old API may not understand it.
Stop the stack, restore the pre-upgrade dump (steps above, same `.env`), start
the old tag, and run `./audit-checkpoint.sh verify` against the pre-upgrade
checkpoint. Events written after the backup are lost; record them from the
audit export if needed.

## Operations

- Logs: `docker compose logs -f control-api control-web`.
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
