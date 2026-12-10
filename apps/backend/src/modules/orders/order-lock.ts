import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export async function lockOrders(
  tx: Prisma.TransactionClient,
  branchId: string,
  ...orderIds: string[]
) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM orders
      WHERE "branchId" = ${branchId} AND id IN (${Prisma.join(orderIds)})
      ORDER BY id
      FOR UPDATE
    `;
  if (rows.length !== orderIds.length)
    throw new NotFoundException('Order not found');
}
