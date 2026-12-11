// A provider capture reported on an attempt that is flagged for
// reconciliation or was released by staff (#391). Such money is not settled
// onto the bill automatically when the attempt is flagged, and a released
// attempt no longer blocks the bill, so the capture must never pass
// silently: it is written to the audit log once per attempt.
import type { GatewayPayment, Prisma } from '@prisma/client';
import { fromMinorUnits, type PaymentStatusResult } from './payment-gateway';

export const LATE_CAPTURE_ACTION = 'payment.gateway_late_capture';

/** The release time as audit metadata, so money after a release is visible. */
export function releaseNote(attempt: Pick<GatewayPayment, 'releasedAt'>): {
  releasedAt: string | null;
} {
  return { releasedAt: attempt.releasedAt?.toISOString() ?? null };
}

/**
 * Audits a success report on a flagged or released attempt. Returns true
 * when a row was written (the first such report for the attempt); repeats
 * of the same report do not add rows.
 */
export async function recordLateCapture(
  tx: Prisma.TransactionClient,
  attempt: GatewayPayment,
  report: PaymentStatusResult,
): Promise<boolean> {
  if (report.status !== 'SUCCEEDED') return false;
  if (!attempt.settlementError && !attempt.releasedAt) return false;
  const seen = await tx.auditLog.findFirst({
    where: {
      action: LATE_CAPTURE_ACTION,
      entity: 'Order',
      entityId: attempt.orderId,
      metadata: { path: ['attemptId'], equals: attempt.id },
    },
    select: { id: true },
  });
  if (seen) return false;
  await tx.auditLog.create({
    data: {
      userId: attempt.releasedById ?? attempt.createdById,
      action: LATE_CAPTURE_ACTION,
      entity: 'Order',
      entityId: attempt.orderId,
      metadata: {
        attemptId: attempt.id,
        provider: attempt.provider,
        externalId: attempt.externalId,
        expectedAmount: attempt.amount.toFixed(2),
        reportedAmount: Number.isSafeInteger(report.amountMinor)
          ? fromMinorUnits(report.amountMinor).toFixed(2)
          : null,
        released: attempt.releasedAt !== null,
        ...releaseNote(attempt),
        flagged: attempt.settlementError !== null,
        settlementError: attempt.settlementError,
      },
    },
  });
  return true;
}
