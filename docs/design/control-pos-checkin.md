# Design: opt-in POS check-in to Nventra Control

Status: **DRAFT, awaiting independent security review and owner approval.** No feature code is written until both happen.
Author: Claude, 11 Dec 2026. Base: `origin/staging` 3e0efd7.

## 1. Decision and scope

The owner decided on 11 Dec 2026: "Opt-in check-in: each POS can send version, health and update status to Control, off by default, with no customer data. Control shows the fleet and which installs are outdated. No remote control yet."

The standing decisions still apply:

- No licences, entitlements or POS gating. An install works fully whether Control is reachable or not.
- Check-in is never a kill switch.
- No resellers. Free tier and owner hardware only.

The 18 Nov check-in (#270) was retired because it belonged to signed licences and entitlement checks: it was a licence check-in. This design shares nothing with it. Control can never change what a POS does. The POS reads nothing from a Control response except scheduling hints and status codes.

**In scope:**

- POS settings to pair, preview, send and disable.
- A small signed telemetry push.
- A public Control ingest endpoint.
- A staff fleet view, with outdated, unhealthy and silent filters.
- Enrolment codes, revocation and audit.

**Out of scope:**

- Remote actions of any kind, including triggering updates.
- Pushing messages to the POS.
- Customer-portal fleet view (open question Q6).
- Automatic "latest release" discovery by Control (Phase 2 candidate).
- Any data from inside the restaurant's business.

## 2. What the code does today (facts this design relies on)

| Area | Fact | Where |
|---|---|---|
| App version | `APP_VERSION` is baked in at image build (`ARG APP_VERSION=dev`). It is read in `UpdateService.checkForUpdate` and falls back to `dev`. | `apps/backend/Dockerfile:90`, `apps/backend/src/system/update.service.ts:85` |
| Update status | The updater sidecar keeps `{state, version, error, step, rolledBackTo}` **in memory only**. `state` is one of idle, pulling, restarting, done, error, rolled_back or rollback_failed. The backend proxies it and returns `unavailable`/`unknown` when the sidecar is missing or unreachable. The updater image is `:latest` and reports **no version of its own**. | `updater/server.js:7,138,394`, `update.service.ts:181` |
| Health | `GET /health` returns `{status:'ok'}` and does not check the DB. | `apps/backend/src/app.controller.ts` |
| Backups | S3 `Backup` rows (status, verifiedAt) and the `LocalBackupConfig` singleton (lastSuccessAt, lastFailureAt). Both are instance-wide. | `schema.prisma:533-600`, `local-backup.service.ts:173` |
| Instance-wide config | Singleton-row pattern (`id = "singleton"`), e.g. `BackupConfig` and `LocalBackupConfig`. | `schema.prisma` |
| Sync | Every model must be classified as synced or `LOCAL_TABLES`, and `tables.spec.ts` fails on an unclassified model. The sync `deviceId` and `hostname()` exist, and this design must **not** reuse them. | `apps/backend/src/sync/tables.ts`, `sync.service.ts:455` |
| POS permissions | Registry in `packages/types/src/permissions.ts`. OWNER and ADMINISTRATOR both default to every key except `EXPLICIT_GRANT_PERMISSIONS`. `system.update` already exists. | `permissions.ts:49,102` |
| Scheduling | `@nestjs/schedule` `@Cron` is used already (outbox, local backup). | `local-backup.service.ts:251` |
| Control API | NestJS under `/api/control/v1`. JSON body is capped at 8 KiB. A path-prefix middleware demands `Origin == CONTROL_ORIGIN` on writes and is intended for **private** staff access. | `apps/control-api/src/bootstrap.ts` |
| Control limits | `control.auth_limit` uses HMAC-keyed buckets: per socket peer and per account, 10-minute windows. Forwarded headers are ignored. | `staff-auth.ts:38-56` |
| Control audit | `control.append_audit_event(...)` runs in the domain transaction and builds a hash chain. `actor_type` is one of staff, service, system or customer (constraint widened once already). | `audit.ts`, migration `20261119160000` |
| Control roles | Runtime login inherits `control_runtime` with column-level grants. Separate worker group precedent: `control_mail_worker`. Roles are seeded data, and Admin is a locked system role. | migrations `…registry`, `…staff_roles`, `operator/mail-worker-grants.sql` |
| Control grants parsing | `readControlGrants` returns `null` (deny all) if a grant set contains an **unknown key**, so a new `cc.fleet.*` key breaks staff on any older running API instance. | `packages/types/src/permissions.ts` |
| Registry | `business` (uuid, display_name) and `outlet` (uuid, business_id, display_name, time_zone). Composite-FK precedent: `outlet_service_term`. | `control-api/prisma/schema.prisma` |

## 3. Payload (allow-list)

The body is one JSON object, validated by a shared **strict** Zod schema in `packages/types/src/control-fleet.ts`. Unknown keys are rejected on both sides. Every string is either an enum or matches a tight regex. **No free text exists in the payload.** The limit is 4 KiB on the wire.

```jsonc
{
  "v": 1,                                   // payload schema version
  "installId": "6f0c…-uuid",                // Control-assigned at enrolment
  "seq": 418,                               // strictly increasing per install
  "sentAt": "2026-12-11T09:30:00Z",         // POS clock, informational
  "app":     { "version": "1.1.2" },        // /^(dev|\d{1,3}\.\d{1,3}\.\d{1,3})$/
  "updater": { "present": true, "version": "1.2.0", "state": "rolled_back",
               "targetVersion": "1.2.0", "rolledBackTo": "1.1.2" },
  "db":      { "schemaVersion": "20261210095000_report_schedule_creator",
               "failedMigrations": 0, "postgresMajor": 16 },
  "health":  { "overall": "degraded", "database": "ok", "diskFree": "lt5",
               "writerGuard": "held" },
  "uptime":  "1d_7d",
  "platform":{ "os": "linux", "arch": "arm64", "installKind": "casaos" },
  "backup":  { "s3": "none", "local": "1d_3d", "lastAttemptFailed": false }
}
```

| Field | Values | Why it is needed |
|---|---|---|
| `v`, `installId`, `seq`, `sentAt` | int, uuid, int, ISO time | Routing, replay and clone detection (§5). `sentAt` only displays clock skew. |
| `app.version` | semver or `dev` | The core ask: which installs are outdated. |
| `updater.present` / `version` | bool, semver or null | Shows whether an install *can* self-update. Old updaters give `null`, and a new `UPDATER_VERSION` build arg adds `version` to `/v1/status`. |
| `updater.state` | the updater enum plus `unknown` and `unavailable` | Failed or rolled-back updates are the most actionable support signal. The `error` and `step` strings are **dropped**, because they carry container names and messages that may include host details. |
| `updater.targetVersion`, `rolledBackTo` | semver or null | Says which version failed. |
| `db.schemaVersion` | latest applied Prisma migration name (code-defined, regex `^\d{14}_[a-z0-9_]{1,64}$`) | Detects "one migration ahead" after a failed update (seen in the 25 Nov QA, F1). |
| `db.failedMigrations` | int 0–99 | Count of `_prisma_migrations` rows that started but never finished. |
| `db.postgresMajor` | int | Needed to plan Postgres upgrades. |
| `health.*` | small enums | `database` is ok or slow (a timed `SELECT 1`). `diskFree` is a bucket (`gt20`, `5_20`, `lt5`, `unknown`) on the uploads/backup volume. `writerGuard` is held, contended or n/a, from the #391 single-writer lock. `overall` is derived. |
| `uptime` | `lt1h`, `1h_1d`, `1d_7d`, `gt7d` | Shows crash loops. Bucketed so nobody can infer opening hours or restart times. |
| `platform.os` / `arch` | linux, win32 or darwin; x64 or arm64 | Release and packaging priorities. |
| `platform.installKind` | docker, casaos, deb, rpm, windows or unknown | Comes from a new optional `NVENTRA_INSTALL_KIND` env set by each packager (none sets it today). Support needs it to give the right upgrade steps. |
| `backup.s3` / `local` | `none`, `lt1d`, `1d_3d`, `3d_7d`, `gt7d` | Age of the last verified or successful backup. An install with no recent backup is the biggest data-loss risk. **Optional group** (owner question Q2). |
| `backup.lastAttemptFailed` | bool | Same purpose as the backup ages. |

**Never sent (explicit deny-list, enforced by the strict schema and a test):**

- Restaurant, legal, branch or outlet names, branch count, GSTIN, addresses, phone numbers, timezone, locale and currency.
- Any customer, order, sales, payment, menu, stock, staff or user data, including counts.
- Hostname, sync device id, `PUBLIC_URL`, IP addresses, env values, file paths and free-text error messages.
- Any identifier that exists outside this feature.

The only link to a business is the enrolment, held on the Control side.

Control necessarily sees the source IP at the TCP level. It uses that IP only as an HMAC-hashed, 10-minute rate-limit bucket. It never stores the IP with an install or a check-in, and never logs it in application logs (§5.5).

## 4. Enrolment and pairing (no licence)

### 4.1 Flow

1. **Staff issue a code.** A staff member holding `cc.fleet.enrol`, verified within the last 10 minutes, opens a business (and optionally one outlet) and clicks *Create POS pairing code*. Control generates 80 random bits shown as `NVX-XXXX-XXXX-XXXX-XXXX` (Crockford base32, no ambiguous characters).
   - Control stores only `SHA-256(code)`, with a 24-hour expiry and single use. It shows the code once.
   - It writes the audit event `fleet.code.issued`.
   - Staff can revoke an unused code (`fleet.code.revoked`). The code reaches the owner by phone or email, not through Control.
2. **The owner pairs the POS.** The restaurant owner opens *Settings → Nventra Control*. The page shows:
   - the fixed Control URL (read-only),
   - the exact preview of the payload (§7),
   - a consent checkbox stating what is sent.

   The owner enters the code and clicks *Pair*.
3. **The POS sends the request.** The POS generates an **Ed25519 key pair** (`crypto.generateKeyPairSync('ed25519')`) and POSTs `/fleet/v1/enrol` with `{code, publicKey, payload}`. `payload` has the same shape as a check-in, minus `installId` and `seq`.
4. **Control enrols the install.** In one transaction Control:
   - checks that the code's digest exists, is unexpired, unconsumed, unrevoked and its business is not archived,
   - consumes the code,
   - creates `fleet_install` with a **server-generated** `installId` and the public key,
   - stores the first snapshot,
   - appends `fleet.install.enrolled` (new actor type `install`).

   It returns `{installId, businessDisplayName, outletDisplayName|null}`. The names are shown to the owner only to confirm the right record.
5. **The POS stores the link.** The POS saves `installId`, the public key and the **sealed** private key (§4.3), sets `seq = 1` and `enabled = true`, and writes an `AuditLog` row `control_link.paired` naming the owner.

Every failure returns the same body, `{error:"invalid_code"}`, with HTTP 400. Control does not reveal whether a code was wrong, expired or already used.

### 4.2 Why an Ed25519 key per install rather than a bearer token or HMAC

- **Control stores only public keys.** A Control DB leak or backup leak cannot be used to impersonate installs. That is the main reason over a bearer token or shared HMAC secret, which Control would have to store recoverably or hash, and which would still travel on every request.
- **Possession is provable.** Each request is signed, so a leaked request log or proxy log reveals no credential.
- **No new dependency.** Node's built-in `crypto.sign(null, data, key)` does it, and verification costs about 50 µs, which is cheap enough to run before any DB work besides one key lookup.

### 4.3 Storing the key on the POS

- **Where the key lives.** The private key lives in the new singleton `control_link` row. It is sealed with AES-256-GCM using `HKDF-SHA256(JWT_SECRET, salt=installId, info="nventra-control-link-v1")`. A **DB-only** leak, such as a stolen S3 or USB backup, therefore does not expose a usable key.
- **Moving to another host.** If the DB is restored onto a host whose `JWT_SECRET` differs, unsealing fails. The POS then shows *"This Control link belongs to another server. Pair again."* and stops sending.
- **Rotating `JWT_SECRET`** unpairs the install the same way, and the docs say so.
- **Sync.** `control_link` is added to `LOCAL_TABLES` so sync never copies it to HQ or a branch. The existing spec forces this classification.

### 4.4 Reinstall, restore and cloned databases

| Case | What happens |
|---|---|
| Fresh reinstall (new DB) | No link. The owner pairs again with a new code. The old install row goes *silent*. Staff can mark it *replaced by* the new install, which links the two rows and hides the old one from the silent list. |
| Restore of an older backup, same host | The sealed key still opens, but `seq` is lower than Control's `last_seq`, so Control answers `409 sequence_conflict`. The POS stops and shows *"Restored from a backup: pair again to resume sending."* Control flags the install `conflict`. One re-pair (with a new code) resolves it. Owner question Q3 asks whether this friction is acceptable. |
| Full clone (DB and `.env` copied to a second box) | Both copies hold the key, and both advance from the same `seq`. The first copy to fall behind gets `409 sequence_conflict`, and Control marks the install `conflict` and rejects further check-ins on that key until staff or the owner re-pair. Neither POS is affected functionally. |
| DB copied without `.env` | Unsealing fails and the POS asks for a re-pair (§4.3). |

### 4.5 Key rotation and revocation

- **Rotation** happens every 90 days, or when Control replies `rotateKey: true`. The POS makes a new key pair and POSTs `/fleet/v1/rotate` with `{newPublicKey}`. The request is signed with the old key, and the new key also signs the body (proof of possession). Control swaps the key atomically, bumps `key_version` and writes the audit event `fleet.install.key_rotated`. If the response is lost, the POS keeps both keys and retries with the old one, and Control accepts the identical rotation idempotently.
- **Staff revocation:** a staff member with `cc.fleet.manage`, recently verified, revokes an install with a reason code (`fleet.install.revoked`). Later check-ins get `401 revoked`. The POS turns sending off, keeps the reason and shows *"Nventra removed this link. Your POS is not affected."*
- **Owner disable:** see §7.

## 5. Transport, auth and abuse controls

### 5.1 Request

`POST {CONTROL_CHECKIN_URL}/fleet/v1/checkin` with:

- `Content-Type: application/json`
- the body (≤ 4 KiB)
- header `X-Nventra-Signature: v1=<base64url Ed25519 sig>`

The signed message is:

```
"nventra-fleet-v1\n" + METHOD + "\n" + PATH + "\n" + installId + "\n" + seq + "\n" + SHA256(body)
```

`installId` and `seq` are repeated inside the body, and Control requires the two copies to match.

- **HTTPS only.** The URL comes from env or the build (default: Nventra's ingest host) and is **not settable from the UI**, which prevents SSRF towards the LAN and silent redirection by a settings-level user. The POS refuses any non-`https:` URL. The exception is `NVENTRA_CONTROL_ALLOW_INSECURE_LOCALHOST=1` for `localhost`, which is only allowed when `NODE_ENV=test`.
- **TLS.** Node's default CA verification, no custom CA option and `redirect: 'error'`.
- **Limits.** 10 s timeout. The POS reads at most 4 KiB of response.
- **Replay protection.** `seq` must be greater than `last_seq`; Control updates it atomically with a conditional `UPDATE … WHERE last_seq < $seq`. A replayed request carries an old `seq`, so Control rejects it without affecting the conflict state, provided its signature and body are byte-identical to the last accepted request. Control keeps the last body hash for that comparison. Any other valid-signature stale `seq` is evidence of a clone, so Control flags `conflict` (§4.4).
- **Clocks.** `sentAt` is never used for acceptance because offline boxes drift. It is only displayed as skew.

### 5.2 Response

`200 {ok:true, nextAfterSec, rotateKey}`. The POS clamps `nextAfterSec` to between 1 h and 48 h. Errors are code-only: `invalid_request`, `unauthorized`, `revoked`, `sequence_conflict`, `unsupported_schema`, `rate_limited` (with `Retry-After`).

The POS **never shows or acts on server-provided text** and ignores unknown fields. There is no command channel.

### 5.3 Public exposure of Control

- **Today.** Control's staff API is meant for private access.
- **Separate process.** Ingest therefore runs as a **separate process**, `apps/control-api/src/ingest-main.ts`. It has its own port (`CONTROL_INGEST_PORT`), its own DB login (role `control_fleet_ingest`), only the fleet ingest controller, no cookies and no staff or portal routes.
- **Public path.** Only `/fleet/v1/*` on that process is published through the reviewed TLS endpoint. The staff API stays private.
- **Failure isolation.** If ingest is attacked or down, staff Control keeps working, and so does every POS.
- **Parsing.** Content-Type must be JSON. The body is capped at 4 KiB before parsing, and parse errors return a bare 400 with no echoed text. Validation is strict Zod. Signatures are verified before any write.

### 5.4 Rate limits

Limits are counted in a new `control.fleet_limit` table with the same pattern as `auth_limit`, but separate, so ingest floods cannot lock out staff logins.

| Bucket | Limit | Response |
|---|---|---|
| Enrol per peer | 10 per 10 min | 429 |
| Enrol, global | 60 per 10 min | 429; also alert staff in the fleet view header |
| Check-in per install | 6 per hour (accept, coalesce) | 429 with `Retry-After` |
| Check-in and rotate, global | 3,000 per 10 min (tune after the pilot) | 429 |
| Unknown install or bad signature per peer | 30 per 10 min | 429 |

- **Unknown installs.** An unknown `installId` returns the same 401 as a bad signature, and Control runs a dummy verify on a fixed key to keep timing uniform.
- **Proxies.** Behind a tunnel or reverse proxy every peer is the proxy. Per-install and global limits are the primary defence, and per-peer limits only use a forwarded address when `CONTROL_INGEST_TRUSTED_PROXY` names the proxy's socket address (Q5).

### 5.5 What Control stores, and retention

- **Latest snapshot.** Control keeps the latest snapshot per install, as typed columns (not jsonb), for as long as the install row exists.
- **History.** One row per accepted check-in, holding only the changing fields (version, update state, health overall, backup buckets). Proposed retention is **90 days**, purged by a daily job.
- **Revoked or replaced installs.** The snapshot and history are deleted **180 days** after revocation. The install row and its audit events remain, because the audit is append-only. Both durations are owner question Q4.
- **IP addresses** are only kept in HMAC-hashed limit buckets, which expire after 10 minutes.

## 6. Control side

### 6.1 Schema (one additive migration, `control` schema)

```
fleet_enrolment_code(id uuid pk, business_id uuid, outlet_id uuid null, code_sha256 char(64) unique,
  created_by uuid, created_at, expires_at, consumed_at null, consumed_install_id uuid null,
  revoked_at null, revoked_by uuid null,
  FK (business_id, outlet_id) → outlet(business_id, id) [when outlet_id not null], FK business)
fleet_install(id uuid pk, business_id uuid, outlet_id uuid null, public_key bytea(32),
  key_version int, status text CHECK (active|revoked|conflict), enrolled_at, enrolment_code_id uuid,
  last_seq bigint, last_body_sha256 char(64), last_seen_at, revoked_at, revoked_by,
  revoke_reason text CHECK (staff|owner_disabled|conflict|replaced), replaced_by uuid null,
  staff_label varchar(80) null)
fleet_checkin_latest(install_id pk fk, received_at, app_version, updater_present, updater_version,
  update_state, update_target, rolled_back_to, schema_version, failed_migrations, postgres_major,
  health_overall, health_database, disk_free, writer_guard, uptime_bucket, os, arch, install_kind,
  backup_s3, backup_local, backup_failed, sent_at, payload_version)
fleet_checkin_history(install_id, received_at, app_version, update_state, health_overall,
  backup_s3, backup_local)  -- index (install_id, received_at desc); purge > 90 d
fleet_release_policy(id 'singleton', latest_version, minimum_supported_version, updated_by, updated_at)
fleet_limit(bucket pk, attempts, expires_at)
```

`audit_event.actor_type` gains `install`. `subject_type` values are `fleet_code`, `fleet_install` and `fleet_release_policy`.

**SQL grants:**

- `control_runtime` (staff):
  - SELECT on all fleet tables.
  - INSERT on `fleet_enrolment_code`, plus UPDATE on its revoke columns.
  - UPDATE on `fleet_install` `(status, revoked_at, revoked_by, revoke_reason, replaced_by, staff_label)`.
  - INSERT and UPDATE on `fleet_release_policy`.
- `control_fleet_ingest` (new NOLOGIN group, a separate login inherits it):
  - SELECT and UPDATE on `fleet_enrolment_code` `(consumed_at, consumed_install_id)`.
  - INSERT on `fleet_install`, plus SELECT `(id, public_key, key_version, status, last_seq, last_body_sha256)`.
  - UPDATE on `fleet_install` `(last_seq, last_body_sha256, last_seen_at, status, public_key, key_version, revoke_reason)`.
  - INSERT, UPDATE and SELECT on the snapshot tables. INSERT and DELETE on `fleet_checkin_history` (the purge).
  - The limit table.
  - EXECUTE on `append_audit_event`.
  - **No** access to staff, portal, billing, tickets or business columns other than `business.archived` and the display names needed for the enrol response.
- DB triggers enforce that ingest can only change `status` towards `conflict` or `revoked` (with reason `owner_disabled`), and never back to `active`.

### 6.2 Staff permissions (data, per the 20 Nov decision)

| Key | Grants | Default roles |
|---|---|---|
| `cc.fleet.read` | Fleet list, install detail, history | Admin, Manager, Support |
| `cc.fleet.enrol` | Create and revoke pairing codes (needs verification within 10 min) | Admin, Manager (Marketing? Q7) |
| `cc.fleet.manage` | Revoke an install, mark it replaced, label it, set the release policy (needs verification within 10 min) | Admin, Manager |

**Rollout hazard:** `readControlGrants` denies everything on an unknown key. Deploy and drain every Control API and ingest instance on the new code **before** the migration that adds `cc.fleet.*` to role grants. The migration therefore runs in two steps: schema first, grants as a separate later migration. This matches the existing release note about draining old instances.

### 6.3 Fleet view (`apps/control/app/fleet.tsx`, rendered only with `cc.fleet.read`)

- **Fleet list.** Each row shows the business and outlet (linked to the existing business detail), staff label, app version, update state, health, backup age, last seen and status. It is paginated with the existing `controlCursorPage`.
- **Filters**, as precomputed status chips:
  - **Outdated:** older than `latest_version`.
  - **Unsupported:** older than `minimum_supported_version`.
  - **Update failed:** `error`, `rolled_back` or `rollback_failed`.
  - **Unhealthy:** health is not ok, disk is under 5 %, there is a failed migration, or the backup is more than 7 days old.
  - **Silent:** no check-in for more than 72 h.
  - **Conflict.**
  - **Revoked.**
- **Version mix.** A small version-distribution count.
- **Business detail.** It gets an *Installs* section, with *Create pairing code* if the staff member holds `cc.fleet.enrol`.
- **Release policy** is staff-entered (`cc.fleet.manage`, audited). Control makes no outbound calls in Phase 1.
- **Audit.** Each enrol, revoke, rotate, conflict, replace, code issue or revoke, and policy change writes a hash-chained audit event. Ordinary check-ins are telemetry and are **not** audited.

## 7. POS side

- **Data.** A new singleton table `control_link` holds:
  - `enabled` (default false), `controlInstallId`, `publicKey`, `sealedPrivateKey`, `keyVersion`, `seq`;
  - `businessLabel` and `outletLabel` (from the enrol response, display only), `pairedAt`, `pairedById`;
  - `lastAttemptAt`, `lastSuccessAt`, `lastResult` (enum), `nextAttemptAt`, `consecutiveFailures`;
  - `lastSentBody` (jsonb: the exact last body sent), `disabledReason` (enum).

  It belongs to `LOCAL_TABLES`.
- **Permission.** A new key, `system.control_link`. It is **owner-only**: a new `OWNER_ONLY_PERMISSIONS` set removes it from the ADMINISTRATOR default. The migration grants it only to existing roles with key `OWNER`, and it is never implied by `settings.manage` or `system.update`.
- **API** (`/v1/system/control-link`, all behind `@Auth('system.control_link')`):

  | Route | Behaviour |
  |---|---|
  | `GET` | Status, plus `preview`: the payload built **now** by the same function the sender uses, so it is exactly what would be sent. |
  | `POST pair {code}` | Pairs the install (§4.1). |
  | `POST send-now` | Sends at most once per 5 minutes. |
  | `POST disable` | Turns sending off (see below). |

  Each mutation writes an `AuditLog` row.
- **Schedule.**
  - The first send happens 5–15 minutes after boot, with random jitter.
  - After that, every 12 h ± 60 min, or `nextAfterSec` from Control.
  - An extra send runs 10 minutes after the updater reports `done` or `rolled_back`.
  - On a network error or 5xx, exponential backoff with full jitter (15 min doubling, capped at 12 h). On a 429, `Retry-After` is honoured, capped at 24 h.
  - Nothing is queued. Only the current snapshot is ever sent, so a POS that was offline for a month sends one request.
- **Single writer.** The job runs only in the instance that holds the #391 single-writer lock, so two backends never race on `seq`.
- **Isolation guarantees.** These are tested (§9):
  - The job is a self-contained `@Cron` tick that returns immediately when the link is disabled. It catches every error and never rethrows.
  - It touches only `control_link` and a read-only snapshot of the backup tables.
  - It uses `AbortSignal.timeout(10s)`, and the health probe has a 2 s DB statement timeout.
  - It shares no transaction with order, payment or closing code paths.
  - No POS route reads `control_link` except the settings page.
  - Removing Control entirely, or ingest being down, changes nothing for the POS.
- **Settings page** (`apps/web/app/(dashboard)/settings/control`) shows:
  - an explanation and the fixed URL,
  - the live JSON preview, with a one-line plain-language label per field,
  - a consent checkbox,
  - the pairing code input,
  - after pairing: *Linked to {business} / {outlet}*, last sent, last result, next attempt, *Show last sent data* (from `lastSentBody`), *Send now* and *Turn off*.
- **One-click disable.** *Turn off* does the following:
  1. Sends a signed `POST /fleet/v1/unenrol` with a 5 s timeout. Control sets the install to `revoked` with reason `owner_disabled` and writes the audit event `fleet.install.unenrolled`.
  2. Then **always** wipes the key, `installId` and `seq` locally, whether Control answered or not.
  3. Shows either "Control was told" or "Control could not be reached. It will show this install as silent."

  Turning it on again requires a new code.
- **Copy and i18n.** English and Hindi strings follow `docs/I18N.md`.

## 8. Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| Internet flood or garbage to ingest | Separate process and DB role, 4 KiB cap, strict schema, per-peer, per-install and global limits, cheap signature check first | The free-tier host can still be saturated, but staff Control and every POS are unaffected |
| Forged check-ins (fake health or versions) | Ed25519 per install, server-assigned id, signatures over method, path, id, seq and body hash | Whoever controls a paired POS can lie about its own telemetry. This is acceptable because Control takes no automated action. |
| Enrolment-code guessing or theft | 80-bit random code, single use, 24 h expiry, digest at rest, uniform errors, enrol limits | A stolen unused code lets an attacker attach a fake install to that business. Staff see the unexpected install and can revoke it. The enrol response shows the business name to the code holder (Q8). |
| Replay | Monotonic `seq` with a conditional update; TLS | — |
| DB clone or restore | `seq` conflict detection, key sealed to `JWT_SECRET` | Re-pair friction (Q3) |
| Control DB or backup leak | Only public keys and SHA-256 code digests are stored; telemetry contains no customer data | The business-to-install mapping and version and health data leak. Low sensitivity, but it shows which installs are outdated, so treat it as confidential. |
| POS DB or backup leak | Private key sealed with a key derived from `JWT_SECRET` | If `.env` leaks too, an attacker can forge telemetry for that install until revoked |
| Control (or a MITM) attacks the POS | No command channel; the POS parses only an enum and integers from a ≤ 4 KiB response; no redirects; HTTPS with CA verification; URL not UI-settable | A compromised Control can only influence the check-in timing, within the 1–48 h clamp |
| Malicious or curious POS staff | Owner-only permission, audit rows; the preview shows exactly what is sent | — |
| Check-in used as a kill switch or gate | By design nothing reads its result except the settings page; a test asserts that checkout, refunds and closing work with ingest unreachable and with a `revoked` response | — |
| Privacy creep in future versions | Strict shared schema; a test fails if the payload gains a key not in the reviewed allow-list; any new field needs a design change and owner approval | — |
| Staff abuse inside Control | Column grants, recent 2FA for enrol and manage, hash-chained audit | — |

## 9. Test plan

**Unit (Jest, no network):**

- Payload builder:
  - Every field maps from fixtures.
  - The updater `error` and `step` strings never appear.
  - A deny-list fuzz test: restaurant, branch and hostname values seeded in fixtures must not appear in the serialized body.
  - The strict schema rejects any extra key.
  - Every enum is exhaustive.
- Signing: canonical string, golden vectors, tamper and mismatch rejection.
- Sealing round trip; failure on a different `JWT_SECRET`.
- Scheduler: jitter bounds, backoff, `Retry-After` and `nextAfterSec` clamps.
- Code generator: alphabet, entropy, normalisation of user input (case, dashes).
- Response parser: ignores text and unknown fields, rejects oversize bodies.

**Real PostgreSQL 16 integration (Control):**

- Enrolment: atomic code consumption under a concurrent double-submit (exactly one winner), expired, revoked and archived-business codes, composite outlet FK.
- Check-in: `seq` monotonicity under concurrent requests, replay versus clone classification, revoked and conflict behaviour, rotation idempotency, unenrol.
- Limits: each bucket in §5.4, and staff `auth_limit` unaffected by fleet floods.
- Grants: run as the ingest role and prove it cannot read or write staff, portal, billing or ticket tables, cannot set `status = active`, and can only append audit.
- Audit: every audited action appends exactly one chained event in the same transaction, and a rollback leaves no event.
- Retention: the purge job deletes only rows older than 90 days.

**Real PostgreSQL 16 integration (POS):**

- The migration grants `system.control_link` only to OWNER.
- `control_link` is in `LOCAL_TABLES` (existing spec).
- Isolation: with ingest unreachable, returning 500, or returning `revoked`, the existing checkout, refund and closing regression specs pass, and the tick never throws.

**Browser (Playwright, POS and Control fixtures, synthetic ingest on localhost):**

- The owner sees the settings page and a cashier or ADMINISTRATOR does not.
- The preview equals the request body captured at the fake ingest.
- Pair → last sent → turn off clears the link and Control shows the install revoked.
- In Control, a Support role sees the fleet but no code or revoke buttons, and a Manager can issue a code and revoke.
- The outdated, silent and conflict filters render.
- Hindi strings render.

**Security review** of this design (next step) and of the implementation PRs, which touch auth and a public endpoint.

## 10. Rollout and compatibility

1. **Control first.** Deploy the schema migration, the new code and the ingest process. Drain the old staff API instances. Only then run the grants migration (§6.2). Ingest stays unpublished until the owner approves exposure (Q5).
2. **POS release (minor version).** Add the `control_link` table and the owner permission migration (additive; a rollback leaves an unused table) and the updater `UPDATER_VERSION` field. Pairing is off by default, so an upgrade changes nothing until an owner pairs.
3. **Compatibility:**
   - Older POS versions have no feature and never appear. Control treats "not enrolled" as unknown and never as outdated.
   - Older updater images return no version, so the field is `null`.
   - Payload `v` is additive-only: new optional fields can arrive in later POS versions, and Control rejects `v` greater than it supports with `unsupported_schema`. The POS then backs off for 48 h and shows "Control needs an update".
4. **Pilot:** the owner's own demo install, then one or two friendly restaurants, before announcing.

## 11. Phased tasks (sizes: S ≤ ½ day, M ≈ 1–2 days, L ≈ 3+ days)

| # | Task | Size | Depends on |
|---|---|---|---|
| F0 | Shared `control-fleet.ts` types: strict payload schema, enums, signing canonicalisation and golden vectors | S | design approval |
| F1 | Control migration A (tables, triggers, `install` actor type, ingest role and grants), plus operator SQL and README | M | F0 |
| F2 | Ingest process: enrol, check-in, rotate, unenrol, limits, uniform errors, 4 KiB cap, PG integration tests | L | F1 |
| F3 | Control migration B: `cc.fleet.*` keys in the registry and seeded role grants (separate deploy) | S | F2 deployed and drained |
| F4 | Staff API: codes, install list and detail, revoke, replace, label, release policy, history purge job | M | F1, F3 |
| F5 | Control UI: fleet page, business *Installs* section, code dialog, Playwright tests | M | F4 |
| F6 | Updater `UPDATER_VERSION` in `/v1/status`; `NVENTRA_INSTALL_KIND` in each packager | S | — |
| F7 | POS: `control_link` table, owner-only permission, payload builder, sealing, signer, scheduler, isolation tests | L | F0, F6 |
| F8 | POS settings page, preview, pair, send-now, disable, i18n, Playwright tests | M | F7 |
| F9 | Docs: `docs/CONTROL-CHECKIN.md` (owner-facing), privacy text draft for the lawyer, release notes, support runbook | S | F7 |
| F10 | Pilot on the owner's install, threshold tuning | S | all |

F2 with F7 and F5 with F8 can proceed in parallel once F0 lands. Every task goes through the standard gates in RULES.md (test-first, draft PR into `staging`, review, audit, ci-gate).

## 12. Privacy and legal notes (for the owner's lawyer; not legal advice)

- **Whose data it is.** The data is about a business's software install, not about customers. Under the DPDP Act 2023 it may still be personal data where the business is a sole proprietor, because it is linked to an identifiable owner through the Control business record.
- **Nventra's role.** Nventra would be the Data Fiduciary for this telemetry. The purpose is support and update outreach. Consent comes from the opt-in checkbox and is withdrawn by *Turn off*, which also tells Control.
- **Retention.** §5.5 should be stated in the notice.
- **Source IP.** Under GDPR a source IP is personal data. The `verifactu` module suggests EU (Spanish) installs may exist, so confirm whether the GDPR notice applies. IPs are not stored, but they are processed transiently.
- **Text to update (draft only, for the lawyer):**
  - the website Privacy page (`nventra-pos-website`): a new "Optional install check-in" section;
  - the consent copy in the POS settings page;
  - `COMPLIANCE-INDIA.md` (POS repo), clarifying that the restaurant remains the Fiduciary for its customers' data and that this feature transfers none;
  - customer-portal terms, if Q6 is approved.
- **AGPL:** no impact. The feature is in the open source, and self-hosters can point `CONTROL_CHECKIN_URL` at their own Control or leave it off.

## 13. Open questions for the owner

1. **Q1 Cadence:** is twice a day, with "silent" after 72 h, right? Or once a day, with silent after 7 days?
2. **Q2 Backup recency:** include the backup-age buckets in the payload (recommended: biggest data-loss signal), or leave them out of v1?
3. **Q3 Restore friction:** after a restore from an older backup, the owner must re-pair with a new code from Nventra. Acceptable, or should the POS be allowed to re-sync its sequence once by itself (weaker clone detection)?
4. **Q4 Retention:** 90 days of history, and deletion of snapshots 180 days after an install is revoked?
5. **Q5 Public endpoint:** ingest must be reachable from the internet. Which free option on owner hardware (for example a free tunnel service, after its terms are checked, or a port-forward with a free TLS certificate)? Until decided, ingest stays unpublished.
6. **Q6 Customer portal:** should customers see their own installs' versions and health in the portal (read-only), or staff only for now?
7. **Q7 Roles:** default grants as proposed (Support read only; Manager read, enrol and manage)? Should Marketing get `cc.fleet.enrol` for onboarding?
8. **Q8 Confirmation names:** may the enrol response show the business and outlet display names to whoever enters the code (helps the owner confirm), or show nothing?
9. **Q9 Default URL:** should the POS ship with Nventra's ingest URL built in (pairing still requires a code), or require `CONTROL_CHECKIN_URL` to be set at install?
10. **Q10 Lawyer:** please have the privacy text and consent copy (§12) reviewed before the pilot.
