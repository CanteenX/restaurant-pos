# Design: opt-in POS check-in to Nventra Control

Status: **DRAFT, revised after the independent security review and updated with the owner's answers to Q1-Q11 (11 Dec 2026). Awaiting owner approval.** No feature code is written until the owner approves.
Author: Claude, 11 Dec 2026. Base: `origin/staging` 3e0efd7. §14 maps each review finding to the change made for it.

## 1. Decision and scope

The owner decided on 11 Dec 2026: "Opt-in check-in: each POS can send version, health and update status to Control, off by default, with no customer data. Control shows the fleet and which installs are outdated. No remote control yet."

The standing decisions still apply:

- No licences, entitlements or POS gating. An install works fully whether Control is reachable or not.
- Check-in is never a kill switch.
- No resellers. Free tier only (Render and Neon free plans for Control, the owner's own hardware for demos).

The 18 Nov check-in (#270) was retired because it belonged to signed licences and entitlement checks: it was a licence check-in. This design shares nothing with it. Control can never change what a POS does. The POS reads nothing from a Control response except scheduling hints, status codes and one sequence integer (§5.2).

**In scope (pilot):**

- POS settings to pair, preview, send and disable.
- A small signed telemetry push.
- A public Control ingest endpoint.
- A staff fleet view, with outdated, update-failed, unhealthy, silent and sequence-flagged filters.
- Enrolment codes, revocation and audit.

**Out of scope:**

- Remote actions of any kind, including triggering updates.
- Pushing messages to the POS.
- Customer-portal fleet view (owner answered Q6: staff only).
- Automatic "latest release" discovery by Control (Phase 2 candidate).
- Any data from inside the restaurant's business.
- Everything in §15 *Deferred after pilot*.

## 2. What the code does today (facts this design relies on)

| Area | Fact | Where |
|---|---|---|
| App version | `APP_VERSION` is baked in at image build (`ARG APP_VERSION=dev`). It is read in `UpdateService.checkForUpdate` and falls back to `dev`. | `apps/backend/Dockerfile:90`, `apps/backend/src/system/update.service.ts:85` |
| Update status | The updater sidecar keeps `{state, version, error, step, rolledBackTo}` **in memory only**. `state` is one of idle, pulling, restarting, done, error, rolled_back or rollback_failed. The backend proxies it and returns `unavailable`/`unknown` when the sidecar is missing or unreachable. The updater image is `:latest` and reports **no version of its own**. | `updater/server.js:7,138,394`, `update.service.ts:181` |
| Health | `GET /health` returns `{status:'ok'}` and does not check the DB. | `apps/backend/src/app.controller.ts` |
| Backups | S3 `Backup` rows (status, verifiedAt) and the `LocalBackupConfig` singleton (lastSuccessAt, lastFailureAt). Both are instance-wide. | `schema.prisma:533-600`, `local-backup.service.ts:173` |
| Instance-wide config | Singleton-row pattern (`id = "singleton"`), e.g. `BackupConfig` and `LocalBackupConfig`. | `schema.prisma` |
| Restaurants | An instance can hold several `Restaurant` rows. There is no "primary restaurant" concept. Roles and permissions are held per restaurant. | `schema.prisma` (`model Restaurant`) |
| Sync | Every model must be classified as synced or `LOCAL_TABLES`, and `tables.spec.ts` fails on an unclassified model. The sync `deviceId` and `hostname()` exist, and this design must **not** reuse them. | `apps/backend/src/sync/tables.ts`, `sync.service.ts:455` |
| POS permissions | Registry in `packages/types/src/permissions.ts`. OWNER and ADMINISTRATOR both default to every key except `EXPLICIT_GRANT_PERMISSIONS`. `system.update` already exists. #229 `assertCanGrant` stops an ADMINISTRATOR granting itself keys it does not hold. | `permissions.ts:49,102`, `roles.service.ts` |
| Secrets at rest | `integration-hub/secret-box.ts` seals third-party credentials with AES-256-GCM. The key is HKDF of `INTEGRATION_SECRET_KEY` if set, otherwise of `JWT_SECRET`, with a context string as GCM additional data. | `apps/backend/src/integration-hub/secret-box.ts` |
| JWT secret on CasaOS | When no valid `JWT_SECRET` env is set (the CasaOS case), `main.ts` generates one and keeps it in `/data/state/jwt-secret`, on a volume CasaOS lists next to uploads. | `apps/backend/src/main.ts:39`, `casaos/docker-compose.yml:99,123` |
| Single writer | There is **no** cross-instance writer lock at this base. One is being built under #391 (owner decision 11 Dec 2026: the backend holds a session-level PostgreSQL advisory lock for its lifetime, and a second writer fails readiness) on branch `claude/391-writer-guard`, not yet merged. This design does **not** depend on it (§7). | — |
| Scheduling | `@nestjs/schedule` `@Cron` is used already (outbox, local backup). | `local-backup.service.ts:251` |
| Control API | NestJS under `/api/control/v1`. JSON body is capped at 8 KiB. A path-prefix middleware demands `Origin == CONTROL_ORIGIN` on writes and, on Render, is public through the web proxy, behind login, mandatory TOTP and the proxy secret. | `apps/control-api/src/bootstrap.ts` |
| Control limits | `control.auth_limit` uses HMAC-keyed buckets: per socket peer and per account, 10-minute windows. Forwarded headers are ignored. | `staff-auth.ts:38-56` |
| Control audit | `control.append_audit_event(...)` runs in the domain transaction and builds a hash chain. `actor_type` is one of staff, service, system or customer (constraint widened once already). The wrapper rejects only `actor_type = 'customer'`. | `audit.ts`, migration `20261119160000` |
| Control roles | Runtime login inherits `control_runtime` with column-level grants. Separate worker group precedent: `control_mail_worker`. Roles are seeded data, and Admin is a locked system role. | migrations `…registry`, `…staff_roles`, `operator/mail-worker-grants.sql` |
| Control grants parsing | `readControlGrants` returns `null` (deny all) if a grant set contains an **unknown key**, so a new `cc.fleet.*` key breaks staff on any older running API instance. | `packages/types/src/permissions.ts` |
| Registry | `business` (uuid, display_name) and `outlet` (uuid, business_id, display_name, time_zone). Composite-FK precedent: `outlet_service_term`. | `control-api/prisma/schema.prisma` |

## 3. Payload (allow-list)

The body is one JSON object, validated by a shared **strict** Zod schema in `packages/types/src/control-fleet.ts`. Unknown keys are rejected on both sides. Every string is either an enum or matches a tight regex. **No free text exists in the payload.** The limit is 4 KiB on the wire.

```jsonc
{
  "v": 1,                                   // payload schema version
  "installId": "6f0c…-uuid",                // Control-assigned at enrolment
  "seq": 418,                               // strictly increasing per install, claimed in the POS DB before signing (§7)
  "app":     { "version": "1.1.2" },        // /^(dev|\d{1,3}\.\d{1,3}\.\d{1,3})$/
  "updater": { "present": true, "version": "1.2.0", "state": "rolled_back",
               "targetVersion": "1.2.0", "rolledBackTo": "1.1.2" },
  "db":      { "schemaVersion": "20261210095000",
               "failedMigrations": 0, "postgresMajor": 16 },
  "health":  { "overall": "degraded", "database": "ok", "diskFree": "lt5" },
  "uptime":  "1d_7d",
  "platform":{ "os": "linux", "arch": "arm64", "installKind": "casaos" },
  "backup":  { "s3": "none", "local": "1d_3d", "lastAttemptFailed": false }
}
```

| Field | Values | Why it is needed |
|---|---|---|
| `v`, `installId`, `seq` | int, uuid, int | Routing, replay detection and sequence flags (§5.1). |
| `app.version` | semver or `dev` | The core ask: which installs are outdated. |
| `updater.present` / `version` | bool, semver or null | Shows whether an install *can* self-update. Old updaters give `null`, and a new `UPDATER_VERSION` build arg adds `version` to `/v1/status`. |
| `updater.state` | the updater enum plus `unknown` and `unavailable` | Failed or rolled-back updates are the most actionable support signal. The `error` and `step` strings are **dropped**, because they carry container names and messages that may include host details. |
| `updater.targetVersion`, `rolledBackTo` | semver or null | Says which version failed. |
| `db.schemaVersion` | **only the 14-digit timestamp prefix** of the latest applied Prisma migration (regex `^\d{14}$`) | Detects "one migration ahead" after a failed update (seen in the 25 Nov QA, F1). The name part is dropped because a fork's or self-hoster's own migration names are free text in practice. |
| `db.failedMigrations` | int 0–99 | Count of `_prisma_migrations` rows that started but never finished. |
| `db.postgresMajor` | int | Needed to plan Postgres upgrades. |
| `health.*` | small enums | `database` is ok or slow (a timed `SELECT 1`). `diskFree` is a bucket (`gt20`, `5_20`, `lt5`, `unknown`) on the uploads/backup volume. `overall` is derived. |
| `uptime` | `lt1h`, `1h_1d`, `1d_7d`, `gt7d` | Shows crash loops. Bucketed, and sends happen at a random per-install time slot that is not tied to boot (§7), so the timing of a send does not reveal boot times. |
| `platform.os` / `arch` | linux, win32 or darwin; x64 or arm64 | Release and packaging priorities. |
| `platform.installKind` | docker, casaos, deb, rpm, windows or unknown | Comes from a new optional `NVENTRA_INSTALL_KIND` env set by each packager (none sets it today). Support needs it to give the right upgrade steps. |
| `backup.s3` / `local` | `none`, `lt1d`, `1d_3d`, `3d_7d`, `gt7d` | Age of the last verified or successful backup. An install with no recent backup is the biggest data-loss risk. **Optional group** (owner answered Q2: included). |
| `backup.lastAttemptFailed` | bool | Same purpose as the backup ages. |

**Never sent (explicit deny-list, enforced by the strict schema and a test):**

- Restaurant, legal, branch or outlet names, branch count, GSTIN, addresses, phone numbers, timezone, locale and currency.
- Any customer, order, sales, payment, menu, stock, staff or user data, including counts.
- Hostname, sync device id, `PUBLIC_URL`, IP addresses, env values, file paths, migration names and free-text error messages.
- The POS clock (`sentAt` was cut: it only served a skew display).
- Any identifier that exists outside this feature.

The only link to a business is the enrolment, held on the Control side.

Control necessarily sees the source IP at the TCP level. The ingest application never stores it and never logs it (§5.5). Render, which hosts the ingest process and terminates TLS (Q5, answered), also sees it and the request bodies, and that is named in the privacy notice (§12).

## 4. Enrolment and pairing (no licence)

### 4.1 Flow

1. **Staff issue a code.** A staff member holding `cc.fleet.enrol`, verified within the last 10 minutes, opens a business (and optionally one outlet) and clicks *Create POS pairing code*. Control generates 80 random bits shown as `NVX-XXXX-XXXX-XXXX-XXXX` (Crockford base32, no ambiguous characters).
   - Control stores only `SHA-256(code)`, with a 24-hour expiry and single use. It shows the code once.
   - It writes the audit event `fleet.code.issued`.
   - Staff can revoke an unused code (`fleet.code.revoked`). The code reaches the owner by phone or email, not through Control.
2. **The owner pairs the POS.** A user allowed to pair (§7 *Permission*) opens *Settings → Nventra Control*. The page shows:
   - the fixed Control URL (read-only),
   - the exact preview of the payload (§7),
   - a consent checkbox stating what is sent, and that the hosting provider (Render) terminates TLS and can see the source IP and request contents (§12).

   The owner enters the code and clicks *Pair*.
3. **The POS sends the request.** The POS generates an **Ed25519 key pair** (`crypto.generateKeyPairSync('ed25519')`) and POSTs `/fleet/v1/enrol` with `{code, publicKey, payload}`. `payload` has the same shape as a check-in, minus `installId` and `seq`.
4. **Control enrols the install** through one SECURITY DEFINER function, `control.fleet_enrol(code_sha256, public_key, snapshot…)`, which in one transaction:
   - checks that the code's digest exists, is unexpired, unconsumed, unrevoked and its business is not archived,
   - consumes the code,
   - creates `fleet_install` with a **server-generated** `installId`, the public key and `last_seq = 0`,
   - stores the first snapshot,
   - appends `fleet.install.enrolled` (new actor type `install`),
   - stores the public key on the consumed code, so the call is **idempotent for the same `(code_sha256, public_key)`** for the code's lifetime: a repeat with the same key returns the same `installId` and creates nothing; a different key gets `null` (`invalid_code`),
   - returns the `installId`, or `null` on any failure.

   The POS keeps its unsaved key pair until the response arrives and retries the same pairing after a timeout, so a cold-start timeout never orphans an install or burns the code.

   The ingest role has EXECUTE on this function and no direct INSERT on `fleet_install` or access to `fleet_enrolment_code` (§6.1).

   Control returns `{installId}` **only**. It does not return the business or outlet name to whoever holds the code, so a stolen code reveals nothing. Staff confirm the right business on the Control side, where the new install appears under the business that issued the code.
5. **The POS stores the link.** The POS saves `installId`, the public key and the **sealed** private key (§4.3), stores the ingest origin it paired with, sets `seq = 0` and `enabled = true`, picks its random send slot (§7), and writes an `AuditLog` row `control_link.paired` naming the user.

Every failure returns the same body, `{error:"invalid_code"}`, with HTTP 400. Control does not reveal whether a code was wrong, expired or already used.

### 4.2 Why an Ed25519 key per install rather than a bearer token or HMAC

- **Control stores only public keys.** A Control DB leak or backup leak cannot be used to impersonate installs. That is the main reason over a bearer token or shared HMAC secret, which Control would have to store recoverably or hash, and which would still travel on every request.
- **Possession is provable.** Each request is signed, so a leaked request log or proxy log reveals no credential. A captured request can be replayed, but a replay changes no state (§5.1).
- **No new dependency.** Node's built-in `crypto.sign(null, data, key)` does it. Verification costs about 50 µs and needs no DB read, because ingest keeps the active public keys in memory (§5.4).

### 4.3 Storing the key on the POS

- **Where the key lives.** The private key lives in the new singleton `control_link` row, sealed with the existing `secret-box.ts` pattern: AES-256-GCM, with the key derived by HKDF-SHA256 from a new optional env `CONTROL_LINK_KEY` if it is set, otherwise from `JWT_SECRET` (info `nventra-control-link-v1`, and a distinct info string for each source, as `secret-box.ts` does). The GCM additional data is `control_link:{installId}`. The implementation should generalise `secret-box.ts` with a key-source parameter rather than copy it.
- **What this protects.** A leak of the **database alone** (a `pg_dump` local, USB or S3 backup) does not expose a usable key.
- **What it does not protect (CasaOS caveat).** On CasaOS no `JWT_SECRET` env is set, and `main.ts` keeps the generated secret in `/data/state/jwt-secret`, on a volume CasaOS backs up and copies with the others. A **volume-level** backup or copy therefore carries both the sealed key and the secret that unseals it. Operators who want the stronger property set `CONTROL_LINK_KEY` outside the data volumes. The owner-facing docs say this plainly. The worst outcome of a full leak is forged telemetry for that one install until staff revoke it (§8).
- **Moving to another host.** If the DB is restored onto a host whose key material differs, unsealing fails. The POS then shows *"This Control link belongs to another server. Pair again."* and stops sending.
- **Rotating the key material** (`CONTROL_LINK_KEY`, or `JWT_SECRET` when that is the source) unpairs the install the same way. That is acceptable after an incident, and the docs say so. Setting `CONTROL_LINK_KEY` decouples the link from a `JWT_SECRET` rotation.
- **Sync.** `control_link` is added to `LOCAL_TABLES` so sync never copies it to HQ or a branch. The existing spec forces this classification.

### 4.4 Reinstall, restore and cloned databases

For the pilot a stale sequence number **only flags the install for staff. It never blocks.** (§5.1)

| Case | What happens |
|---|---|
| Fresh reinstall (new DB) | No link. The owner pairs again with a new code. The old install row goes *silent*, and staff revoke it with reason `replaced`. |
| Restore of an older backup, same host | The sealed key still opens, but the POS's `seq` is at or below Control's `last_seq`. Control flags the install (`seq_flagged`), answers `409 sequence_stale` with `lastSeq`, and the POS moves its own `seq` past that value (§5.2). Check-ins resume on the next slot without a re-pair. Staff see the flag and can clear it. |
| Full clone (DB and key material copied to a second box) | Both copies hold the key and keep falling behind each other, so the install is flagged again and again. Staff see a repeatedly flagged install and revoke it with reason `suspected_clone`. Neither POS is affected functionally. Whether repeated flags should block automatically after the pilot is Q3. |
| DB copied without the key material | Unsealing fails and the POS asks for a re-pair (§4.3). |
| Captured request replayed by a third party | No state change (§5.1). |

### 4.5 Revocation (no rotation in the pilot)

- **Key rotation is cut from the pilot** (§15). Compromise is handled by revoking and re-pairing. This also removes the only server-driven instruction (`rotateKey`) from the response.
- **Staff revocation:** a staff member with `cc.fleet.manage`, recently verified, revokes an install with a reason code (`staff`, `replaced` or `suspected_clone`), audited as `fleet.install.revoked`. Later check-ins get `401 revoked`. The POS turns sending off, keeps the reason and shows *"Nventra removed this link. Your POS is not affected."*
- **Owner disable:** a signed `/fleet/v1/unenrol` that consumes a `seq` like any check-in (§7).

## 5. Transport, auth and abuse controls

### 5.1 Request, replay and sequence flags

`POST {CONTROL_CHECKIN_URL}/fleet/v1/checkin` (or `/fleet/v1/unenrol`) with:

- `Content-Type: application/json`
- the body (≤ 4 KiB)
- header `X-Nventra-Signature: v1=<base64url Ed25519 sig>`

The signed message is:

```
"nventra-fleet-v1\n" + METHOD + "\n" + PATH + "\n" + installId + "\n" + seq + "\n" + SHA256(body)
```

`installId` and `seq` are repeated inside the body, and Control requires the two copies to match. The path is signed, so a check-in cannot be replayed as an unenrol.

- **HTTPS only.** The URL comes from env or the build (default: Nventra's ingest URL, built in per Q9; `CONTROL_CHECKIN_URL` overrides it, and setting it blank turns check-in off) and is **not settable from the UI**, which prevents SSRF towards the LAN and silent redirection by a settings-level user. The POS refuses any non-`https:` URL. The exception is `NVENTRA_CONTROL_ALLOW_INSECURE_LOCALHOST=1` for `localhost`, which is only allowed when `NODE_ENV=test`.
- **TLS.** Node's default CA verification, no custom CA option and `redirect: 'error'`.
- **Limits.** 90 s timeout for enrol, *Send now* and *Turn off* (a sleeping Render service takes about a minute to wake, plus Neon wake-up). The UI shows "Waking Nventra Control, this can take a minute". Scheduled sends also use 90 s. The POS reads at most 4 KiB of response.
- **Recipient pinning.** If the effective `CONTROL_CHECKIN_URL` origin later differs from the stored paired origin, the POS stops sending and shows "Pair again", because consent was given for a named recipient.
- **No clock.** Nothing in the request carries the POS clock, and acceptance never depends on time.

**Sequence handling.** Control keeps `last_seq` on `fleet_install`, and one `fleet_request_seen(install_id, seq, body_sha256, received_on date)` row per accepted request (PK `(install_id, seq)`), kept for the retention period (§5.5). After the signature verifies, Control classifies the request by `seq`:

| Case | Classification | Effect |
|---|---|---|
| `seq > last_seq` | New | Accept. In one transaction: conditional `UPDATE fleet_install SET last_seq = $seq … WHERE id = $id AND last_seq < $seq AND status = 'active'`, insert the `fleet_request_seen` row, upsert the snapshot. `200`. If the conditional update matches no row (a concurrent request won), reclassify. |
| `seq ≤ last_seq` and `(seq, SHA256(body))` matches a stored row | **Replay** | `409 duplicate`. **No state change** of any kind, no flag, no audit. |
| `seq ≤ last_seq` and no stored row matches (an unseen body at a stale `seq`, or a replay older than the retention period) | **Stale**: a restore, a clone, or a very old replay | Set `seq_flagged_at` (day) and increment `seq_flag_count` on the install. The first flag after the install was unflagged writes `fleet.install.seq_flagged`. The body is **not** stored as the snapshot. `409 sequence_stale` with `lastSeq`. The install stays `active`. |

Because a stale request only flags, no request an attacker can capture, including one older than the retention period, can lock an install out. The worst a replayer can do is raise a flag that staff clear. The POS never resends a body: it claims a fresh `seq` for every attempt (§7), so a legitimate POS never trips the replay path.

### 5.2 Response

`200 {ok:true, nextAfterSec}`. The POS clamps `nextAfterSec` to between 24 h and 48 h.

Errors are code-only: `invalid_request`, `unauthorized`, `revoked`, `duplicate`, `sequence_stale` (with `lastSeq`, a non-negative integer), `unsupported_schema`, `rate_limited` (with `Retry-After`).

On `sequence_stale` the POS sets its stored `seq` to `max(seq, lastSeq)` in the DB and waits for its next slot. `lastSeq` cannot harm the POS: it only moves a counter forward, it is clamped to the 63-bit range, and only Control, over verified TLS, can send it.

The POS **never shows or acts on server-provided text** and ignores unknown fields. It parses only the enum code and these integers. There is no command channel.

### 5.3 Public exposure of Control

- **Today.** The staff API is public on Render through the web proxy, protected by login, mandatory TOTP and the proxy secret. Ingest is a new, unauthenticated public surface and must not weaken that.
- **Third process, Render (Q5, answered 11 Dec).** Ingest runs as a **third process inside the combined Render Control service**, started by the `deploy/control` supervisor (`supervisor.mjs`, PR #440): `apps/control-api/src/ingest-main.ts`. It has its own DB login (role `control_fleet_ingest`), only the fleet ingest controller, no cookies and no staff or portal routes. It is a separate process, **not** a separate failure domain (see *Residual* below).
- **Parsing.** Content-Type must be JSON. The body is capped at 4 KiB before parsing, and parse errors return a bare 400 with no echoed text. Validation is strict Zod. Signatures are verified before any DB read or write.
- **Logging.** The ingest Nest logger and HTTP layer never log `req.ip`, forwarded headers or bodies. A test asserts this.

#### Render routing

Render publishes exactly one port, `$PORT`, which is the Next.js web. Every `/fleet/v1` request therefore passes through the web process, and that hop is specified here:

1. **Web route.** A dedicated Next route, separate from the `/api/control/v1` matcher, forwards only `POST` to exactly `/fleet/v1/enrol`, `/fleet/v1/checkin` and `/fleet/v1/unenrol`. It runs `isSafeProxyPath`, uses a fixed upstream `http://127.0.0.1:<ingest port>` set by the supervisor, and returns 404 for anything else. The API route can never reach ingest, and the ingest route can never reach the API.
2. **Cheap rejection before proxying.** The route rejects, without streaming anything: non-POST, a non-JSON `Content-Type`, a missing `Content-Length` or one over 4096 (chunked bodies are refused), and a missing `X-Nventra-Signature` on check-in and unenrol. Large bodies are never streamed through Next.
3. **Headers.** The route never adds `x-control-proxy-secret`, and strips any client-sent `x-control-proxy-secret`, `x-control-client-ip`, `x-forwarded-for`, `x-real-ip` and `forwarded`. Ingest never reads `CONTROL_PROXY_SECRET`, never honours `x-control-client-ip`, and never reads `X-Forwarded-For`.
4. **Listen address.** Ingest binds `127.0.0.1` only. The supervisor sets the host and port and overrides anything in the environment, as it does for the API.
5. **Ingest env allow-list** (mirrors `WEB_ENV_ALLOWLIST`): `PATH`, `HOME`, `TZ`, `NODE_ENV`, `CONTROL_INGEST_DATABASE_URL` (a login inheriting `control_fleet_ingest`), the fixed host and port, and the ingest settings. It never includes `CONTROL_DATABASE_URL`, `CONTROL_PORTAL_DATABASE_URL`, `CONTROL_AUTH_KEY`, `CONTROL_PORTAL_AUTH_KEY` or `CONTROL_PROXY_SECRET`. `CONTROL_INGEST_DATABASE_URL` is also removed from the API child's env. `supervisor.test.mjs` asserts both.
6. **Per-peer limits are off on Render** for the pilot: the ingest peer is always loopback. Enabling them later would need the web to set one vouched header from the `CONTROL_EDGE=render` client address (`True-Client-IP` when `CF-Connecting-IP` agrees; after `xff-check.mjs` passes), which ingest reads only from a loopback peer.
7. **Switch.** `CONTROL_FLEET_INGEST_ENABLED`, default **off**. When off, the web route returns 404 and the supervisor does not start ingest. §10 step 1 turns it on only on the owner's go.
8. **Non-fatal child.** The supervisor starts ingest after the web, keeps it out of the ready chain, and restarts it alone with capped backoff. An ingest crash or startup failure never stops the web or the staff API (the existing `stopAll` on a child exit does not apply to it).
9. **Resource caps.** Each child gets a heap cap (`--max-old-space-size`), and ingest sets `maxConnections`, `headersTimeout` and `requestTimeout`.

**Residual (stated honestly).** All three processes share one small Render instance (0.1 CPU, 512 MB) and one Next.js front. A sustained flood on the public `/fleet/v1` path can slow or degrade staff Control even though ingest is a separate process, and ingest memory pressure can affect the instance. Mitigations are the cheap rejections above, the caps, and the off switch. POS installs are never affected, because check-in is never on a POS's critical path.

### 5.4 Rate limits (in memory, single ingest process)

Limits are **in-memory token buckets** in the single ingest process. They do not need to survive a restart, and they add no DB write under a flood. Staff `auth_limit` is untouched.

**Order of work on each request**, cheapest first, so unverified traffic costs no DB work:

1. Server limits: max concurrent connections, header and request timeouts, 4 KiB body cap.
2. Parse and strict schema.
3. Look up `installId` in the **in-memory map of active public keys** (loaded once at start and updated in-process on enrol and unenrol, which ingest performs itself; there is **no periodic timer**, so Neon can sleep. Staff revocation is enforced by the `AND status = 'active'` condition in step 5: when no row matches because the install is revoked, return `401 revoked` and evict the key. Any refresh is lazy: at most one query per N minutes, only when verified traffic arrives, and a lookup for an unknown id never triggers a DB read). An unknown id gets `401 unauthorized` at once. Install ids are random server-assigned UUIDs, not secrets, so the timing difference between an unknown id and a bad signature reveals nothing useful, and there is no dummy verify.
4. Verify the Ed25519 signature (about 50 µs, CPU only).
5. Only now apply the verified-install limits and touch the DB.

| Bucket | Keyed by | Limit | Counts | When exceeded |
|---|---|---|---|---|
| Unverified failures, global | one fixed bucket | 600 per 10 min | requests that fail steps 2–4 | Further failing requests are dropped at the cheapest point (empty `429`, no body parse beyond the cap) and staff see an alert in the fleet view header. **Verified requests never consume or check this bucket**, so it cannot starve installs. |
| Unverified failures, per peer | HMAC of the peer address, bounded LRU of 10,000 entries | 30 per 10 min | failures only | **Off on Render** (the peer is always loopback; §5.3 *Render routing*). It could only be enabled behind a vouched header that the web sets from a trusted edge. Never refuses a request whose signature verifies. |
| Check-in per install | verified `installId` only (bounded by the number of active installs) | 6 per hour | verified requests | `429 rate_limited` with `Retry-After`. No state change: the request is refused, not coalesced. |
| Verified, global | one fixed bucket | 3,000 per 10 min (tune after the pilot) | verified requests | `429` with `Retry-After`. Set far above pilot volume; it protects the DB if a key leaks. |
| Enrol failures, global | one fixed bucket | 100 per 10 min | failed enrol attempts | `429`; staff alert. Codes carry 80 bits, so this protects the DB, not the codes. While the bucket is exhausted, a trickle of 1 enrol attempt per 10 s is still admitted, so garbage cannot block pairing indefinitely. |
| Enrol failures, per peer | as above | 10 per 10 min | failed enrol attempts | Off on Render. |

Memory is bounded: per-install buckets exist only for verified ids, the global buckets are fixed, and the per-peer LRU is capped.

**Residual.** An attacker can always push enough traffic to saturate the free-tier host's bandwidth or connection slots (step 1). Check-ins are then delayed and retried with backoff. No POS is affected, but on the combined service staff Control can be slowed too (§5.3 *Residual*). With per-peer limits off, an attacker can keep the enrol-failure bucket exhausted, so the admitted trickle (above) keeps pairing possible, only slower. Pairing failures surface clearly in the POS ("Control is busy, try again"), and staff can issue a fresh code.

### 5.5 What Control stores, and retention

- **Latest snapshot.** Control keeps the latest snapshot per install, as typed columns (not jsonb), for as long as the install row exists. `last_seen_at` is **truncated to the hour**.
- **Request record (minimal history).** `fleet_request_seen(install_id, seq, body_sha256, received_on date)` exists only for replay detection (§5.1). It stores **no telemetry** and only the **day** a request arrived. Retention is **90 days** (Q4, answered), purged by a daily job (Q4). There is no telemetry history table in the pilot (§15).
- **Revoked installs.** The snapshot and request records are deleted **180 days** after revocation. The install row and its audit events remain, because the audit is append-only. Both durations were confirmed by the owner (Q4, answered).
- **IP addresses** are kept only as HMAC-hashed keys in the in-memory per-peer bucket, and only when a trusted proxy is configured. They are never written to the DB or to application logs. Render, which hosts ingest and terminates TLS, sees them and the request bodies (§12).

## 6. Control side

### 6.1 Schema (one additive migration, `control` schema)

```
fleet_enrolment_code(id uuid pk, business_id uuid, outlet_id uuid null, code_sha256 char(64) unique,
  created_by uuid, created_at, expires_at, consumed_at null, consumed_install_id uuid null,
  revoked_at null, revoked_by uuid null,
  FK (business_id, outlet_id) → outlet(business_id, id) [when outlet_id not null], FK business)
fleet_install(id uuid pk, business_id uuid, outlet_id uuid null, public_key bytea(32),
  status text CHECK (active|revoked), enrolled_at, enrolment_code_id uuid,
  last_seq bigint, last_seen_at (hour), seq_flag_count int default 0, seq_flagged_at date null,
  revoked_at, revoked_by, revoke_reason text CHECK (staff|owner_disabled|replaced|suspected_clone),
  staff_label varchar(80) null)
fleet_checkin_latest(install_id pk fk, received_at (hour), app_version, updater_present, updater_version,
  update_state, update_target, rolled_back_to, schema_version char(14), failed_migrations, postgres_major,
  health_overall, health_database, disk_free, uptime_bucket, os, arch, install_kind,
  backup_s3, backup_local, backup_failed, payload_version)
fleet_request_seen(install_id fk, seq bigint, body_sha256 char(64), received_on date,
  pk (install_id, seq))  -- purge > 90 d
fleet_release_policy(id 'singleton', latest_version, updated_by, updated_at)
```

`audit_event.actor_type` gains `install`. `subject_type` values are `fleet_code`, `fleet_install` and `fleet_release_policy`. The general `append_audit_event` wrapper is changed to reject `actor_type = 'install'` as well as `customer`, so only the fleet function below can write install events.

**Functions (SECURITY DEFINER, owned by the migration role, `search_path` pinned, EXECUTE revoked from PUBLIC):**

- `control.fleet_enrol(code_sha256, public_key, snapshot…) returns uuid` (§4.1). Consumes the code, inserts the install and its first snapshot, and audits, in one transaction.
- `control.append_fleet_audit_event(install_id, action, detail)`. It hard-codes `actor_type = 'install'` and `actor_id = install_id`, and accepts only the actions ingest emits: `fleet.install.enrolled`, `fleet.install.seq_flagged` and `fleet.install.unenrolled`. Anything else raises. It calls the same chain-append code as `append_audit_event`.

**SQL grants:**

- `control_runtime` (staff):
  - SELECT on all fleet tables.
  - INSERT on `fleet_enrolment_code`, plus UPDATE on its revoke columns.
  - UPDATE on `fleet_install` `(status, revoked_at, revoked_by, revoke_reason, staff_label, seq_flag_count, seq_flagged_at)` (staff revoke, label and clear a flag).
  - INSERT and UPDATE on `fleet_release_policy`.
- `control_fleet_ingest` (new NOLOGIN group, a separate login inherits it):
  - EXECUTE on `fleet_enrol` and `append_fleet_audit_event` only. **No** EXECUTE on `append_audit_event`.
  - **No** access to `fleet_enrolment_code`, and no INSERT on `fleet_install`.
  - SELECT on `fleet_install` `(id, public_key, status, last_seq)`.
  - UPDATE on `fleet_install` `(last_seq, last_seen_at, seq_flag_count, seq_flagged_at, status, revoke_reason, revoked_at)`.
  - INSERT, UPDATE and SELECT on `fleet_checkin_latest`. INSERT, SELECT and DELETE on `fleet_request_seen` (the purge runs in ingest).
  - **No** access to staff, portal, billing, tickets or business tables.
- **Trigger on `fleet_install`.** When the current role is a member of the ingest group (`pg_has_role(current_user, 'control_fleet_ingest', 'MEMBER')`, excluding superusers, for whom `pg_has_role` is always true), the trigger enforces:
  - `status` may only change from `active` to `revoked`, and only with `revoke_reason = 'owner_disabled'`; never back to `active`;
  - `public_key`, `business_id` and `outlet_id` never change;
  - `last_seq` only increases, and `seq_flag_count` only increases.
  It tests membership, not `current_user = …`, because the login role inherits the group.

### 6.2 Staff permissions (data, per the 20 Nov decision)

| Key | Grants | Default roles |
|---|---|---|
| `cc.fleet.read` | Fleet list, install detail | Admin, Manager, Support |
| `cc.fleet.enrol` | Create and revoke pairing codes (needs verification within 10 min) | Manager (Admin as well); Marketing gets none (Q7) |
| `cc.fleet.manage` | Revoke an install, label it, clear a sequence flag, set the release policy (needs verification within 10 min) | Admin, Manager |

**Rollout hazard:** `readControlGrants` denies everything on an unknown key. Deploy and drain every Control API and ingest instance on the new code **before** the migration that adds `cc.fleet.*` to role grants. The migration therefore runs in two steps: schema first, grants as a separate later migration. This matches the existing release note about draining old instances.

### 6.3 Fleet view (`apps/control/app/fleet.tsx`, rendered only with `cc.fleet.read`)

- **Fleet list.** Each row shows the business and outlet (linked to the existing business detail), staff label, app version, update state, health, backup age, last seen (hour) and status. It is paginated with the existing `controlCursorPage`.
- **Filters**, as precomputed status chips:
  - **Outdated:** older than `latest_version`.
  - **Update failed:** `error`, `rolled_back` or `rollback_failed`.
  - **Unhealthy:** health is not ok, disk is under 5 %, there is a failed migration, or the backup is more than 7 days old.
  - **Silent:** no check-in for more than 3 days (Q1, answered: one check-in a day).
  - **Sequence flagged:** `seq_flag_count > 0`, showing the count and the day of the last flag. The detail page explains "restored from a backup, or the database was copied to a second machine".
  - **Revoked.**
- **Version mix.** A small version-distribution count.
- **Business detail.** It gets an *Installs* section, with *Create pairing code* if the staff member holds `cc.fleet.enrol`. A newly enrolled install is highlighted there so staff can confirm it with the owner.
- **Release policy** is staff-entered (`cc.fleet.manage`, audited). Control makes no outbound calls in Phase 1.
- **Audit.** Each enrol, revoke, unenrol, first sequence flag, flag clear, code issue or revoke, and policy change writes a hash-chained audit event. Ordinary check-ins and replays are telemetry and are **not** audited.

## 7. POS side

- **Data.** A new singleton table `control_link` holds:
  - `enabled` (default false), `controlInstallId`, `publicKey`, `sealedPrivateKey`, `seq` (bigint);
  - `slotOffsetSec` (random in `[7200, 64800)` seconds after 00:00 UTC, which is 07:30 to 23:30 IST, chosen at pairing), `pairedAt`, `pairedById`, `pairedRestaurantId`;
  - `lastAttemptAt`, `lastSuccessAt`, `lastResult` (enum), `nextAttemptAt`, `consecutiveFailures`;
  - `lastSentBody` (jsonb: the exact last body sent), `disabledReason` (enum).

  It belongs to `LOCAL_TABLES`. It stores no business or outlet name, because Control no longer returns one.
- **Permission.** A new key, `system.control_link`. It is **owner-only**: a new `OWNER_ONLY_PERMISSIONS` set removes it from the ADMINISTRATOR default. The migration grants it only to existing roles with key `OWNER`, and it is never implied by `settings.manage` or `system.update`. #229 `assertCanGrant` already stops an ADMINISTRATOR granting it to itself.
  - **Instance scope.** The link is one per instance, but permissions are held per restaurant. So:
    - **Pairing** (and *Send now*) requires `system.control_link` in **every** active restaurant on the instance. On the usual single-restaurant instance that is simply the OWNER. On a multi-restaurant instance it is the group owner, and the OWNER of one restaurant cannot pair the whole instance alone.
    - **Turning off** is allowed to a holder of `system.control_link` in **any** restaurant, because withdrawing consent must be easy and stopping telemetry harms nothing.
    - **Viewing** the page and preview needs the key in the current restaurant.
  - The owner confirmed this rule (Q11, answered).
- **API** (`/v1/system/control-link`, all behind `@Auth('system.control_link')` plus the instance-scope check above):

  | Route | Behaviour |
  |---|---|
  | `GET` | Status, plus `preview`: the payload built **now** by the same function the sender uses, so it is exactly what would be sent. |
  | `POST pair {code, consent: true, consentVersion}` | Pairs the install (§4.1). The server rejects a missing `consent` or an unknown consent-text version, and records both in the `control_link.paired` AuditLog row. |
  | `POST send-now` | Sends at most once per 5 minutes. |
  | `POST disable` | Turns sending off (see below). |

  Each mutation writes an `AuditLog` row.
- **Schedule (not tied to boot).**
  - Sends happen at **one fixed daily slot** per install (Q1, answered: once a day), at `slotOffsetSec` (UTC). The slot always falls inside the Render keep-alive window (07:00 to 24:00 IST), narrowed by 30 minutes at each end: the keep-alive's first ping is at 07:00 IST and GitHub delays scheduled runs, so the early slots would hit a cold service (Q5). The offset is random per install and chosen at pairing, so send times say nothing about when the box booted.
  - A slot missed because the box was off is **skipped**. There is no catch-up send on boot.
  - `nextAfterSec` from Control can stretch the interval (the clamp is 24–48 h). The POS then sends at the first slot after that delay.
  - On a network error or 5xx, exponential backoff with full jitter (15 min doubling, capped at 12 h), measured from the failed slot. A retry that would land outside 07:30 to 23:30 IST waits for the window to open. On a 429, `Retry-After` is honoured, capped at 24 h.
  - Nothing is queued. Only the current snapshot is ever sent, so a POS that was offline for a month sends one request.
  - The extra send after an update is cut (§15). The next slot reports the outcome.
  - *Send now* is the only owner-triggered send.
- **Claiming a sequence number (correctness without a writer lock).** Every send (scheduled, send-now or unenrol) first claims its `seq` in its own short transaction, committed **before** the body is signed or any network call is made:

  ```sql
  SELECT pg_try_advisory_xact_lock(<CONTROL_LINK_LOCK_KEY>);   -- false: another tick is running, return
  UPDATE control_link
     SET seq = seq + 1, last_attempt_at = now(), next_attempt_at = <next slot>
   WHERE id = 'singleton' AND enabled AND next_attempt_at <= now()   -- send-now: 5-min rule instead
  RETURNING seq;                                                     -- no row: nothing to do
  ```

  - The atomic `UPDATE … RETURNING` hands out each `seq` exactly once, even with two backends on one DB.
  - The advisory lock and the `next_attempt_at` condition make sure only one backend claims a given slot, so two backends do not both send.
  - The new `seq` is persisted before sending, so a lost response, a crash or a timeout can never cause a `seq` to be reused. The next attempt claims a new one. Gaps in `seq` are normal and harmless.
  - The #391 writer guard, once merged, stops a second backend from running at all. This design is correct without it. If two writers did race a send, the worst case is a false sequence flag, which staff clear.
- **Isolation guarantees.** These are tested (§9):
  - The job is a self-contained `@Cron` tick that returns immediately when the link is disabled. It catches every error and never rethrows.
  - It touches only `control_link` and a read-only snapshot of the backup tables.
  - It uses `AbortSignal.timeout(90s)` (cold-start margin; the tick never blocks other work), and the health probe has a 2 s DB statement timeout.
  - It shares no transaction with order, payment or closing code paths.
  - No POS route reads `control_link` except the settings page.
  - Removing Control entirely, or ingest being down, changes nothing for the POS.
- **Settings page** (`apps/web/app/(dashboard)/settings/control`) shows:
  - an explanation and the fixed URL,
  - the live JSON preview, with a one-line plain-language label per field,
  - a consent checkbox, with the privacy text from §12,
  - the pairing code input,
  - after pairing: *Linked to Nventra Control* (no business name), last sent, last result, next attempt, *Show last sent data* (from `lastSentBody`), *Send now* and *Turn off*.
- **One-click disable.** *Turn off* does the following:
  1. Claims a `seq` as above, then sends a signed `POST /fleet/v1/unenrol` with the 90 s timeout. Control applies the same sequence rules as a check-in: only a new `seq` is accepted, so a replayed or stale unenrol changes nothing. On acceptance Control sets the install to `revoked` with reason `owner_disabled` and writes the audit event `fleet.install.unenrolled`. After that every request with that key gets `401 revoked`.
  2. Then **always** wipes the key, `installId` and `seq` locally, whether Control answered or not.
  3. Shows either "Control was told" or "Control could not be reached. It will show this install as silent."

  Turning it on again requires a new code.
- **Copy and i18n.** English and Hindi strings follow `docs/I18N.md`.

## 8. Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| Internet flood or garbage to ingest | Separate process and DB role, exact-path POST-only web route with cheap rejection, ingest env allow-list, server connection limits, 4 KiB cap, strict schema, in-memory key map so unverified traffic costs no DB work, a global failure bucket that verified installs never consume, per-install and verified-global limits | Bandwidth, CPU or connection saturation of the free-tier host delays check-ins and can slow staff Control, which shares the instance (§5.3). Every POS is unaffected. Mitigation: the cheap web-route rejections, caps, and the `CONTROL_FLEET_INGEST_ENABLED` off switch. |
| Forged check-ins (fake health or versions) | Ed25519 per install, server-assigned id, signatures over method, path, id, seq and body hash | Whoever controls a paired POS can lie about its own telemetry. This is acceptable because Control takes no automated action. |
| Enrolment-code guessing or theft | 80-bit random code, single use, 24 h expiry, digest at rest, uniform errors, enrol limits, enrolment only through `fleet_enrol` | A stolen unused code lets an attacker attach a fake install to that business. The code holder learns nothing about the business. Staff see the unexpected install and revoke it. |
| Replay of captured requests (from a Render log, a proxy log or a leaked request log) | Replay of any seen `(seq, body)` pair is a no-op `409`; stale requests only flag; the path is signed | A replay older than the 90-day record raises a sequence flag that staff clear. It can never block an install. |
| DB clone or restore | Sequence flags for staff; the key is sealed to `CONTROL_LINK_KEY` or `JWT_SECRET` | In the pilot a clone keeps sending until staff revoke it (Q3). |
| Two backends on one DB | `seq` claimed atomically in the DB before signing, slot claim under an advisory lock; the #391 guard (when merged) adds readiness failure | At worst a false sequence flag. |
| Control DB or backup leak | Only public keys and SHA-256 code digests are stored; telemetry contains no customer data; request records hold no telemetry and only the day | The business-to-install mapping and version and health data leak. Low sensitivity, but it shows which installs are outdated, so treat it as confidential. |
| POS DB or backup leak | Private key sealed with AES-GCM under a key derived from `CONTROL_LINK_KEY` or `JWT_SECRET` | Safe for a `pg_dump`-only leak. A **volume-level** CasaOS backup carries `/data/state/jwt-secret` too, so an attacker could forge that install's telemetry until revoked, unless `CONTROL_LINK_KEY` is kept outside the volumes. |
| Compromised ingest process | Ingest can call only `fleet_enrol` and `append_fleet_audit_event`, which fix `actor_type = 'install'` and the action list; column grants; a trigger keyed on role membership | A compromised ingest can corrupt telemetry and flag or owner-disable installs. It cannot write staff or system audit events, attach installs without a valid code, or read business or staff data. |
| Control (or a MITM) attacks the POS | No command channel; the POS parses only an enum and integers from a ≤ 4 KiB response; no redirects; HTTPS with CA verification; URL not UI-settable | A compromised Control can only influence the check-in timing, within the 24–48 h clamp, and move the POS's `seq` forward. |
| Malicious or curious POS staff | Owner-only permission, instance-scope rule for multi-restaurant instances, audit rows; the preview shows exactly what is sent | — |
| Opening hours inferred from timing | Random per-install send slots, no send on boot, `last_seen_at` stored to the hour and request records to the day | Whether a box answers its one daily slot shows, very coarsely, whether it is on at that time. `uptime: lt1h` at a slot shows that a boot happened in the hour before it. |
| Hosting provider (Render) | TLS to Render; no customer data in bodies | Render (Q5, answered) terminates TLS, so it sees source IPs and bodies in clear and may log them. Named in the privacy notice. |
| Check-in used as a kill switch or gate | By design nothing reads its result except the settings page; a test asserts that checkout, refunds and closing work with ingest unreachable and with a `revoked` response | — |
| Privacy creep in future versions | Strict shared schema; a test fails if the payload gains a key not in the reviewed allow-list; any new field needs a design change and owner approval | — |
| Staff abuse inside Control | Column grants, recent 2FA for enrol and manage, hash-chained audit | — |

## 9. Test plan

**Unit (Jest, no network):**

- Payload builder:
  - Every field maps from fixtures.
  - The updater `error` and `step` strings never appear.
  - `db.schemaVersion` is exactly 14 digits, even when the migration name carries text.
  - A deny-list fuzz test: restaurant, branch, hostname and migration-name values seeded in fixtures must not appear in the serialized body.
  - The strict schema rejects any extra key, including `sentAt` and `writerGuard`.
  - Every enum is exhaustive.
- Signing: canonical string, golden vectors, tamper and mismatch rejection, path binding (a check-in signature fails on `/unenrol`).
- Sealing round trip with `CONTROL_LINK_KEY` and with the `JWT_SECRET` fallback; failure on different key material; failure when the ciphertext is moved to a row with another `installId` (GCM additional data).
- Scheduler: slot computation from `slotOffsetSec`, no send on boot, missed slots skipped, backoff, `Retry-After` and `nextAfterSec` clamps, `sequence_stale` moves `seq` forward and never backward.
- Code generator: alphabet, entropy, normalisation of user input (case, dashes).
- Response parser: ignores text and unknown fields, rejects oversize bodies, rejects a negative or out-of-range `lastSeq`.
- Ingest limiter: verified requests never consume the failure bucket; unknown `installId`s create no per-install bucket; the per-peer LRU stays within its cap; per-peer buckets are off without `CONTROL_INGEST_TRUSTED_PROXY`.
- Ingest logging: no log line contains the client address or the body.

**Real PostgreSQL 16 integration (Control):**

- Enrolment: atomic code consumption under a concurrent double-submit (exactly one winner), expired, revoked and archived-business codes, composite outlet FK; `fleet_enrol` returns `null` for every failure.
- Sequence handling (H1):
  - Replay of request N-1 and of N-5 gives `409 duplicate` and **no** state change (no flag, no `last_seq` change, no snapshot change, no audit).
  - An unseen body at a stale `seq` gives `409 sequence_stale`, flags the install, keeps it `active`, and does not overwrite the snapshot.
  - A replay older than the request-record retention flags and does not block.
  - `seq` monotonicity under concurrent requests.
- Revoked behaviour; unenrol accepted once; a replayed or stale unenrol changes nothing.
- Grants (H2, L3, L4): run as the ingest login and prove it:
  - cannot call `append_audit_event`;
  - cannot use `append_fleet_audit_event` to write a `staff`, `system` or non-`fleet.install.*` event;
  - cannot read or write `fleet_enrolment_code`, staff, portal, billing, ticket or business tables;
  - cannot insert into `fleet_install` directly;
  - cannot set `status = active`, change `public_key`, `business_id` or `outlet_id`, or lower `last_seq`, through the inherited group (trigger membership test).
- The general `append_audit_event` rejects `actor_type = 'install'`.
- Audit: every audited action appends exactly one chained event in the same transaction, and a rollback leaves no event.
- Retention: the purge job deletes only request records older than 90 days, and snapshots 180 days after revocation.

**Real PostgreSQL 16 integration (POS):**

- The migration grants `system.control_link` only to OWNER.
- Instance scope: on a two-restaurant instance, an OWNER of only one restaurant cannot pair but can turn off.
- `control_link` is in `LOCAL_TABLES` (existing spec).
- Sequence claim (H3): two concurrent ticks against one DB never send the same `seq`, and only one of them sends for a given slot. A `seq` persisted before a simulated crash during the network call is never reused.
- Unpaired POS: a fetch spy plus a fake ingest that counts requests show **zero outbound requests** on boot, on the upgrade migration, on the settings page and on the preview.
- Pairing consent: `POST pair` without `consent: true` or with an unknown consent version is rejected; both are in the audit row. A changed ingest origin after pairing stops sending.
- Enrol idempotency: a repeat of the same `(code, public key)` returns the same `installId`; a different key gets `invalid_code`.
- Render routing (Control): the web route rejects non-POST, wrong paths, wrong Content-Type, missing or oversized `Content-Length`, chunked bodies and a missing signature header; strips the proxy secret and client-address headers; returns 404 when `CONTROL_FLEET_INGEST_ENABLED` is off; `supervisor.test.mjs` asserts the ingest env allow-list, the API child's env lacks the ingest URL, loopback binding, and that an ingest crash restarts only ingest.
- Key map: no periodic DB query when idle; unknown ids never cause a DB read.
- Isolation: with ingest unreachable, returning 500, or returning `revoked`, the existing checkout, refund and closing regression specs pass, and the tick never throws.

**Browser (Playwright, POS and Control fixtures, synthetic ingest on localhost):**

- The owner sees the settings page and a cashier or ADMINISTRATOR does not.
- The preview equals the request body captured at the fake ingest.
- Pair → last sent → turn off clears the link and Control shows the install revoked.
- The POS never displays a business name from Control.
- In Control, a Support role sees the fleet but no code, revoke or clear-flag buttons, and a Manager can issue a code, revoke and clear a flag.
- The outdated, silent and sequence-flagged filters render.
- Hindi strings render.

**Security review** of the implementation PRs, which touch auth and a public endpoint. The design was reviewed on 11 Dec 2026 (§14).

## 10. Rollout and compatibility

1. **Control first.** Deploy the schema migration, the new code and the ingest process. Drain the old staff API instances. Only then run the grants migration (§6.2). Ingest stays off (`CONTROL_FLEET_INGEST_ENABLED` unset, route returns 404, process not started) until the owner approves exposure, then the flag is turned on (Q5).
2. **POS release (minor version).** Add the `control_link` table and the owner permission migration (additive; a rollback leaves an unused table) and the updater `UPDATER_VERSION` field. Pairing is off by default, so an upgrade changes nothing until an owner pairs.
3. **Compatibility:**
   - Older POS versions have no feature and never appear. Control treats "not enrolled" as unknown and never as outdated.
   - Older updater images return no version, so the field is `null`.
   - Payload `v` is additive-only: new optional fields can arrive in later POS versions, and Control rejects `v` greater than it supports with `unsupported_schema`. The POS then backs off for 48 h and shows "Control needs an update".
4. **Pilot:** only after the lawyer has reviewed the privacy and consent text (§12, Q10: a hard gate). Then the owner's own demo install, then one or two friendly restaurants, before announcing.

## 11. Phased tasks (sizes: S ≤ ½ day, M ≈ 1–2 days, L ≈ 3+ days)

| # | Task | Size | Depends on |
|---|---|---|---|
| F0 | Shared `control-fleet.ts` types: strict payload schema, enums, signing canonicalisation and golden vectors | S | design approval |
| F1 | Control migration A (tables, trigger, `install` actor type, `fleet_enrol`, `append_fleet_audit_event`, `append_audit_event` change, ingest role and grants), plus operator SQL and README | M | F0 |
| F2 | Ingest process: enrol, check-in, unenrol, sequence classification, in-memory key map and limits, uniform errors, 4 KiB cap, PG integration tests | L | F1 |
| F3 | Control migration B: `cc.fleet.*` keys in the registry and seeded role grants (separate deploy) | S | F2 deployed and drained |
| F4 | Staff API: codes, install list and detail, revoke, label, clear flag, release policy, request-record purge job | M | F1, F3 |
| F5 | Control UI: fleet page, business *Installs* section, code dialog, Playwright tests | M | F4 |
| F6 | Updater `UPDATER_VERSION` in `/v1/status`; `NVENTRA_INSTALL_KIND` in each packager | S | — |
| F7 | POS: `control_link` table, owner-only permission and instance-scope rule, payload builder, sealing (generalised `secret-box.ts`), signer, slot scheduler, sequence claim, isolation tests | L | F0, F6 |
| F8 | POS settings page, preview, pair, send-now, disable, i18n, Playwright tests | M | F7 |
| F9 | Docs: `docs/CONTROL-CHECKIN.md` (owner-facing, including the `CONTROL_LINK_KEY` and CasaOS volume-backup note), privacy text draft for the lawyer, release notes, support runbook | S | F7 |
| F10 | Pilot on the owner's install, threshold tuning | S | all |

F2 with F7 and F5 with F8 can proceed in parallel once F0 lands. Every task goes through the standard gates in RULES.md (test-first, draft PR into `staging`, review, audit, ci-gate).

## 12. Privacy and legal notes (for the owner's lawyer; not legal advice)

- **Whose data it is.** The data is about a business's software install, not about customers. Under the DPDP Act 2023 it may still be personal data where the business is a sole proprietor, because it is linked to an identifiable owner through the Control business record.
- **Nventra's role.** Nventra would be the Data Fiduciary for this telemetry. The purpose is support and update outreach. Consent comes from the opt-in checkbox and is withdrawn by *Turn off*, which also tells Control. Any restaurant owner on the instance can turn it off (§7).
- **Retention.** §5.5 should be stated in the notice.
- **Source IP.** Under GDPR a source IP is personal data. The `verifactu` module suggests EU (Spanish) installs may exist, so confirm whether the GDPR notice applies. The ingest application does not store or log IPs, but it processes them transiently.
- **Hosting provider (Render).** The notice must say that the connection is served by Render (the host chosen under Q5), which terminates TLS, **sees the source IP and the request contents, and may log them** under its own terms. The request contents are the allow-listed fields of §3 only.
- **Text to update (draft only, for the lawyer):**
  - the website Privacy page (`nventra-pos-website`): a new "Optional install check-in" section;
  - the consent copy in the POS settings page;
  - `COMPLIANCE-INDIA.md` (POS repo), clarifying that the restaurant remains the Fiduciary for its customers' data and that this feature transfers none;
- **AGPL:** no impact. The feature is in the open source, and self-hosters can point `CONTROL_CHECKIN_URL` at their own Control or leave it off.

## 13. Open questions for the owner

Numbers are kept stable so earlier references still work. All questions were answered by the owner on 11 Dec 2026 (recorded in `PROJECT.md` §5); each answer is marked below and carried into the body sections it affects.

1. **Q1 Cadence:** is twice a day, with "silent" after 72 h, right? Or once a day, with silent after 7 days?
   - **Answered 11 Dec:** once a day, with "silent" after 3 days. Applied in §6.3, §7 and §8.
2. **Q2 Backup recency:** include the backup-age buckets in the payload (recommended: biggest data-loss signal), or leave them out of v1?
   - **Answered 11 Dec:** yes, include the backup-age buckets. §3 keeps them (the group stays optional on the POS).
3. **Q3 Clone handling after the pilot:** in the pilot a stale sequence only flags the install for staff, so a restore needs no re-pair and a clone keeps sending until staff revoke it. After the pilot, should an install that is flagged repeatedly (for example 3 times in 7 days) be blocked automatically until re-paired, or stay flag-only?
   - **Answered 11 Dec:** stay flag-only. §5.1 and §15 keep the pilot behaviour.
4. **Q4 Retention:** 90 days of request records (sequence, body hash and day only; no telemetry history), and deletion of snapshots 180 days after an install is revoked?
   - **Answered 11 Dec:** yes: 90 days of request records, snapshots deleted 180 days after revoke (§5.5).
5. **Q5 Public endpoint:** ingest must be reachable from the internet. Which free option on owner hardware (for example a free tunnel service, after its terms are checked, or a port-forward with a free TLS certificate)? The chosen provider will see source IPs and request bodies, and this goes in the privacy notice. Until decided, ingest stays unpublished.
   - **Answered 11 Dec:** ingest runs as a third process inside the combined Render Control service (PR #440, `deploy/control` supervisor) under `/fleet/v1`, with its own port and its own SQL role. Render terminates TLS and sees source IPs and bodies, stated in the privacy notice (§12). Send slots fall inside the Render keep-alive window (07:00 to 24:00 IST, narrowed to 07:30 to 23:30, §7). Ingest stays unpublished until the owner approves the rollout (§10).
6. **Q6 Customer portal:** should customers see their own installs' versions and health in the portal (read-only), or staff only for now?
   - **Answered 11 Dec:** staff only. Customer-portal view stays deferred (§15).
7. **Q7 Roles:** default grants as proposed (Support read only; Manager read, enrol and manage)? Should Marketing get `cc.fleet.enrol` for onboarding?
   - **Answered 11 Dec:** as proposed; Marketing gets no `cc.fleet.enrol` (§6.2).
8. ~~**Q8 Confirmation names**~~ — **resolved:** the enrol response returns no business or outlet name to the code holder. Staff confirm the install in Control.
9. **Q9 Default URL:** should the POS ship with Nventra's ingest URL built in (pairing still requires a code), or require `CONTROL_CHECKIN_URL` to be set at install?
   - **Answered 11 Dec:** Nventra's ingest URL is built in; `CONTROL_CHECKIN_URL` overrides it, and blank turns check-in off. The feature stays off by default and pairing still needs a code (§5.1).
10. **Q10 Lawyer:** please have the privacy text and consent copy (§12) reviewed before the pilot.
   - **Answered 11 Dec:** the lawyer review of the privacy and consent text (§12) is a **hard gate before the pilot** (owner to-do). No pilot enrolment before it is done.
11. **Q11 Multi-restaurant instances:** pairing needs the owner permission in every restaurant on the instance, and turning off needs it in any one restaurant (§7). Is that the right rule?
   - **Answered 11 Dec:** yes, the rule stands (§7).

## 14. Changes after security review (11 Dec 2026)

The independent security review of head 25eacda requested changes. Each finding maps to a resolution:

| Finding | Severity | Resolution | Where |
|---|---|---|---|
| H1: replaying an older captured request forces `conflict` and locks the install out | HIGH | Control stores `(seq, body_sha256)` per accepted request in `fleet_request_seen`. A stale `seq` whose pair matches is a no-op `409 duplicate`. An unseen body at a stale `seq` only **flags** the install for staff and never blocks; the `conflict` status is removed. Tests for replay at N-1 and N-5. | §4.4, §5.1, §5.2, §9 |
| H2: ingest could forge staff or system audit events through `append_audit_event` | HIGH | New SECURITY DEFINER `append_fleet_audit_event` fixes `actor_type = 'install'` and allows only `fleet.install.{enrolled,seq_flagged,unenrolled}`. Ingest has no EXECUTE on `append_audit_event`, which in turn now rejects `install`. A grants test covers this. | §6.1, §9 |
| H3: the scheduler relied on a single-writer lock that does not exist | HIGH | Wording fixed: the guard is being built under #391 (owner decision 11 Dec: a session-level advisory lock held for the backend's lifetime; a second writer fails readiness) on `claude/391-writer-guard`, not merged. Regardless, each send claims its `seq` with `UPDATE … RETURNING` under `pg_try_advisory_xact_lock`, committed before signing and before the network call. `writerGuard` is dropped from the payload. | §2, §3, §7, §9 |
| M1: per-peer limits behind a shared tunnel block everyone; unknown ids grow `fleet_limit`; "accept, coalesce" contradicted 429 | MEDIUM | In-memory buckets replace the `fleet_limit` table. Unverified traffic costs no DB work (in-memory key map) and is capped by a global failure bucket that verified requests never consume. Per-install buckets are keyed only after the signature verifies. Per-peer buckets count failures only and are on only with a trusted proxy. Memory is bounded. Per-install excess gets a plain 429. | §5.4, §9 |
| M2: boot-relative send timing plus exact `received_at` history reveals opening hours | MEDIUM | Sends at random per-install slots fixed at pairing, with no send on boot and missed slots skipped. The post-update send is cut. No telemetry history. `last_seen_at` is stored to the hour, and request records to the day. The residual is stated. | §3, §5.5, §7, §8 |
| M3: key rotation underspecified; `/unenrol` replayable | MEDIUM | Rotation is cut from the pilot (revoke and re-pair instead), which also removes `rotateKey` from the response. `/unenrol` claims a `seq` and follows the same sequence rules, and the path is signed. | §4.5, §5.2, §7, §15 |
| M4: sealing with JWT_SECRET is weaker on CasaOS than claimed | MEDIUM | Sealing follows `secret-box.ts`: optional `CONTROL_LINK_KEY`, otherwise HKDF from `JWT_SECRET`, with `installId` as GCM additional data. The CasaOS volume-backup caveat is stated, and the guarantee is narrowed to "a `pg_dump`-only leak". | §2, §4.3, §8 |
| L1: `schemaVersion` could carry free-text migration names | LOW | Only the 14-digit timestamp prefix is sent. | §3, §9 |
| L2: instance-wide link, per-restaurant permission | LOW | Pairing needs `system.control_link` in every active restaurant; turning off needs it in any one. Confirmation asked as Q11. | §7, §13 |
| L3: ingest had direct INSERT and code-column access | LOW | Enrolment goes through SECURITY DEFINER `fleet_enrol`. Ingest has no access to `fleet_enrolment_code` and no INSERT on `fleet_install`. | §4.1, §6.1 |
| L4: trigger must test role membership | LOW | The trigger uses `pg_has_role(current_user, 'control_fleet_ingest', 'MEMBER')`, excludes superusers, and also locks `public_key`, `business_id`, `outlet_id` and `last_seq` monotonicity. | §6.1 |
| L5: the tunnel or proxy sees IPs and bodies; the ingest logger must not log `req.ip` | LOW | Named in the privacy notice and in Q5. Ingest never logs the client address or the body, with a test. | §5.3, §5.5, §8, §12 |
| L6: Q8 confirmation names | LOW | Default: the enrol response returns no name. Q8 is resolved. | §4.1, §13 |
| L7: wrong #391 reference | LOW | Corrected in §2 and §7. | §2, §7 |
| Suggested pilot cuts | — | All applied: rotation, the DB `fleet_limit` table, `minimum_supported_version` and the Unsupported chip, `replaced_by`, `writerGuard` and the `sentAt` skew display, and the telemetry history (only the minimal request record for H1 is kept). | §15 |
| Testability additions | — | All four added. | §9 |

### Re-review round (Opus, head 70b2f57)

| Finding | Severity | Resolution | Where |
|---|---|---|---|
| N-H1: Render ingest path unspecified (env leak, proxy-secret leak, client-controlled XFF, no publication switch) | HIGH | New §5.3 *Render routing*: exact-path POST-only web route, header stripping, loopback bind, ingest env allow-list, per-peer limits off, `CONTROL_FLEET_INGEST_ENABLED` default off; tests added. | §5.3, §5.4, §9, §10 |
| N-M1: false failure-isolation claims on the combined service | MEDIUM | Claims dropped and the residual stated; non-fatal ingest child with backoff; cheap web rejection; heap and connection caps. | §5.3, §5.4, §8 |
| N-M2: 60 s key-map refresh keeps Neon awake | MEDIUM | Load at start, in-process updates, `401 revoked` eviction, lazy refresh only on traffic. | §5.4, §9 |
| N-M3: cold starts vs POS timeouts; enrol not retry-safe | MEDIUM | Idempotent `fleet_enrol` per `(code, public key)`; 90 s timeouts and wake-up message; slots 07:30-23:30 IST (`[7200, 64800)` s). | §4.1, §5.1, §7, §9 |
| N-L1: inconsistent `nextAfterSec` clamp | LOW | 24-48 h everywhere. | §5.2, §7, §8 |
| N-L2: stale "private staff API" text | LOW | Reworded: public via the web proxy behind login, TOTP and the proxy secret. | §2, §5.3 |
| N-L3: leftover pending, tunnel and owner-hardware wording, Q4 reference, garbled §6.2 row | LOW | All cleaned. | §1, §3, §5.5, §6.2, §7, §8, §12, §13 |
| N-L4: built-in URL safeguards | LOW | Zero-outbound test for an unpaired POS; `consent` and consent version required in `POST pair` and audited; paired origin stored, sending stops if it changes. | §7, §9 |
| N-L5: enrol-failure bucket can be held exhausted | LOW | Residual corrected; a 1-per-10 s trickle is admitted; clear failure message and fresh code. | §5.4 |

## 15. Deferred after pilot

These are cut from the pilot. Each needs its own design update and review before it is built.

- **Key rotation** (`/fleet/v1/rotate`, the 90-day timer, `rotateKey` in the response, `key_version`, ingest UPDATE on `public_key`). Until then, a compromise is handled by revoke and re-pair. If it returns: old-key acceptance only when `newPublicKey` equals the current key, `seq` consumption, the stolen-key race, and no server-driven trigger.
- **Automatic blocking on sequence conflicts** (`conflict` status). The pilot only flags (Q3).
- **A DB-backed limit table** (`fleet_limit`). Only needed if ingest ever runs as more than one process.
- **`minimum_supported_version`** and the *Unsupported* chip. *Outdated* against `latest_version` answers the owner's ask.
- **`replaced_by` linking** between installs. Revoking with reason `replaced` is enough for a handful of installs.
- **`writerGuard` health field.** Can be added once the #391 guard is merged, as a new allow-listed field with owner approval.
- **`sentAt` and the clock-skew display.**
- **Telemetry history** (`fleet_checkin_history`). The latest snapshot covers the pilot. If added, it must keep day-level timestamps (M2).
- **The extra send after an update.** The next slot reports the outcome.
- **Customer-portal fleet view** (Q6).
