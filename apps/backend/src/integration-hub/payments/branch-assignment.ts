import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Money actions on a gateway attempt (reconcile, release, record, refunded)
 * need the user to be assigned to the attempt's branch, not only to work for
 * the restaurant. Answers like a missing attempt, so nothing leaks.
 */
export async function assertAssignedToBranch(
  db: Prisma.TransactionClient,
  userId: string,
  branchId: string,
): Promise<void> {
  const allowed = await db.userBranch.findUnique({
    where: { userId_branchId: { userId, branchId } },
    select: { userId: true },
  });
  if (!allowed) throw new NotFoundException('Payment attempt not found');
}
