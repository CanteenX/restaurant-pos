// Rules for resolving a captured gateway payment that could not be put on
// the bill automatically (#391, owner decision "record or refund"). A
// person either records the provider-confirmed amount on the bill, or marks
// it refunded after refunding it in the provider dashboard.
import { ConflictException } from '@nestjs/common';
import { Prisma, type GatewayPayment } from '@prisma/client';

type ResolutionFields = Pick<
  GatewayPayment,
  'status' | 'paymentId' | 'settlementError' | 'resolution'
>;

/** Throws a 409 unless the attempt is captured, unsettled and unresolved. */
export function assertResolvable(attempt: ResolutionFields): void {
  if (attempt.resolution === 'REFUNDED') {
    throw new ConflictException(
      'This online payment was already marked refunded',
    );
  }
  if (attempt.paymentId || attempt.resolution === 'RECORDED') {
    throw new ConflictException(
      'This online payment is already on the bill. Refund it from the order if the guest is owed money.',
    );
  }
  if (attempt.status !== 'SUCCEEDED' || !attempt.settlementError) {
    throw new ConflictException(
      'Only a captured online payment that could not be put on the bill can be recorded or marked refunded',
    );
  }
}

export interface RecordSplit {
  /** Applied to the bill: never more than the balance. */
  applied: Prisma.Decimal;
  /** Captured above the balance: owed back to the guest, never dropped. */
  overpaid: Prisma.Decimal | null;
}

/** How a captured amount lands on a bill with `balance` still owed. */
export function splitCapture(
  captured: Prisma.Decimal,
  balance: Prisma.Decimal,
): RecordSplit {
  const applied = Prisma.Decimal.min(captured, balance).toDecimalPlaces(2);
  const rest = captured.minus(applied).toDecimalPlaces(2);
  return { applied, overpaid: rest.gt(0) ? rest : null };
}
