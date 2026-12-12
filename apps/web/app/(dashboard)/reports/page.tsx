"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { useState } from "react";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Input } from "@nventra/ui/components/input";
import { Skeleton } from "@nventra/ui/components/skeleton";
import { hasPermission, useCurrentUser } from "@/hooks/use-auth";
import { useBranch } from "@/hooks/use-branch";
import { api, ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { DayHourHeatmap, TableHeatmap } from "@/components/reports/heatmap";
import { PriceVarianceTable } from "@/components/reports/price-variance-table";
import { DayBookPanel } from "@/components/reports/day-book-panel";
import { BillSearchPanel } from "@/components/reports/bill-search-panel";
import { SchedulesPanel } from "@/components/reports/schedules-panel";

interface CatalogEntry {
  key: string;
  title: string;
  group: string;
}
interface ReportResult {
  key: string;
  title: string;
  columns: string[];
  rows: (string | number | null)[][];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function ReportsPage() {
  const { t } = useI18n();
  const { branchId } = useBranch();
  const { data: me } = useCurrentUser();
  const canExport = hasPermission(me?.user, "data.export");
  const canReadBills = (["reports.access", "dashboard.sales.view", "reports.bills.read"] as const)
    .every((permission) => hasPermission(me?.user, permission));
  const canReadDayBook = hasPermission(me?.user, "reports.access") && hasPermission(me?.user, "accounting.daybook.view");
  const [view, setView] = useState<"report" | "bills" | "dayBook">("report");
  const viewingBills = view === "bills" && canReadBills && !!branchId;
  const viewingDayBook = view === "dayBook" && canReadDayBook && !!branchId;
  const [key, setKey] = useState("sales-daily");
  const [range, setRange] = useState(() => ({
    from: iso(new Date(Date.now() - 29 * 86_400_000)),
    to: iso(new Date()),
  }));

  const { data: catalog } = useQuery({
    queryKey: ["reports", "catalog"],
    queryFn: () => api.get<CatalogEntry[]>("/reports"),
  });
  const qs = `branchId=${branchId}&from=${range.from}&to=${range.to}`;
  const { data, isLoading, error } = useQuery({
    queryKey: ["reports", key, branchId, range.from, range.to],
    queryFn: () => api.get<ReportResult>(`/reports/${key}?${qs}`),
    enabled: !!branchId && range.from <= range.to && !viewingBills && !viewingDayBook,
    retry: false,
  });

  const groups = [...new Set(catalog?.map((c) => c.group))];

  return (
    <div className="flex flex-col gap-6">
      <div className="print:hidden">
        <h1 className="text-[32px] font-semibold tracking-tight text-foreground">{t("reports.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("reports.subtitle")}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
        <nav className="flex flex-col gap-4 print:hidden" aria-label={t("reports.title")}>
          {canReadBills && <Button type="button" variant={viewingBills ? "default" : "outline"}
            aria-pressed={viewingBills} onClick={() => setView("bills")}>{t("reports.bills.title")}</Button>}
          {canReadDayBook && <Button type="button" variant={viewingDayBook ? "default" : "outline"}
            aria-pressed={viewingDayBook} onClick={() => setView("dayBook")}>{t("dayBook.title")}</Button>}
          {groups.map((g) => (
            <div key={g} className="flex flex-col gap-1">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{g}</p>
              {catalog
                ?.filter((c) => c.group === g)
                .map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => { setView("report"); setKey(c.key); }}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-left text-sm transition-colors",
                      !viewingBills && !viewingDayBook && key === c.key ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-secondary",
                    )}
                  >
                    {c.title}
                  </button>
                ))}
            </div>
          ))}
        </nav>

        {viewingDayBook && branchId && me?.user ?
          <DayBookPanel key={JSON.stringify([me.user.id, branchId])} branchId={branchId} userId={me.user.id}
            canExport={canExport} canViewOrders={hasPermission(me.user, "orders.create")} /> :
          viewingBills && branchId && me?.user ?
          <BillSearchPanel key={JSON.stringify([me.user.id, branchId])} branchId={branchId} userId={me.user.id} /> :
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Input type="date" aria-label={t("acct.tally.from")} className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            <Input type="date" aria-label={t("acct.tally.to")} className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
            <Button variant="outline" size="sm" onClick={() => window.print()}>
              <Printer className="mr-2 h-4 w-4" /> {t("reports.print")}
            </Button>
            {canExport &&
              (["xlsx", "pdf", "csv"] as const).map((f) => (
                <a
                  key={f}
                  href={`/api/v1/reports/${key}/export?${qs}&format=${f}`}
                  className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-sm hover:bg-secondary"
                >
                  <Download className="mr-2 h-4 w-4" /> {f === "xlsx" ? t("reports.excel") : f.toUpperCase()}
                </a>
              ))}
          </div>

          <Card className="overflow-x-auto p-4">
            <h2 className="mb-3 text-lg font-semibold text-foreground">{data?.title ?? catalog?.find((c) => c.key === key)?.title}</h2>
            <p className="mb-3 hidden text-xs text-muted-foreground print:block">
              {t("reports.range", { from: range.from, to: range.to })}
            </p>
            {isLoading ? (
              <Skeleton className="h-32" />
            ) : error ? (
              <p className="text-sm text-destructive">{error instanceof ApiError ? error.message : t("reports.loadError")}</p>
            ) : data && data.rows.length > 0 ? (
              <>
              {key === "peak-hours" && <DayHourHeatmap rows={data.rows} />}
              {key === "table-turnover" && <TableHeatmap rows={data.rows} />}
              {key === "price-variance" ? (
                <PriceVarianceTable columns={data.columns} rows={data.rows} csvHref={canExport ? `/api/v1/reports/${key}/export?${qs}&format=csv` : null} />
              ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    {data.columns.map((c) => (
                      <th key={c} className="py-1 pr-4 font-medium">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r, i) => (
                    <tr key={i} className="border-t border-border">
                      {r.map((cell, j) => (
                        <td key={j} className="py-1.5 pr-4 tabular-nums">{cell ?? "—"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              )}
              </>
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">{t("reports.noData")}</p>
            )}
          </Card>

          {canExport && (
            <SchedulesPanel
              branchId={branchId}
              reportKey={key}
              titles={Object.fromEntries((catalog ?? []).map((c) => [c.key, c.title]))}
            />
          )}
        </div>}
      </div>
    </div>
  );
}
