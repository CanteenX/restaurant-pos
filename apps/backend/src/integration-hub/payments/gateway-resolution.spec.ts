import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertResolvable, splitCapture } from './gateway-resolution';

const d = (v: string) => new Prisma.Decimal(v);
const unsettled = {
  status: 'SUCCEEDED' as const,
  paymentId: null,
  settlementError: 'The gateway confirmed a different amount',
  resolution: null,
};

describe('assertResolvable', () => {
  it('accepts a captured, unsettled, unresolved attempt', () => {
    expect(() => assertResolvable(unsettled)).not.toThrow();
  });

  it.each([
    ['not captured', { ...unsettled, status: 'PENDING' as const }],
    ['captured and settling normally', { ...unsettled, settlementError: null }],
    ['already on the bill', { ...unsettled, paymentId: 'pay_1' }],
    ['already recorded', { ...unsettled, resolution: 'RECORDED' as const }],
    ['already refunded', { ...unsettled, resolution: 'REFUNDED' as const }],
  ])('refuses an attempt %s', (_label, attempt) => {
    expect(() => assertResolvable(attempt)).toThrow(ConflictException);
  });
});

describe('splitCapture', () => {
  it('applies an under-payment in full and owes nothing back', () => {
    const s = splitCapture(d('100.00'), d('300.00'));
    expect(s.applied.toFixed(2)).toBe('100.00');
    expect(s.overpaid).toBeNull();
  });

  it('applies an exact capture in full', () => {
    const s = splitCapture(d('301.00'), d('301.00'));
    expect(s.applied.toFixed(2)).toBe('301.00');
    expect(s.overpaid).toBeNull();
  });

  it('applies up to the balance and keeps the excess owed', () => {
    const s = splitCapture(d('350.00'), d('302.00'));
    expect(s.applied.toFixed(2)).toBe('302.00');
    expect(s.overpaid?.toFixed(2)).toBe('48.00');
  });

  it('keeps paise exact', () => {
    const s = splitCapture(d('100.10'), d('100.03'));
    expect(s.applied.toFixed(2)).toBe('100.03');
    expect(s.overpaid?.toFixed(2)).toBe('0.07');
  });
});
