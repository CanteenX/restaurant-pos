import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { lockCheckoutCustomers } from './order-lock';

type Referral = { referrerId: string; status: string } | null;

function fakeTx(...referrals: Referral[]) {
  const findUnique = jest.fn();
  for (const r of referrals) findUnique.mockResolvedValueOnce(r);
  const queryRaw = jest.fn().mockResolvedValue([]);
  const tx = {
    referral: { findUnique },
    $queryRaw: queryRaw,
  } as unknown as Prisma.TransactionClient;
  const lockedIds = () =>
    queryRaw.mock.calls.map(
      (call: unknown[]) => (call[1] as { values: string[] }).values,
    );
  return { tx, findUnique, lockedIds };
}

describe('lockCheckoutCustomers', () => {
  it('locks nothing for a walk-in', async () => {
    const { tx, findUnique, lockedIds } = fakeTx();
    await lockCheckoutCustomers(tx, null);
    expect(findUnique).not.toHaveBeenCalled();
    expect(lockedIds()).toEqual([]);
  });

  it('locks the buyer and the pending referrer together', async () => {
    const pending = { referrerId: 'ref', status: 'PENDING' };
    const { tx, lockedIds } = fakeTx(pending, pending);
    await lockCheckoutCustomers(tx, 'buyer');
    expect(lockedIds()).toEqual([['buyer', 'ref']]);
  });

  it('does not lock a referrer whose reward was already paid', async () => {
    const rewarded = { referrerId: 'ref', status: 'REWARDED' };
    const { tx, lockedIds } = fakeTx(rewarded, rewarded);
    await lockCheckoutCustomers(tx, 'buyer');
    expect(lockedIds()).toEqual([['buyer']]);
  });

  it('refuses for a retry when a referrer appears that it did not lock', async () => {
    const { tx, lockedIds } = fakeTx(null, {
      referrerId: 'late',
      status: 'PENDING',
    });
    await expect(lockCheckoutCustomers(tx, 'buyer')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(lockedIds()).toEqual([['buyer']]);
  });

  it('refuses when the pending referrer changed to another customer', async () => {
    const { tx } = fakeTx(
      { referrerId: 'first', status: 'PENDING' },
      { referrerId: 'second', status: 'PENDING' },
    );
    await expect(lockCheckoutCustomers(tx, 'buyer')).rejects.toThrow(
      /referral changed/,
    );
  });

  it('carries on when the pending referral was rewarded meanwhile', async () => {
    const { tx } = fakeTx(
      { referrerId: 'ref', status: 'PENDING' },
      { referrerId: 'ref', status: 'REWARDED' },
    );
    await expect(lockCheckoutCustomers(tx, 'buyer')).resolves.toBeUndefined();
  });
});
