// Gateway attempts that hold a bill (#391). Writers that change what a bill
// charges (item and header edits, cancel, merge, ticket rejection) already
// refuse once a POS payment is taken; a gateway QR fixes the amount the same
// way, and a captured but unsettled attempt is money that still has to land
// on this bill. Call under the shared order lock so no attempt can start or
// settle between this check and the write.
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { unsettledGatewayReservation } from '../../integration-hub/payments/payment-gateway';

/** True while any of the orders has an open or unresolved gateway attempt. */
export async function hasGatewayHold(
  db: Prisma.TransactionClient,
  orderIds: readonly string[],
): Promise<boolean> {
  if (!orderIds.length) return false;
  const held = await db.gatewayPayment.findFirst({
    where: { orderId: { in: [...orderIds] }, ...unsettledGatewayReservation() },
    select: { id: true },
  });
  return held !== null;
}

/** Throws 409 while any of the orders has an open or unresolved gateway attempt. */
export async function assertNoGatewayHold(
  db: Prisma.TransactionClient,
  orderIds: readonly string[],
): Promise<void> {
  if (await hasGatewayHold(db, orderIds)) {
    throw new ConflictException(
      'An online payment is open or settling on this bill - wait for it to be paid, expire or be reconciled before changing the bill',
    );
  }
}

/**
 * Throws 400 when any of the orders carries gateway attempts. Deleting the
 * order would cascade them away, and they are the only local record of what
 * the provider was asked to collect.
 */
export async function assertNoGatewayRecords(
  db: Prisma.TransactionClient,
  orderIds: readonly string[],
): Promise<void> {
  if (!orderIds.length) return;
  const count = await db.gatewayPayment.count({
    where: { orderId: { in: [...orderIds] } },
  });
  if (count > 0) {
    throw new BadRequestException(
      'Sales with an online payment record cannot be deleted - the provider record must be kept. Refund the sale instead.',
    );
  }
}
