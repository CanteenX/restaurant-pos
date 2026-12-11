# Checkout consistency implementation inventory

This is the initial #391 mapping. The race harness does not enable a partial lock protocol. The release requires a reviewed path and a shared fence for each row below.

| Writer | Existing boundary | Required test before enablement |
| --- | --- | --- |
| Staff checkout | Bill and payment snapshot precedes the interactive transaction. Final state guard only checks OPEN. | Distinct partial payments, partial vs full, replay after a subsequent payment, rollback of every side effect. |
| Staff item/header, accept, cancellation, deletion, merge | Item and order writes run through OrdersService. Multiple pre-transaction reads decide writes. Merge mutates both order rows and moves items. | Payment vs every bill edit, cancellation, opposite-direction merge, loser leaves payments and inventory untouched. |
| Order creation and table state | Staff, integration HTTP/GraphQL, MCP, kiosk and QR use OrdersService. Creation occupies the table. Checkout or cancellation releases it after considering sibling orders. | Concurrent creation and checkout on the same table, sibling recount, cross-branch rejection. |
| KOT and scheduled/cleanup writes | OrdersService writes ticket/item state and deletes invalid lines. Scheduled release and cleanup use separate entry points. | Concurrent KOT transition, scheduled or cleanup activity and checkout without inverse lock acquisition. |
| Standalone/offline | StandaloneService creates through OrdersService, then applies separate price writes. Recovery can update order headers outside checkout. | Repricing cannot change a paid order, sync rejects stale writer version. |
| Integration reward and delivery | IntegrationsService and DeliveryService update order data through separate transactions. | Reward writes remain atomic with the intended order state, delivery does not overwrite checkout state. |
| QR and gateway | Public QR selects an open table order before add/create. Gateway initiation, callbacks and reconciliation maintain separate provider state. Gateway settlement calls checkout after external capture. | Live intent vs staff checkout, accepted capture replay, permission-checked override, late/duplicate callback, ambiguous provider response. |
| Sync and stock | SQL sync applies order rows and adjacent entities outside normal service entry points. Stock deduction, returns and fiscal effects share order and stock state. | Stale sync version/refunded bill, ordered locks across stock and order writers, retries with exactly one set of effects. |

The first test uses an independent PostgreSQL transaction to hold an order lock. It observes both checkouts waiting through PostgreSQL's blocking graph before releasing the lock. Success means one 120-unit card payment is recorded against a 200-unit order and the other checkout is rejected. Use a disposable seeded PostgreSQL database and set both ORDER_FLOW_E2E=1 and CHECKOUT_RACE_E2E=1.

The local follow-up locks the order before checkout calculates the bill and before core staff, KOT and offline repricing writers recalculate or change it. This does not enable the rollout. Checkout stores actor- and origin-bound request fingerprints and exact JSON replay results in the payment transaction. Gateway initiation holds the shared order lock when reserving a QR; provider calls stay outside the transaction. Staff cannot bypass an unknown in-flight or confirmed unsettled gateway reservation. Raw sync writes, verified callback reconciliation after an ambiguous gateway result, global table/stock lock ordering and the mixed-version fence remain open. Keep the branch out of staging until the full fence has been reviewed and tested.

## Global lock rank (implemented)

Every transaction that holds an order lock takes the rows below in this order, each group in ascending id, and never takes a lower-ranked lock after a higher-ranked one. Helpers live in `apps/backend/src/modules/orders/order-lock.ts`.

| Rank | Rows | Helper / where taken |
| --- | --- | --- |
| 1 | tables (`FOR NO KEY UPDATE`) | `lockTables`, also first step of `lockOrdersWithTables`; waitlist seat, table status, reservations, order creation |
| 2 | orders (`FOR UPDATE`) | `lockOrders` / `lockOrdersWithTables`; checkout, refund, item/header edits, cancel, merge, KOT, scheduled release, delivery, integration redeem request, standalone repricing, gateway initiation/report/link/flag |
| 3 | gateway attempts | written only while the order lock is held (`payment-gateway.service.ts`); item/header edits, cancel, merge and KOT rejection read them under the order lock and refuse (409) while `unsettledGatewayReservation` matches (`orders/gateway-hold.ts`), and bulk delete refuses any order that has attempts so the cascade never removes provider records |
| 4 | customers (`FOR UPDATE`) | `lockCustomers`: checkout (`lockCheckoutCustomers`) locks buyer and pending referrer right after the order, re-reads the referral under the lock and refuses (409, retry) if a referrer it did not lock appeared, and re-reads loyalty under the lock; referral attach locks the referred customer before its new-customer checks, so it serialises with that customer's checkout; store-credit refund locks its customer before stock; `addWalletEntry` re-locks the same row (no upgrade) |
| 5 | coupons | `MarketingService.redeemCoupon` guarded update |
| 6 | gift cards | `GiftCardsService.debit` guarded update |
| 7 | ingredients / stock batches (`FOR UPDATE`, sorted, `lockIngredients`) taken BEFORE any balance, batch or cost read | `deductForOrder`, `restoreForReturn`, waste logs, stock adjustments, goods receipts (PO row first, then ingredients, then a re-read), purchase returns, transfers (source and destination sorted up front) |
| 8 | fiscal ledger | VERI*FACTU advisory lock, always last |

Fence tests: `apps/backend/test/order-lock-race.e2e-spec.ts` (refund vs checkout deadlock, scheduled release vs cancel and double tick, integration redeem vs first payment, waitlist double seat, delivery transitions, gateway link/flag vs staff checkout, bill edits vs partial payment, opposite merges, opposite stock transfers).

Known exceptions, outside this rank: SQL sync apply locks rows in slice order under a short `lock_timeout` and yields (retries) on contention rather than following the rank; integration API key rotation rewrites `orders.integrationKeyId` for many orders without the order lock (no money fields).

## Releasing a stuck gateway reservation (owner decision, 11 Dec)

`POST /api/v1/payment-gateway/attempts/:id/release?branchId=` with `{ reason, providerChecked: true }`, gated by `payments.gateway.release`. That key is in `EXPLICIT_GRANT_PERMISSIONS`: no role holds it by default (OWNER and ADMINISTRATOR included) and startup permission sync never backfills it. Grant it per user or role.

Release also requires the user's assignment to the attempt's branch.

Only an unsettled, unreleased attempt that never got a provider reference (`CREATED`, no `externalId`, older than two minutes so its create call cannot still be in flight) or one flagged with `settlementError` can be released. A locally `SUCCEEDED` attempt, a settled one, or one the provider reports as `SUCCEEDED` is refused; if the provider cannot be asked (disconnected, error), the release is refused. An attempt with a provider reference is released only when the provider verifies it `FAILED` or `EXPIRED`; `PENDING`, `CREATED` or an unverifiable status is refused whatever the QR's age (fail closed), so a QR that could still collect is never released. The provider check runs before the transaction; the attempt is re-checked unchanged under the order lock, stamped `releasedAt`/`releasedById`/`releaseReason`, and audited as `payment.gateway_released`. No payment row is written. `unsettledGatewayReservation` ignores released attempts, so checkout and new QR attempts proceed, except a released attempt the provider later confirms captured: a `SUCCEEDED` attempt always holds the bill, so a late capture blocks further tender again until a manager records it on the bill or marks it refunded (see "Resolving a captured payment" below). A capture for a different amount is recorded as `SUCCEEDED` and flagged (never settled), so it too holds the bill and can never be released. Any provider success reported on a flagged or released attempt writes one `payment.gateway_late_capture` audit row per attempt (provider reference, expected and reported amount, release time, flag) and a warn log after commit, so the money is never silent. A flagged attempt is still not settled automatically. A released attempt with no flag goes through the normal settle path: it becomes a payment if the bill is open, otherwise it is flagged and audited for refund. The settled, unsettled and create-reconciled audit rows record `releasedAt`.

## Resolving a captured payment (owner decision "record or refund", 11 Dec)

A `SUCCEEDED` attempt with a `settlementError` holds the bill until a manager resolves it. `POST /api/v1/payment-gateway/attempts/:id/record?branchId=` (`{ reason }`) and `POST .../attempts/:id/refunded?branchId=` (`{ reason, providerRefundChecked: true, refundReference? }`) both need `payments.gateway.release` plus the user's branch assignment, take the order lock, and audit (`payment.gateway_recorded` / `payment.gateway_refunded`) in the same transaction as the attempt update; a repeat is a no-op.

- Record asks the provider for the captured amount (fails closed), then puts `min(captured, balance)` on the bill through checkout with the idempotent request `gw_<attemptId>`, the same request a late automatic settlement uses, so the bill gets the money once. Under the order lock it links that payment and stores `resolution = RECORDED`, `capturedAmount` and any excess as `overpaidAmount` (owed back to the guest; refund it at the provider). If a concurrent settlement already linked the payment, record returns without changing anything.
- Refunded stores `resolution = REFUNDED` and records nothing. It refuses if a `gw_<attemptId>` payment is already on the bill, and checkout refuses a `gw_` settlement for an attempt marked refunded, both under the order lock, so record and refunded racing end in exactly one outcome. Provider adapters cannot report refunds, so this relies on the confirmation and the audit row.
- `unsettledGatewayReservation` ignores resolved attempts (`resolvedAt` set), so the bill is free afterwards. Additive migration `20261211180000_gateway_payment_resolution` (enum `GatewayResolution`, nullable columns).
