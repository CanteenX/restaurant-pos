import { ConflictException } from '@nestjs/common';
import {
  assertReleasable,
  RELEASE_MIN_CREATE_AGE_MS,
  sameReleaseState,
} from './gateway-release';

const NOW = Date.parse('2026-12-11T10:00:00Z');
const old = new Date(NOW - RELEASE_MIN_CREATE_AGE_MS - 1);
const base = {
  status: 'CREATED' as const,
  externalId: null,
  paymentId: null,
  settlementError: null,
  releasedAt: null,
  createdAt: old,
};

describe('gateway release rules', () => {
  it('allows a create that never got a provider reference, once it is old enough', () => {
    expect(() => assertReleasable(base, NOW)).not.toThrow();
  });

  it('refuses a create that may still be in flight', () => {
    expect(() =>
      assertReleasable({ ...base, createdAt: new Date(NOW - 1_000) }, NOW),
    ).toThrow(ConflictException);
  });

  it('allows an attempt flagged for reconciliation that is not captured', () => {
    expect(() =>
      assertReleasable(
        {
          ...base,
          status: 'PENDING',
          externalId: 'pay_1',
          settlementError: 'amount mismatch',
          createdAt: new Date(NOW),
        },
        NOW,
      ),
    ).not.toThrow();
  });

  it.each([
    ['captured', { status: 'SUCCEEDED' as const, settlementError: 'closed' }],
    ['settled', { paymentId: 'p1' }],
    ['already released', { releasedAt: new Date(NOW) }],
    ['a live QR', { status: 'PENDING' as const, externalId: 'pay_2' }],
    [
      'failed without a flag',
      { status: 'FAILED' as const, externalId: 'pay_3' },
    ],
  ])('refuses %s', (_label, change) => {
    expect(() => assertReleasable({ ...base, ...change }, NOW)).toThrow(
      ConflictException,
    );
  });

  it('notices any change between the provider check and the write', () => {
    expect(sameReleaseState(base, { ...base })).toBe(true);
    expect(sameReleaseState(base, { ...base, externalId: 'pay_9' })).toBe(
      false,
    );
    expect(sameReleaseState(base, { ...base, releasedAt: new Date(NOW) })).toBe(
      false,
    );
  });
});
