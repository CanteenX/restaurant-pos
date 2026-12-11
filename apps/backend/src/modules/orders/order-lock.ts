import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export async function lockTables(
  tx: Prisma.TransactionClient,
  tableIds: readonly string[],
  branchIds?: readonly string[],
) {
  if (!tableIds.length || branchIds?.length === 0) return;
  const scope = branchIds
    ? Prisma.sql`AND f."branchId" IN (${Prisma.join(branchIds)})`
    : Prisma.empty;
  await tx.$queryRaw`
    SELECT t.id FROM tables t JOIN floors f ON f.id = t."floorId"
    WHERE t.id IN (${Prisma.join(tableIds)}) ${scope}
    ORDER BY t.id
    FOR NO KEY UPDATE OF t
  `;
}

export async function lockOrdersWithTables(
  tx: Prisma.TransactionClient,
  orderIds: readonly string[],
  branchIds?: readonly string[],
  extraTableIds: readonly string[] = [],
) {
  if (branchIds?.length === 0) return [];
  const scope = branchIds
    ? Prisma.sql`AND "branchId" IN (${Prisma.join(branchIds)})`
    : Prisma.empty;
  const tableRefs =
    orderIds.length > 0
      ? await tx.$queryRaw<{ tableId: string | null }[]>`
      SELECT "tableId" FROM orders
      WHERE id IN (${Prisma.join(orderIds)}) ${scope}
    `
      : [];
  const tableIds = new Set(extraTableIds);
  for (const row of tableRefs) if (row.tableId) tableIds.add(row.tableId);
  await lockTables(tx, [...tableIds], branchIds);
  if (orderIds.length === 0) return [];

  const orders = await tx.$queryRaw<{ id: string; tableId: string | null }[]>`
    SELECT id, "tableId" FROM orders
    WHERE id IN (${Prisma.join(orderIds)}) ${scope}
    ORDER BY id
    FOR UPDATE
  `;
  if (orders.some((o) => o.tableId && !tableIds.has(o.tableId))) {
    throw new ConflictException(
      'An order moved to another table. Refresh before retrying.',
    );
  }
  return orders;
}

export async function lockOrders(
  tx: Prisma.TransactionClient,
  branchId: string,
  ...orderIds: string[]
) {
  const rows = await lockOrdersWithTables(tx, orderIds, [branchId]);
  if (rows.length !== orderIds.length)
    throw new NotFoundException('Order not found');
}

/**
 * Global lock rank (#391, docs/design/checkout-writer-inventory.md):
 * tables -> orders -> gateway attempts -> customers -> coupons -> gift cards
 * -> ingredients -> fiscal advisory lock. Every customer a transaction may
 * write (buyer, referrer, store-credit holder) is locked here, in ascending
 * id, straight after the order lock and before any coupon, gift-card or
 * stock row. FOR UPDATE matches addWalletEntry, so no later lock upgrade.
 */
export async function lockCustomers(
  tx: Prisma.TransactionClient,
  customerIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(customerIds.filter((id): id is string => !!id))];
  if (!ids.length) return;
  await tx.$queryRaw`
    SELECT id FROM customers
    WHERE id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR UPDATE
  `;
}

/** The referrer a first paid order by `buyerId` would reward, if any. */
async function pendingReferrer(
  tx: Prisma.TransactionClient,
  buyerId: string,
): Promise<string | null> {
  const referral = await tx.referral.findUnique({
    where: { referredId: buyerId },
    select: { referrerId: true, status: true },
  });
  return referral?.status === 'PENDING' ? referral.referrerId : null;
}

/**
 * Checkout's customer locks: the buyer and the pending referrer a first paid
 * order rewards, together in ascending id. The referral is read again once
 * the buyer is locked (referral attach takes the same lock, so it cannot
 * change after this). If a referrer appeared that was not locked, taking it
 * now could break the ascending order, so the checkout is refused for a
 * retry instead (#391).
 */
export async function lockCheckoutCustomers(
  tx: Prisma.TransactionClient,
  buyerId: string | null,
): Promise<void> {
  if (!buyerId) return;
  const expected = await pendingReferrer(tx, buyerId);
  await lockCustomers(tx, [buyerId, expected]);
  const current = await pendingReferrer(tx, buyerId);
  if (current && current !== expected) {
    throw new ConflictException(
      "The customer's referral changed while this payment was starting. Try again.",
    );
  }
}
