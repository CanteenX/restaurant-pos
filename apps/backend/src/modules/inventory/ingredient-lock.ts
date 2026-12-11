import { Prisma } from '@prisma/client';

/**
 * Locks ingredient rows in ascending id (#391 lock rank: ingredients come
 * after orders, customers, coupons and gift cards). Callers lock BEFORE they
 * read currentStock, batch quantities or costPerUnit, so every balance they
 * write back was read under the lock and no concurrent writer's change is
 * overwritten.
 */
export async function lockIngredients(
  tx: Prisma.TransactionClient,
  ingredientIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(ingredientIds)].sort();
  if (!ids.length) return;
  await tx.$queryRaw`
    SELECT id FROM ingredients WHERE id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR UPDATE
  `;
}
