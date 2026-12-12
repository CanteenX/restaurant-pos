import type { Prisma } from '@prisma/client';
import type { DayBookEntry, DayBookResult } from '@nventra/types';

export function paise(amount: Prisma.Decimal): number {
  return amount.mul(100).toNumber();
}

export type DayBookScope = {
  sales: boolean;
  accounting: boolean;
  petty: boolean;
};

export function dayBookTotals(
  entries: DayBookEntry[],
  scope: DayBookScope,
): DayBookResult['totals'] {
  const tenders = {
    CASH: 0,
    CARD: 0,
    UPI: 0,
    WALLET: 0,
    BANK_TRANSFER: 0,
    OTHER: 0,
    GIFT_CARD: 0,
    STORE_CREDIT: 0,
  };
  const expenses = { TILL: 0, PETTY_CASH: 0, OTHER: 0 };
  const float = { topUpPaise: 0, fromTillPaise: 0, adjustmentPaise: 0 };

  for (const entry of entries) {
    switch (entry.source) {
      case 'PAYMENT':
      case 'REFUND':
        tenders[entry.tender] += entry.amountPaise;
        break;
      case 'EXPENSE':
        expenses[entry.funding] += entry.amountPaise;
        break;
      case 'TOP_UP':
        float.topUpPaise += entry.amountPaise;
        if (entry.fromTill) float.fromTillPaise += entry.amountPaise;
        break;
      case 'ADJUST':
        float.adjustmentPaise += entry.amountPaise;
        break;
    }
  }
  return {
    ...(scope.sales ? { tenders } : {}),
    ...(scope.accounting ? { expenses } : {}),
    ...(scope.petty ? { float } : {}),
  };
}
