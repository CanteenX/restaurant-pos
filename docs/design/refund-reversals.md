# Refund tender and rewards reversals

Status: proposal for #425. Implementation starts only after #391 is merged and this design is approved. Upstream f907485, 25f39fb and 2c7c940 identify missing gift-card and rewards reversals. Reuse Nventra's existing payment, refund, rewards and fiscal records. Do not port upstream schema or adjust historical records. #394 remains a separate issue.

## Amounts and tender allocation

Represent money in integer minor units. Use the original successful settlement, never today's points rate, gift-card balance, menu prices or tender settings. Under the order lock, cap each allocation at its original payment less all prior committed and externally pending allocations. Cap the aggregate against the existing refundable paid total, already net of loyalty discounts. Cash tendered in excess of the applied payment is change and is excluded. Reject missing, inconsistent, cross-branch or otherwise unprovable payment linkage before recording a refund.

Require an explicit per-payment allocation for mixed tender. For single tender, select its original payment allocation when unambiguous. Never silently convert one tender to another. Allocate by original payment IDs so repeated partial refunds cannot exceed that payment and split charges remain distinguishable. For existing partially refunded orders without reliable attribution, block automatic reversals pending an authorized, audited reconciliation using original payment evidence. Do not assume a refund method establishes its original payment ID.

| Original tender | Proposed reversal |
| --- | --- |
| Cash | Record the actual staff-confirmed cash return up to the applied cash amount. No remote operation. |
| Card or UPI | Use the original processor transaction for a verified provider refund where supported. For manual terminals, record independently confirmed external refund evidence. An ambiguous provider result stays pending and counts against the allocation cap. |
| Gift card | Credit the exact original card from the checkout redemption and add an immutable credit linked to the refund and redemption. Preserve card ownership and status. Expired, invalid or missing cards require an audited resolution before committing; never issue cash in their place. |
| Store credit | Credit the original customer's wallet ledger with an idempotent compensation. Never credit the customer currently assigned to an edited bill. |
| Wallet, bank transfer or other | Require an explicitly supported adapter or independently confirmed reference to the original tender. Fail closed until supported. |
| Loyalty | Reverse redeemed and earned points in their own ledgers. Points are neither a cash payout nor an additional reduction of the recorded refundable total. |

## Partial refunds and rewards

Use original immutable line allocations when available. For a money-only partial refund, calculate the target cumulative rewards reversal from the original qualifying net spend and the cumulative refunded share of that basis. Persist the original basis and discount allocations and reject a legacy case if its basis cannot be established. Apply only the difference from prior compensations. Use integer flooring for partial reversals and clear the exact residual on the final eligible refund, so splitting or retrying produces the same totals. Restore original points redeemed within the refunded eligible share and claw back earned points from the original buyer. Existing points or card entries remain immutable.

For a referral, find the original order-linked reward and its original beneficiary, whether buyer or referrer. If a partial refund leaves the original qualification intact, preserve the reward. When net qualifying spend falls below the captured threshold or the qualifying order is fully refunded, reverse each original reward once. Never change attribution, pick a replacement qualifying order, or credit a new referrer automatically. If earned or referral points have already been spent, record a non-spendable recovery balance for future earnings to offset. Do not reject a legitimate monetary refund solely because rewards were spent. Missing legacy eligibility evidence requires review before any rewards adjustment.

## Atomicity, fiscal records and rollout

Authorize the operator for the branch, order and action before reading or revealing any payment evidence. Use the #391 global rank in every participating path: **table → order → gateway attempt → customers sorted (buyer + referrer) → coupon → gift card → ingredients sorted → Verifactu advisory lock**. Acquire only required resources. Resolve original references, lock them in rank order (stable ID order within a rank), then re-read and validate; if the candidate set changed, retry the whole database transaction within the existing bound. Include implicit foreign-key, unique and trigger locks in the review. Never take a lower-ranked lock after the fiscal lock.

Persist an origin-scoped request key, canonical allocation and outcome. Same key and payload replays that outcome; changed payload conflicts. Record the purchase linkage for every compensation and enforce uniqueness at the database boundary. Complete local allocations, wallet/gift/rewards ledger entries, optional explicitly returned stock, audit and fiscal correction atomically. Preserve original invoice, payment and refund rows. Continue through the existing Verifactu correction flow for the actual reversal, using the original tax and fiscal references and the final-rank advisory lock. Never infer an external refund from local ledger state.

Keep provider calls outside transactions. Reserve allocations before the call. Use a stable provider request reference, accept only verified provider results matching the reservation, and finalize once under the same lock order. A timeout is a pending reconciliation, not a failed or successful refund. Never blindly resubmit, release available balance, or emit a completed fiscal adjustment from an ambiguous result. Document manual reconciliation and handle partial external success without silently refunding the other tenders.

Re-read the merged #391 design and implementation before coding. Use additive storage, no guessed backfill and no mixed-writer rollout. Treat money movement, rewards debt, legacy fallback and fiscal behavior as owner review decisions before implementation. No deployment or migration is part of this design PR.

## Acceptance checks for implementation

- Original tender caps, mixed tender exact allocation, rounded partials summing to full reversal, change excluded, and repeat requests with same or different payload.
- Provider timeout, duplicate callback, partial provider success, verified external refund and wrong provider or order reference. Assert no double payout, false settlement, or fiscal correction.
- Gift-card recredit and store-credit ledger, spent buyer/referrer points, changed rates, partial eligibility and full cancellation. Assert no cross-branch writes and no legacy inference.
- PostgreSQL contention with a second connection for same-order refunds and buyer/referrer role inversion, concurrent redemption/returns and fiscal ordering. Rollback every local side effect on failure and hold ambiguous external allocations.
