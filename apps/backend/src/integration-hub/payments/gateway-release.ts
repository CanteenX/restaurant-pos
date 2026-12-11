// Rules for a staff release of a stuck gateway reservation (#391). A release
// only stops the attempt from blocking the bill; it never records money. Any
// attempt the provider has confirmed captured stays blocked: that money has
// to be settled or refunded, not waved through.
import { ConflictException } from '@nestjs/common';
import type { GatewayPayment } from '@prisma/client';
import {
  GATEWAY_QR_CLOSE_GRACE_MS,
  type GatewayStatus,
} from './payment-gateway';

/** Provider statuses after which the QR can no longer collect money. */
export const RELEASE_TERMINAL_STATUSES: ReadonlySet<GatewayStatus> = new Set([
  'FAILED',
  'EXPIRED',
]);

/**
 * A create with no provider reference this young may still be in flight
 * (the provider call runs after the attempt row is written).
 */
export const RELEASE_MIN_CREATE_AGE_MS = GATEWAY_QR_CLOSE_GRACE_MS;

type ReleaseFields = Pick<
  GatewayPayment,
  | 'status'
  | 'externalId'
  | 'paymentId'
  | 'settlementError'
  | 'releasedAt'
  | 'createdAt'
>;

/** Throws a 409 unless the attempt is a stuck reservation staff may release. */
export function assertReleasable(attempt: ReleaseFields, now = Date.now()) {
  if (attempt.paymentId) {
    throw new ConflictException(
      'This online payment is already on the bill and cannot be released',
    );
  }
  if (attempt.releasedAt) {
    throw new ConflictException('This online payment was already released');
  }
  if (attempt.status === 'SUCCEEDED') {
    throw new ConflictException(
      'The provider confirmed this payment was captured. It cannot be released: settle or refund it at the provider.',
    );
  }
  const unstarted = attempt.status === 'CREATED' && !attempt.externalId;
  if (!unstarted && !attempt.settlementError) {
    throw new ConflictException(
      'Only an online payment that failed to start or is flagged for reconciliation can be released',
    );
  }
  if (
    unstarted &&
    now - attempt.createdAt.getTime() < RELEASE_MIN_CREATE_AGE_MS
  ) {
    throw new ConflictException(
      'This online payment may still be starting. Wait two minutes, check the provider dashboard, then try again.',
    );
  }
}

/** True when the attempt is unchanged between the provider check and the locked write. */
export function sameReleaseState(a: ReleaseFields, b: ReleaseFields): boolean {
  return (
    a.status === b.status &&
    a.externalId === b.externalId &&
    a.settlementError === b.settlementError &&
    a.paymentId === b.paymentId &&
    a.releasedAt?.getTime() === b.releasedAt?.getTime()
  );
}
