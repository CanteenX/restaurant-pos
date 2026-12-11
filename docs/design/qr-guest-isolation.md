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

Use AcceptanceStatus PENDING for a gated first order so it appears in the
existing staff queue. Store repeat rounds requiring approval as pending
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

The server prices menu items and modifiers and ignores all client-supplied
prices/totals. Record guest origin without a staff creator; replace the current
assigned-waiter/first-user attribution in public-menu.service.ts:109–116 with
an explicit guest-origin model and a separate staff approver audit actor.
Reporting must not count these as staff-created.

Restaurant-adjustable defaults are 30 requests/min per visit, 60 per IP and
120 per table. Apply each applicable budget using trusted IP resolution and
shared counters, including failed joins (IP/table). Bound payload size; allow
25 lines per round and at most 20 of one item in aggregate across modifiers.
The default unpaid threshold is Rs 10,000 per visit. Compute projected unpaid
value from server-priced amounts and committed payments, serializing checks
against concurrent rounds and including unaccepted rounds in the approval
decision. A round that takes the total above the threshold requires explicit
staff approval rather than automatic acceptance. The visit idle and absolute
defaults are as above; the display and join lifetimes are two and ten minutes.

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

For the restaurant-wide write, require the explicit restaurant-scoped grant
and a verified assignment to the selected management branch in that restaurant;
the branch assignment alone does not authorize changing the setting.
Send pending and decision notifications via emitToUsers to staff with current
approval permission and matching branch, with IDs only. Accepted rounds use
the normal authorized staff order/KOT events; waiter/bill notifications go
only to assigned table-service staff. Guest clients poll the scoped endpoint.
Guest cookies never authenticate Socket.IO, staff APIs or staff room joins.

## Display signing and rollout

Server-mint displayed codes using HMAC-SHA256 with the full 256-bit tag, strict
canonical encoding, constant-time comparison and purpose, key ID, restaurant,
branch, table, display generation, issued-at and expiry bound into the signed
payload. The server clock sets and validates expiry; tolerate up to five
seconds of future issued-at skew without extending the two-minute expiry.
Displays render server-minted codes and have no signing key.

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

Phase 0 ships independently now, subject to the #430 merge before
implementation. The legacy status/append lookup may only target QR_ORDER;
disable legacy status and ordering handlers in that same rollout because
identifying QR_ORDER alone cannot prove visit ownership. Remove openRequests
and block legacy BILL. An old qrToken is never a visit redemption credential.
Old printed links show the public menu and “Please ask staff to order” after
upgrade, with no grace period. The same print can be scanned using the new
table-identity entry flow, which resolves the print to a table but creates a
fresh visit through the separate printed-mode exchange with a mandatory first
tap. The old link itself stays read-only. The new client needs a distinct
scanner/entry context because an ordinary camera opening an unchanged legacy
URL cannot tell these modes apart.

Gate the new visit routes with `QR_GUEST_VISITS_ENABLED` (deployment switch).
Roll back to menu-only by turning it off; it never restores legacy order or
status authority. Self-host receives the legacy cutover with the update.
Release note: “Older printed QR links are menu-only after upgrade; the same
prints work in the new ordering flow.” QR ordering fails closed if the backend
is offline; standalone POS and offline sync never create or link QR visits.

## Test plan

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
