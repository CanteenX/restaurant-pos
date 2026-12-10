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

The local follow-up locks the order before checkout calculates the bill and before core staff, KOT and offline repricing writers recalculate or change it. This does not enable the rollout. Raw sync writes, the gateway reservation/callback protocol, global table/stock lock ordering, the mixed-version fence, and persisted request fingerprints/outcomes remain open. Keep the branch out of staging until the full fence has been reviewed and tested.
