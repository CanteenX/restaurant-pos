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
