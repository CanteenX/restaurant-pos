import { Prisma } from '@prisma/client';
import { dayBookTotals, paise } from './day-book.calc';

describe('day-book reconciliation', () => {
  it('sums exact signed paise by tender without counting liabilities as cash', () => {
    expect(paise(new Prisma.Decimal('9999999999.99'))).toBe(999999999999);
    const base = {
      day: '2026-12-10',
      occurredAt: null,
      orderNumber: '1',
      anomaly: false,
    };
    const totals = dayBookTotals(
      [
        {
          ...base,
          id: 'cash',
          source: 'PAYMENT',
          amountPaise: 10001,
          tender: 'CASH',
        },
        {
          ...base,
          id: 'refund',
          source: 'REFUND',
          amountPaise: -101,
          tender: 'CASH',
        },
        {
          ...base,
          id: 'gift',
          source: 'PAYMENT',
          amountPaise: 3400,
          tender: 'GIFT_CARD',
        },
        {
          ...base,
          id: 'credit',
          source: 'REFUND',
          amountPaise: -500,
          tender: 'STORE_CREDIT',
        },
      ],
      { sales: true, accounting: false, petty: false },
    );
    expect(totals).toEqual({
      tenders: {
        CASH: 9900,
        CARD: 0,
        UPI: 0,
        WALLET: 0,
        BANK_TRANSFER: 0,
        OTHER: 0,
        GIFT_CARD: 3400,
        STORE_CREDIT: -500,
      },
    });
  });

  it('keeps expenses, float transfers and adjustments separate and ignores payout references', () => {
    const base = { day: '2026-12-10', occurredAt: null };
    expect(
      dayBookTotals(
        [
          {
            ...base,
            id: 'expense',
            source: 'EXPENSE',
            amountPaise: -900,
            funding: 'PETTY_CASH',
            category: 'Supplies',
          },
          {
            ...base,
            id: 'payout',
            source: 'PAYOUT',
            amountPaise: null,
            expenseId: 'expense',
          },
          {
            ...base,
            id: 'topup',
            source: 'TOP_UP',
            amountPaise: 1000,
            fromTill: true,
          },
          {
            ...base,
            id: 'adjust',
            source: 'ADJUST',
            amountPaise: -10,
            fromTill: false,
          },
        ],
        { sales: false, accounting: true, petty: true },
      ),
    ).toEqual({
      expenses: { TILL: 0, PETTY_CASH: -900, OTHER: 0 },
      float: { topUpPaise: 1000, fromTillPaise: 1000, adjustmentPaise: -10 },
    });
  });
});
