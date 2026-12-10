import { z } from "zod";

export const dayBookQuerySchema = z.strictObject({
  branchId: z.string().min(1).max(128),
  from: z.iso.date(),
  to: z.iso.date(),
});

export type DayBookQuery = z.infer<typeof dayBookQuerySchema>;
export type DayBookTender = "CASH" | "CARD" | "UPI" | "WALLET" | "BANK_TRANSFER" | "OTHER" | "GIFT_CARD" | "STORE_CREDIT";
export type ExpenseFunding = "TILL" | "PETTY_CASH" | "OTHER";

type EntryBase = { id: string; day: string; occurredAt: string | null };

export type DayBookEntry = EntryBase & (
  | { source: "PAYMENT" | "REFUND"; amountPaise: number; tender: DayBookTender; orderNumber: string; anomaly: boolean; orderId?: string }
  | { source: "EXPENSE"; amountPaise: number; funding: ExpenseFunding; category: string }
  | { source: "TOP_UP" | "ADJUST"; amountPaise: number; fromTill: boolean }
  | { source: "PAYOUT"; amountPaise: null; expenseId: string }
);

export type DayBookClosing = {
  id: string;
  day: string;
  openingPaise: number;
  expectedPaise: number;
  countedPaise: number;
  variancePaise: number;
};

export type DayBookResult = {
  asOf: string;
  timezone: string;
  currency: string;
  partial: boolean;
  entries: DayBookEntry[];
  closings?: DayBookClosing[];
  totals: {
    tenders?: Record<DayBookTender, number>;
    expenses?: Record<ExpenseFunding, number>;
    float?: { topUpPaise: number; fromTillPaise: number; adjustmentPaise: number };
  };
};
