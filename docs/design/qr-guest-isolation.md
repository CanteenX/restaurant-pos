# QR guest isolation (#395)

## Scope and trust boundary

Today a long-lived table token authorizes both status and ordering, which couples
physical table discovery to access to the current tab. Replace it with two separate
credentials. A table QR can start a visit. Only the visit credential can read or
append to that visit’s QR order. A table QR never authorizes staff-created orders,
another guest’s visit, or access to payments. Existing staff permissions remain
unchanged.

## Table QR and visit lifecycle

- Sign only the restaurant, branch, table, purpose, expiry and table QR generation.
  Use a purpose-bound signing key and a key ID for controlled rotation. Bind all
  identifiers to the current table record server-side and reject disabled tables,
  wrong purpose, expired signatures and old generations. An authorized staff
  rotation invalidates previous QR codes and their active guest visits. Deploy
  short-lived rotating QR display or issue replacement prints before cutting over.
- Redeeming a valid code creates a separate visit and an opaque random guest
  credential. Store its hash and scope server-side. Deliver it in a Secure,
  HttpOnly, SameSite cookie. Strip bootstrap tokens from the URL after exchange,
  use no-referrer and no-store, and redact credentials from logs. Require an
  allowed Origin and CSRF protection on browser mutations.
- Different guests scanning one table start independent visits. Repeat rounds
  require the same valid visit credential. They append only to its explicitly
  linked QR-origin order. Expiry, checkout, staff termination and table reset
  revoke ordering. Expired sessions fail closed. A lost credential requires a
  fresh visit or staff help and cannot recover an existing tab using the QR alone.
- Status returns only the visit’s own order summary and batch state. Scope lookup
  by visit, restaurant, branch and table. Use a uniform denial for unknown or
  out-of-scope IDs. Never fall back to the current table tab, expose staff items
  or return another visit’s existence.

## Ordering and optional staff approval

Store approval as per-restaurant data, default OFF. With approval off, accept a
valid bounded submission directly. With approval on, store each round as a
pending batch with no kitchen dispatch or order mutation until an authorized
staff member assigned to that branch approves it. Record actor, branch, batch,
decision and timestamp; reject or expire without dispatch. Recheck current visit
eligibility, menu state and prices on approval. If policy changes, pending batches
remain pending until explicitly decided. The staff workflow must preserve the
boundary between QR visits and existing staff tabs.

Serialize visit creation, append, decision and revocation against the table and
then the relevant order where one exists, using the checkout lock order. Re-read
scope, generation, state and eligibility after locking. Enforce a unique
visit-to-order link and a visit-scoped idempotency key for each batch, bound to a
normalized request fingerprint. A retry returns the first result; reuse with a
different payload fails. Approval is a single transaction with dispatch through
a deduplicated outbox. Decide once even when approval races expiry, checkout,
rotation or a duplicate decision. Avoid unrestricted public order mutations.

Rate limit separately by trusted client IP, table/generation and visit. Apply
bounded request bytes, item lines, per-line and aggregate quantities, active
visits, pending batches and outstanding unpaid value. Enforce mutable quotas
transactionally, use bounded expiry cleanup, and return a retryable limit error
without leaking unrelated activity. Numeric budgets and expiry windows require
review before implementation. Do not use IP addresses as guest identities.

## Rollout and acceptance

Roll out visit-aware endpoints and reissue QR codes before disabling legacy
ordering. Legacy table tokens must grant no order reads or writes after cutover.
A rollback may temporarily offer menu viewing, but must not restore legacy
table-wide order access. Use separate metrics for expired codes, rejected scope,
rate limits and pending decisions without logging tokens or guest order details.

Test guest A/B at one table, staff tabs, previous visits, revoked and expired
codes, cross-table/branch/restaurant isolation, status field minimization,
concurrent first and repeat rounds, duplicate submission and approval,
approve-versus-close races, and limits under concurrency. Test explicit staff
branch checks, approval OFF/ON and toggling while pending. Exercise all legacy
routes after cutover. Obtain independent security approval before implementation.
