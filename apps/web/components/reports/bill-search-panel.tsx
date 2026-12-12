"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Input } from "@nventra/ui/components/input";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n/context";

type Range = { from: string; to: string };
const presets = ["today", "yesterday", "week", "month", "year"] as const;
type Preset = typeof presets[number] | "custom";
type Bill = {
  id: string;
  orderNumber: string;
  billedAt: string;
  status: "PAID";
  totalAmount: string;
  subtotal: string;
  taxAmount: string;
  discountAmount: string;
};
type BillDetail = Bill & {
  items: { nameSnapshot: string; quantity: number; unitPriceSnapshot: string; taxRateSnapshot: string; lineTotal: string }[];
};
type BillResult = { bills: Bill[]; nextCursor: string | null; missingBilledAt?: number };
type BillPresets = { timezone: string; dates: Record<typeof presets[number], Range> };

export function BillSearchPanel({ branchId, userId }: { branchId: string; userId: string }) {
  const { t, locale } = useI18n();
  const [preset, setPreset] = useState<Preset>("today");
  const [custom, setCustom] = useState<Range>({ from: "", to: "" });
  const [number, setNumber] = useState("");
  const [search, setSearch] = useState<(Range & { number?: string }) | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const branchQuery = new URLSearchParams({ branchId }).toString();
  const cursor = cursors.at(-1);
  const dates = useQuery({
    queryKey: ["report-bills", userId, "presets", branchId],
    queryFn: ({ signal }) => api.get<BillPresets>(`/report-bills/presets?${branchQuery}`, signal),
    gcTime: 0,
    retry: false,
  });
  const range = preset === "custom" ? custom : dates.data?.dates[preset];
  const page = useQuery({
    queryKey: ["report-bills", userId, "search", branchId, search, cursor],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ branchId, ...search });
      if (cursor) params.set("cursor", cursor);
      return api.get<BillResult>(`/report-bills?${params}`, signal);
    },
    enabled: !!search && !dates.isError,
    gcTime: 0,
    retry: false,
  });
  const detail = useQuery({
    queryKey: ["report-bills", userId, "detail", branchId, selected],
    queryFn: ({ signal }) => api.get<BillDetail>(`/report-bills/${encodeURIComponent(selected!)}?${branchQuery}`, signal),
    enabled: !!selected,
    gcTime: 0,
    retry: false,
  });
  const date = (value: string) => new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "short", timeZone: dates.data?.timezone,
  }).format(new Date(value));

  return (
    <Card className="flex flex-col gap-4 p-4">
      <h2 className="text-lg font-semibold">{t("reports.bills.title")}</h2>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (!range?.from || !range.to) return;
        setCursors([]);
        setSelected(null);
        setSearch({ ...range, ...(number.trim() ? { number: number.trim() } : {}) });
      }}>
        <label className="flex flex-col gap-1 text-sm">
          {t("reports.bills.datePreset")}
          <select className="h-9 rounded-md border border-input bg-background px-2" value={preset}
            onChange={(event) => {
              if (event.target.value === "custom" && range) setCustom(range);
              setPreset(event.target.value as Preset);
            }}>
            {([...presets, "custom"] as const).map((name) => <option key={name} value={name}>{t(`reports.bills.${name}`)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("reports.bills.from")}
          <Input type="date" required value={range?.from ?? ""} readOnly={preset !== "custom"}
            onChange={(event) => setCustom({ ...custom, from: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("reports.bills.to")}
          <Input type="date" required value={range?.to ?? ""} readOnly={preset !== "custom"}
            onChange={(event) => setCustom({ ...custom, to: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("reports.bills.number")}
          <Input value={number} maxLength={64} onChange={(event) => setNumber(event.target.value)} />
        </label>
        <Button type="submit" disabled={!range?.from || !range.to || dates.isError}>
          {t("reports.bills.search")}
        </Button>
      </form>

      {(dates.isError || page.isError) && <p role="alert" className="text-sm text-destructive">
        {page.error?.message ?? t("reports.bills.loadError")}
      </p>}
      {(dates.isFetching || page.isFetching) && <p role="status">{t("reports.bills.loading")}</p>}
      {page.data && !page.isError && !dates.isError && <div className="flex flex-col gap-3">
        {Boolean(page.data.missingBilledAt) && <p role="status" className="text-sm">
          {t("reports.bills.missingDate", { count: page.data.missingBilledAt ?? 0 })}
        </p>}
        {page.data.bills.length === 0 ? <p role="status">{t("reports.bills.empty")}</p> :
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" aria-label={t("reports.bills.title")}>
              <thead><tr>
                <th scope="col">{t("reports.bills.number")}</th>
                <th scope="col">{t("reports.bills.billedAt")}</th>
                <th scope="col">{t("reports.bills.status")}</th>
                <th scope="col">{t("reports.bills.total")}</th>
              </tr></thead>
              <tbody>{page.data.bills.map((bill) => <tr key={bill.id} className="border-t">
                <td><Button type="button" variant="ghost" aria-expanded={selected === bill.id}
                  onClick={() => setSelected(selected === bill.id ? null : bill.id)}>{bill.orderNumber}</Button></td>
                <td>{date(bill.billedAt)}</td>
                <td>{t("reports.bills.paid")}</td>
                <td>{bill.totalAmount}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        <div className="flex gap-2">
          {cursors.length > 0 && <Button type="button" variant="outline" onClick={() => {
            setSelected(null);
            setCursors(cursors.slice(0, -1));
          }}>{t("reports.bills.previous")}</Button>}
          {page.data.nextCursor && <Button type="button" variant="outline" onClick={() => {
            const next = page.data.nextCursor;
            if (!next) return;
            setSelected(null);
            setCursors([...cursors, next]);
          }}>{t("reports.bills.next")}</Button>}
        </div>
      </div>}
      {selected && !page.isError && !dates.isError && <section aria-label={t("reports.bills.details")} className="flex flex-col gap-2 border-t pt-3">
        <h3 className="font-semibold">{t("reports.bills.details")} {detail.data?.orderNumber}</h3>
        {detail.isLoading && <p role="status">{t("reports.bills.loading")}</p>}
        {detail.isError && <p role="alert">{t("reports.bills.loadError")}</p>}
        {detail.data && !detail.isError && <>
          <dl className="flex flex-wrap gap-3 text-sm">
            <div><dt>{t("reports.bills.billedAt")}</dt><dd>{date(detail.data.billedAt)}</dd></div>
            <div><dt>{t("reports.bills.subtotal")}</dt><dd>{detail.data.subtotal}</dd></div>
            <div><dt>{t("reports.bills.discount")}</dt><dd>{detail.data.discountAmount}</dd></div>
            <div><dt>{t("reports.bills.tax")}</dt><dd>{detail.data.taxAmount}</dd></div>
            <div><dt>{t("reports.bills.total")}</dt><dd>{detail.data.totalAmount}</dd></div>
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" aria-label={t("reports.bills.details")}>
              <thead><tr>
                <th scope="col">{t("reports.bills.item")}</th><th scope="col">{t("reports.bills.quantity")}</th>
                <th scope="col">{t("reports.bills.unitPrice")}</th><th scope="col">{t("reports.bills.taxRate")}</th>
                <th scope="col">{t("reports.bills.total")}</th>
              </tr></thead>
              <tbody>{detail.data.items.map((item, index) => <tr key={index} className="border-t">
                <td>{item.nameSnapshot}</td><td>{item.quantity}</td><td>{item.unitPriceSnapshot}</td>
                <td>{item.taxRateSnapshot}%</td><td>{item.lineTotal}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>}
      </section>}
    </Card>
  );
}
