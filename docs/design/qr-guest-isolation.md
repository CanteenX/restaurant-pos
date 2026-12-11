# QR guest order isolation (#395)

## Table identity and first-round approval

The printed QR stays indefinitely and identifies one restaurant, branch and table.
It grants menu discovery and the bounded waiter call, but carries no visit
authority. Starting a visit from this table identity uses a distinct server
exchange; its first round always waits for one staff tap. Later rounds go
directly to the kitchen unless an approval rule below applies. A signed
on-screen code rotates every two minutes and may start a visit without that
first-round tap. The restaurant-wide **staff approval** setting defaults OFF
and, when ON, requires approval of every round for either entry mode.

A copied printed code can still start a pending visit or generate a bounded
waiter notification from elsewhere. Staff must confirm the party at the table
before approving; the tap is a human presence check. A copied on-screen code
can be used remotely within its two-minute lifetime and is not proof of
presence. An invited participant can continue using their credential until
revoked or expired. Rate limits, the unpaid threshold and staff termination
bound these risks. Release invalidates visit and display generations without
invalidating the print.

## One visit and one shared order per table

Use the existing table plus restaurant and branch scope. Under the table lock,
create at most one active visit per table, with a database uniqueness invariant.
At most one live QR order (including a pending or billed order) can occupy the
table. If a staff tab already occupies it, direct guests to staff; never attach
to that tab. Treat an expired visit with an outstanding order the same way.
Staff resolves that bill before another visit may order. Multiple phones
participate in one visit and one order. A fresh scan during a visit displays
“Join with your table code or ask staff” without disclosing the order or party.

The first phone receives a join code generated from 128 random bits using a
CSPRNG, displayed as a scannable code and a copyable string. Store only its
hash with visit, restaurant, branch and table scope. It is reusable by the
party for ten minutes. Reissuing it invalidates the previous code; ending the
visit revokes every code and participant. Exchange it atomically for a separate
256-bit opaque CSPRNG credential per phone, also stored hashed. Check scope and
expiry after locking and budget invalid guesses against table and IP limits.
Possession of the printed QR never substitutes for an invite. Unknown, wrong
scope, expired and revoked credentials produce identical denial responses.

Use a dedicated `__Secure-nventra-qr-visit` cookie (Secure, HttpOnly, SameSite=Lax,
host-only, Path=/api/v1/public/qr), separate from staff sessions. A successful
join/start at another table replaces the browser's cookie and revokes its old
participant credential without ending the old party's visit. Merely scanning
does not switch it. Verify Origin and CSRF protection on mutations, remove
bootstrap codes from URLs, and use no-store/no-referrer. Status is limited to
the linked QR order and batch state. Never expose another table's order, staff
tab, guestName or openRequests. Guest name is optional personal data and stays
out of status, tokens, logs and metrics.

A printed visit has ten minutes from creation to submit its first round.
Once submitted, staff have a separate ten-minute approval window counted
from submission. Retries, edits, joins and polling never extend either
deadline. The maximum combined hold is twenty minutes. Expiry rejects
pending rounds and releases the hold under the table lock without dispatch. The guest phone displays a single-use,
uniform eight-digit decimal match code (about 26.6 bits); store a keyed
digest scoped to the visit and first round. Authorized staff enter the code
shown in person; only a matching code permits approval. Five failed guesses
invalidate it and require ending the pending visit. Consume the code in the
approval transaction and never log it. The pending card includes one-tap
**End and reject**, which revokes the visit and rejects its pending batches.
Visit starts have separate table and restaurant-wide IP start budgets.
Use the same neutral “Please ask staff to order” response when either is
exhausted. Authorized branch staff with qr_orders.approve can mint a POS
one-time start code for the table; the POS one-time start code is an
eight-digit random decimal, valid for two minutes, hash-verified, and
consumed atomically, with at most five failed attempts. It bypasses only
the exhausted shared table-start budget and can replace an unapproved
printed hold in the same transaction. It never overrides an approved
visit, a staff tab or an unpaid bill, and retains the first-round match
and staff approval. If the IP budget is exhausted, staff can still take
the order. Distributed use of copied prints can still consume the public
start budget or repeatedly occupy unapproved holds until staff intervene.

## Visit lifecycle and existing order transitions

In `orders.service.ts`, revoke on the checkout mutation that marks the bill
PAID, cancellation/rejection to CANCELLED, and the table's transition to
AVAILABLE through `releaseTableIfIdle` or an explicit release/reset path.
BILLED is not PAID: an unsettled bill still owns the table. Revoke before
finishing a merge involving the QR order, including merge into a staff tab.
Moving the bill to another table revokes the visit rather than carrying it
along; occupied-target checks and current one-bill rules still apply. A split,
void, refund or staff reopen never reattaches or revives a visit. Rejecting a
repeat-round batch does not cancel the bill or end its visit. Explicit staff
termination revokes credentials and pending rounds while leaving the bill to
staff. Increment the display generation on visit end or release.

Visits expire after 90 minutes idle or six hours from creation, whichever
comes first. Accepted activity means a valid join or an authorized write;
polling, invalid requests and notifications do not extend the idle deadline.
Use a server clock, revoke synchronously at lookup even if background cleanup
has not run, and cancel pending rounds without dispatch on revocation.
Serialize mutations under the established table → order lock order, locking
multiple tables deterministically. Re-read scope, deadlines and state before
writes. A visit can only link to the QR_ORDER it created, never to a reopened
or converted order.

## Acceptance, pricing and limits

Force AcceptanceStatus PENDING for the printed first round, every round
while approval is ON, and every round exceeding the unpaid cap, regardless
of branch autoConfirmOrders. Current staging OrdersService.createOrder
branches on autoConfirmOrders for requireAcceptance; introduce an explicit
mandatory gate ahead of that branch. First orders use order acceptance;
repeat rounds use the same PENDING state on the batch, leaving the existing
order's acceptance unchanged. Store repeat rounds requiring approval as pending
batches separate from live order items. Every pending first or repeat round
must be invisible to automatic KOT, manual retry and scheduled dispatch until
approved. Audit the staff decision separately. Commit acceptance, insertion of
approved items and a deduplicated outbox event together. On approval recheck
visit/link/state, menu and server prices. If pricing changed, require the
guest to resubmit rather than dispatch a changed total. Rejecting or expiring a
pending round emits no KOT. Changing the setting does not auto-accept pending
work. Deduplicate submissions by visit and normalized request fingerprint;
reusing an idempotency key with another payload fails. Approval, expiry and
bill close must race safely under the same locks.

Use server menu base price and modifier prices, excluding website priceAdjust.
Ignore client totals. Migrate Order.createdById to nullable and introduce an
origin enum. Reject QR_ORDER from staff create APIs. Backfill guest origin only
where the legacy guest path is verifiably identified; do not infer guest
origin from QR_ORDER alone, since old staff APIs accepted it. Retain
ambiguous historical rows with their existing attribution. Enforce a
database CHECK requiring a creator for staff-origin rows and null for
guest-origin rows. Migration adds the origin column with a staff default
and relaxes creator NOT NULL. Old binaries assume a creator, so rollback
after writing guest rows requires a compatible build or restoring the
pre-upgrade snapshot per the checkout rollback runbook. New QR guest orders
write a null creator; staff-created orders retain a required creator by
origin-aware validation. Audit approval actor separately. Staff sales reports
group QR-origin orders in a Guest QR bucket. HR staff sales also exclude guest-origin rows from employee totals. Aggregator attribution is outside
this migration.

Store per-restaurant settings with API and server validation. These proposed
bounds retain all owner-approved defaults and reject out-of-range values
rather than allowing unlimited settings.

| Limit | Default | Minimum–maximum |
|---|---:|---:|
| Requests/min per visit | 30 | 10–120 |
| Requests/min per IP | 60 | 1–240 |
| Requests/min per table | 120 | 10–480 |
| Visit starts per table per 10 min | 3 | 2–10 |
| Visit starts per IP per restaurant per 10 min | 12 | 3–60 |
| Lines per round | 25 | 1–50 |
| Quantity per item across modifiers | 20 | 1–40 |
| Unpaid approval threshold | Rs 10,000 | Rs 100–50,000 |
| Visit idle expiry | 90 min | 5–180 min |
| Visit absolute expiry | 6 h | 1–12 h |
| On-screen code lifetime | 2 min | 30 s–2 min |
| Join code lifetime | 10 min | 1–10 min |

Keep idle at or below absolute expiry. The ten-minute printed hold, waiter
cooldown and match-code protections are separate fixed safety controls. Apply
all applicable budgets with shared counters and trusted IP resolution. Limit
request bytes. Poll at most once every ten seconds per session to leave
room for writes at the ten-request minimum. Serialize projected unpaid value checks against concurrent
rounds, including pending server-priced amounts and committed payments; force
approval above the threshold.

## Requests, permissions and realtime

A table code alone may call the waiter at most once per two minutes per table,
across all callers, using an atomic shared cooldown. Return the same accepted
response for a new or suppressed call, without disclosing a pending request.
Bring-the-bill requires an active visit scoped to the bill; coalesce repeat
calls and apply visit/table/IP budgets. The legacy table-token-only
`/request` route must reject BILL. Remove `openRequests` from all table-token
responses and omit it from guest status too. Invalid, expired or foreign visit
credentials share one denial shape.

Add these explicit keys to packages/types/src/permissions.ts and use the exact
decorators below. Staff authentication and a live UserBranch assignment for the
target branch are required, without an owner/admin branch bypass.

| Action | Decorator |
|---|---|
| Approve or reject first and repeat rounds | `@Auth('qr_orders.approve')` |
| Change the restaurant approval setting | `@Auth('qr_orders.settings.manage')` |
| Show or rotate on-screen table codes | `@Auth('qr_orders.display.manage')` |
| End a visit | `@Auth('qr_orders.visits.end')` |

Seed approve and visits.end for Owner, Administrator, Restaurant Manager,
Cashier and Waiter; settings.manage for Owner and Administrator;
display.manage for Owner, Administrator and Restaurant Manager. Add no
PERMISSION_IMPLIES entries. Run an idempotent upgrade backfill inserting only
the new keys for these built-in roles by stable identity in each restaurant.
Do not copy grants to custom roles or overwrite existing unrelated grants.
Use the same defaults for new installs.

For the restaurant-wide write, require the explicit restaurant-scoped grant
and a verified assignment to the selected management branch in that restaurant;
the branch assignment alone does not authorize changing the setting.
Send pending and decision notifications via emitToUsers to staff with current
approval permission and matching branch, with IDs only. Accepted rounds use
the normal authorized staff order/KOT events; waiter/bill notifications go
to the assigned waiter if active and assigned to the branch. If absent or
ineligible, notify active branch-assigned staff with tables.manage via
emitToUsers. Leave the request visible to that entitled staff queue even when
no recipient is online. Guest clients poll the scoped endpoint.
Guest cookies never authenticate Socket.IO, staff APIs or staff room joins.

## Display signing and rollout

Server-mint displayed codes using HMAC-SHA256 with the full 256-bit tag, strict
canonical encoding, constant-time comparison and purpose, key ID, restaurant,
branch, table, display generation, issued-at and expiry bound into the signed
payload. The server clock sets and validates expiry; tolerate up to five
seconds of future issued-at skew without extending the two-minute expiry.
Staff holding display.manage and branch assignment issue a short,
single-use pairing code (eight random decimal digits, two minutes, five
failed attempts). Enter it on the device to mint the credential; the
long-lived secret never appears on the staff screen. Pairing expires after
at most 30 days and requires re-pairing. Staff see last-used time and can
revoke in one tap. Limit device code fetch to one successful mint per
rotation interval, returning the same current code on bounded retries. Store only its hash; bind it to one
restaurant, branch and table, and authorize only fetching server-minted
codes. Rotate/revoke on reassignment or loss; revocation also invalidates its
display generation. Displays hold no signing key or staff session, allowing
guest-side placement without granting POS access.

Use a dedicated QR signing keyring independent of JWT_SECRET. Self-host first
boot generates a random 256-bit key atomically in protected persistent
configuration when absent; never silently replace invalid or lost configured
keys. Reject placeholders and invalid keys; a shared deployment provisions
one protected keyring across instances. For ordinary rotation mint with the
new key ID and verify the previous ID only for the existing two-minute window
plus five seconds, still enforcing each original expiry. On compromise retire
the key ID immediately with no overlap, bump all display generations, revoke
visits established with the compromised signing key, and audit the incident.
Printed table identity remains unchanged.

Ship phase 0 and the visit flow atomically in one release. Disable legacy
status, order and BILL handlers without a grace period; every new status or add
requires a matching visit and targets only its QR_ORDER. The unchanged
`/order/<qrToken>` URL opens the new page and displays the menu. Only the
explicit **Start order** action sends a rate-limited POST with Origin and CSRF
checks. GET, page render, prefetch and link previews never start a visit. The
printed token identifies the table and never serves as a visit credential.
Old cached clients, the dead legacy ordering API, a disabled feature, and
tables held by staff tabs or unpaid bills use menu-only with “Please ask staff
to order”. An active joinable visit instead offers the join flow.

`QR_GUEST_VISITS_ENABLED` ships enabled for the update, including self-host.
Turning it off rolls back to menu-only and never reopens the legacy APIs.
Release note: “Use the same printed QR; staff confirm the first order.”
QR ordering fails closed when the backend is unavailable. Standalone POS
and offline sync never create or link visits.

## Test plan

Named regression `forces QR mandatory acceptance with autoConfirmOrders on`
covers printed first rounds, approval ON and above-cap rounds, and asserts no
KOT before approval. Test unchanged print entry, explicit POST with Origin/CSRF,
no visit on GET/prefetch/preview, cached-client fallback, atomic cutover,
off-switch rollback, ten-minute hold expiry, join/poll not extending the hold,
visit-start budget, single-use match, wrong-code limit, end-and-reject,
upgrade role grants and branch checks, and device credential scope,
single-use pairing, expiry, last-used, fetch throttling and revoke. Test
submission near the pre-submit deadline, exact approval expiry, scoped POS
fallback under a spent table budget, per-IP throttling across tables and
the database/report attribution rules.

Use an injected clock for inactivity, absolute expiry, close/release,
two-minute displays, ten-minute invites, skew, overlap and immediate key
retirement. Test concurrent scans and joins, rate-limited guesses, duplicate
rounds/approval, threshold races, modifiers and quantity caps, concurrent
approval versus revoke, and no ticket before staff acceptance. Test merge into
staff tabs, transfer, last-order release, cancellation, reject, reopen,
refund and stale cookies. Verify unchanged print after release and revoked
display generation. Exercise old-link menu-only, cross-scope and expired
request denials, indistinguishable new/suppressed waiter responses, BILL
requiring a visit, and no openRequests. Check cookie attributes, replacement
on a second table, guest socket/room refusal, uniform errors, explicit
permission/branch checks, guest attribution and privacy. Test backend outage
and offline sync fail closed. No implementation before independent approval
and #430 merge.

## Review findings

| Finding | Resolution |
|---|---|
| H1 | Table identity and first-round approval: printed first tap, display expiry, residual remote-use risk and revocation. |
| H2 | One visit and lifecycle: shared QR order, fixed merge/transfer/release semantics, no reopen inheritance. |
| M1 | Visit lifecycle maps actual order/table states and both visit timeouts. |
| M2 | One visit specifies scoped CSPRNG invites, expiry, revocation and abuse budgets. |
| M3 | Requests separates waiter and bill authority and removes openRequests. |
| M4 | Display signing specifies key generation, overlap, compromise and clock checks. |
| M5 | Acceptance defines PENDING, repeat-round staging and KOT fences. |
| M6 | Requests and realtime define exact grants, staff audiences and guest socket refusal. |
| M7 | Rollout defines immediate legacy fencing, phase 0, switch and print reuse. |
| M8 | Test plan specifies deterministic regression cases and concurrency. |
| L1 | One visit and display signing specify credential entropy and full tag. |
| L2 | One visit specifies a dedicated scoped cookie and second-table replacement. |
| L3 | Acceptance specifies server totals and guest attribution. |
| L4 | One visit restricts guestName as personal data. |
| L5 | Rollout defines offline refusal and standalone boundaries. |
| R-H1 | Display signing and rollout: existing print URL opens the new page; only explicit POST starts a visit. |
| R-M1 | One visit: ten-minute hold, single-use match, start budget, end and reject. |
| R-M2 | Acceptance and named test: forced PENDING despite autoConfirmOrders. |
| R-M3 | Permissions: exact built-in role defaults and idempotent upgrade backfill. |
| R-M4 | Display signing: revocable fetch-only device credential, no staff session. |
| R-L1 | Acceptance: creator migration, Guest QR report bucket and server menu pricing. |
| R-L2 | Limits: default and enforced per-restaurant range for each adjustable setting. |
| R-L3 | Realtime: active branch tables.manage fallback when no waiter is assigned. |
| R-L4 | Rollout: atomic phase 0 and new flow in one release. |
| N-M1 | One visit and limits: independent IP and table start budgets, neutral response, POS recovery and residual availability risk. |
| N-M2 | Display signing: secure pairing, 30-day expiry, fetch throttling and revoke. |
| N-L1 | Acceptance: confirmed guest attribution, database CHECK, reports, HR and rollback. |
| N-L2 | Limits: polling-aware minimums and bounded start settings. |
| N-L3 | One visit: separate pre-submit and staff-approval deadlines. |
| N-L4 | Review findings and test plan format corrected. |
