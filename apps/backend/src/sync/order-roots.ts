import { Prisma } from '@prisma/client';
import type { SyncChange } from './outbox';

// Only static table/column names are interpolated. Wire IDs are bound values.
const direct = [
  'order_items',
  'kots',
  'payments',
  'refunds',
  'gateway_payments',
  'gift_card_redemptions',
] as const;
const throughItem = [
  'order_item_modifiers',
  'kot_items',
  'order_item_stock_returns',
] as const;

export async function syncOrderRoots(
  tx: Prisma.TransactionClient,
  slice: readonly SyncChange[],
) {
  const ids = new Map<string, Set<string>>();
  const roots = new Set<string>();
  const lineParents = new Set<string>();
  const kotParents = new Set<string>();
  for (const change of slice) {
    const id = change.pk.id;
    if (typeof id !== 'string') continue;
    if (change.tbl === 'orders') {
      roots.add(id);
      continue;
    }
    if (direct.some((table) => table === change.tbl)) {
      if (typeof change.row?.orderId === 'string')
        roots.add(change.row.orderId);
    } else if (throughItem.some((table) => table === change.tbl)) {
      if (typeof change.row?.orderItemId === 'string')
        lineParents.add(change.row.orderItemId);
      if (change.tbl === 'kot_items' && typeof change.row?.kotId === 'string')
        kotParents.add(change.row.kotId);
    } else {
      continue;
    }
    const set = ids.get(change.tbl) ?? new Set();
    set.add(id);
    ids.set(change.tbl, set);
  }

  const selectors: Prisma.Sql[] = [];
  for (const table of direct) {
    const set = ids.get(table);
    if (set?.size)
      selectors.push(Prisma.sql`
      SELECT "orderId" FROM ${Prisma.raw(table)}
      WHERE id IN (${Prisma.join([...set])})
    `);
  }
  for (const table of throughItem) {
    const set = ids.get(table);
    if (set?.size)
      selectors.push(Prisma.sql`
      SELECT item."orderId" FROM ${Prisma.raw(table)} child
      JOIN order_items item ON item.id = child."orderItemId"
      WHERE child.id IN (${Prisma.join([...set])})
    `);
  }
  const kotItems = ids.get('kot_items');
  if (kotItems?.size)
    selectors.push(Prisma.sql`
    SELECT k."orderId" FROM kot_items child JOIN kots k ON k.id = child."kotId"
    WHERE child.id IN (${Prisma.join([...kotItems])})
  `);
  if (lineParents.size)
    selectors.push(Prisma.sql`
    SELECT "orderId" FROM order_items WHERE id IN (${Prisma.join([...lineParents])})
  `);
  if (kotParents.size)
    selectors.push(Prisma.sql`
    SELECT "orderId" FROM kots WHERE id IN (${Prisma.join([...kotParents])})
  `);
  if (selectors.length > 0) {
    const existing = await tx.$queryRaw<{ orderId: string | null }[]>(
      Prisma.join(selectors, ' UNION '),
    );
    for (const { orderId } of existing) if (orderId) roots.add(orderId);
  }
  return roots;
}
