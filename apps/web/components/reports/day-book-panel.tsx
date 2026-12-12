"use client";

import type { DayBookEntry, DayBookResult } from "@nventra/types";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui-adapters/dialog";
import { Input } from "@nventra/ui/components/input";
import type { OrderDetail } from "@/hooks/use-orders";
import { api } from "@/lib/api";
import { useI18n, type TranslationKey } from "@/lib/i18n/context";

type Range = { from: string; to: string };
const sourceKeys: Record<DayBookEntry["source"], TranslationKey> = {
  PAYMENT: "dayBook.payment", REFUND: "dayBook.refund", EXPENSE: "dayBook.expense",
  TOP_UP: "dayBook.topUp", ADJUST: "dayBook.adjust", PAYOUT: "dayBook.payout",
} as const;

export function DayBookPanel({ branchId, userId, canExport, canViewOrders }: {
  branchId: string; userId: string; canExport: boolean; canViewOrders: boolean;
}) {
  const { t, locale } = useI18n();
  const [dates, setDates] = useState<Range>({ from: "", to: "" });
  const [range, setRange] = useState<Range | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const params = new URLSearchParams({ branchId, ...range });
  const query = useQuery({
    queryKey: ["day-book", userId, branchId, range],
    queryFn: ({ signal }) => api.get<DayBookResult>(`/accounting/day-book?${params}`, signal),
    enabled: !!range,
    retry: false,
    gcTime: 0,
  });
  const order = useQuery({
    queryKey: ["day-book-order", userId, branchId, orderId],
    queryFn: ({ signal }) => api.get<OrderDetail>(
      `/orders/${encodeURIComponent(orderId!)}?${new URLSearchParams({ branchId })}`, signal),
    enabled: canViewOrders && !!orderId && !query.isError,
    retry: false,
    gcTime: 0,
  });
  const result = query.isError ? undefined : query.data;
  const currency = result?.currency ?? "INR";
  // Older settings accepted free-text currency labels that Intl cannot use.
  const formatter = new Intl.NumberFormat(locale, {
    ...(/^[A-Za-z]{3}$/.test(currency) ? { style: "currency", currency } : {}),
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const money = (paise: number) => formatter.format(paise / 100);
  const instant = (value: string) => new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "short", timeZone: result?.timezone,
  }).format(new Date(value));

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-4">
      <h2 className="text-lg font-semibold">{t("dayBook.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("dayBook.history")}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        setOrderId(null);
        if (range?.from === dates.from && range.to === dates.to) void query.refetch();
        else setRange(dates);
      }}>
        <label className="flex flex-col gap-1 text-sm">
          {t("dayBook.from")}
          <Input type="date" required value={dates.from} onChange={(event) => setDates({ ...dates, from: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("dayBook.to")}
          <Input type="date" required value={dates.to} onChange={(event) => setDates({ ...dates, to: event.target.value })} />
        </label>
        <Button type="submit">{t("dayBook.run")}</Button>
        {canExport && result && <a className="px-3 py-2 text-sm underline"
          href={`/api/v1/accounting/day-book/csv?${params}`}>{t("dayBook.export")}</a>}
      </form>
      {query.isFetching && <p role="status">{t("dayBook.loading")}</p>}
      {query.isError && <p role="alert" className="text-sm text-destructive">{query.error.message}</p>}
      {result && <>
        <p className="text-sm">{t("dayBook.snapshot", { from: range?.from ?? "", to: range?.to ?? "", time: instant(result.asOf) })}</p>
        {result.partial && <p role="status" className="text-sm">{t("dayBook.partial")}</p>}
        {result.entries.length === 0 ? <p>{t("dayBook.empty")}</p> :
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" aria-label={t("dayBook.title")}>
              <thead><tr>
                <th scope="col">{t("dayBook.date")}</th><th scope="col">{t("dayBook.source")}</th>
                <th scope="col">{t("dayBook.details")}</th><th scope="col">{t("dayBook.amount")}</th>
              </tr></thead>
              <tbody>{result.entries.map((entry) => <tr key={`${entry.source}:${entry.id}`} className="border-t">
                <td>{entry.occurredAt ? instant(entry.occurredAt) : entry.day}</td>
                <td>{t(sourceKeys[entry.source])}</td>
                <td>
                  {"orderNumber" in entry && <>
                    {entry.orderId && canViewOrders ? <Button type="button" variant="link" onClick={() => setOrderId(entry.orderId!)}>{entry.orderNumber}</Button> : entry.orderNumber}
                    {" · "}{t(`dayBook.tender.${entry.tender}`)}
                    {entry.anomaly && <p>{t("dayBook.anomaly")}</p>}
                  </>}
                  {"category" in entry && <>{entry.category}{" · "}{t(`dayBook.funding.${entry.funding}`)}</>}
                  {"fromTill" in entry && entry.fromTill && t("dayBook.fromTill")}
                  {entry.source === "PAYOUT" && t("dayBook.includedExpense")}
                </td>
                <td className="tabular-nums">{entry.amountPaise === null ? "—" : money(entry.amountPaise)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        <div className="grid gap-4 sm:grid-cols-2">
          {result.totals.tenders && <section>
            <h3 className="font-medium">{t("dayBook.netTenders")}</h3>
            <dl className="text-sm">{Object.entries(result.totals.tenders).map(([key, value]) => <div key={key} className="flex justify-between gap-2">
              <dt>{t(`dayBook.tender.${key as keyof NonNullable<DayBookResult["totals"]["tenders"]>}`)}</dt><dd>{money(value)}</dd>
            </div>)}</dl>
          </section>}
          {result.totals.expenses && <section>
            <h3 className="font-medium">{t("dayBook.approvedExpenses")}</h3>
            <dl className="text-sm">{Object.entries(result.totals.expenses).map(([key, value]) => <div key={key} className="flex justify-between gap-2">
              <dt>{t(`dayBook.funding.${key as keyof NonNullable<DayBookResult["totals"]["expenses"]>}`)}</dt><dd>{money(value)}</dd>
            </div>)}</dl>
          </section>}
          {result.totals.float && <section>
            <h3 className="font-medium">{t("dayBook.float")}</h3>
            <dl className="text-sm">
              <div className="flex justify-between gap-2"><dt>{t("dayBook.topUp")}</dt><dd>{money(result.totals.float.topUpPaise)}</dd></div>
              <div className="flex justify-between gap-2"><dt>{t("dayBook.ofWhichTill")}</dt><dd>{money(result.totals.float.fromTillPaise)}</dd></div>
              <div className="flex justify-between gap-2"><dt>{t("dayBook.adjust")}</dt><dd>{money(result.totals.float.adjustmentPaise)}</dd></div>
            </dl>
          </section>}
        </div>
        {result.closings && result.closings.length > 0 && <div className="overflow-x-auto">
          <h3 className="font-medium">{t("dayBook.closings")}</h3>
          <table className="w-full text-left text-sm" aria-label={t("dayBook.closings")}>
            <thead><tr>
              <th scope="col">{t("dayBook.date")}</th><th scope="col">{t("dayBook.opening")}</th>
              <th scope="col">{t("dayBook.expected")}</th><th scope="col">{t("dayBook.counted")}</th><th scope="col">{t("dayBook.variance")}</th>
            </tr></thead>
            <tbody>{result.closings.map((row) => <tr key={row.id} className="border-t">
              <td>{row.day}</td><td>{money(row.openingPaise)}</td><td>{money(row.expectedPaise)}</td>
              <td>{money(row.countedPaise)}</td><td>{money(row.variancePaise)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
      <Dialog open={!!orderId && canViewOrders && !!result} onOpenChange={(open) => { if (!open) setOrderId(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("dayBook.orderDetails")}</DialogTitle></DialogHeader>
          {order.isFetching && <p role="status">{t("dayBook.loading")}</p>}
          {order.isError && <p role="alert">{order.error.message}</p>}
          {order.data && !order.isError && <>
            <p>{order.data.orderNumber} · {formatter.format(Number(order.data.totalAmount))}</p>
            <ul className="max-h-64 overflow-auto">{order.data.items.map((item) =>
              <li key={item.id}>{item.quantity} × {item.nameSnapshot}</li>)}</ul>
          </>}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
