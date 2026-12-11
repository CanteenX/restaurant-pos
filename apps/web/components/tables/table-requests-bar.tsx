"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Receipt } from "lucide-react";
import { Button } from "@nventra/ui/components/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n/context";

interface TableRequestRow {
  id: string;
  type: "WAITER" | "BILL";
  createdAt: string;
  table: { id: string; number: string; name: string | null };
}

/** Guest "call waiter" / "request bill" taps from the table QR page. */
export function TableRequestsBar({ branchId }: { branchId: string | null }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["table-requests", branchId],
    queryFn: () => api.get<TableRequestRow[]>(`/tables/requests?branchId=${branchId}`),
    enabled: !!branchId,
    refetchInterval: 10_000,
  });
  const resolve = useMutation({
    mutationFn: (id: string) => api.patch(`/tables/requests/${id}/resolve?branchId=${branchId}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["table-requests"] }),
  });

  if (!data || data.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
      {data.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-3 text-sm">
          <span className="flex items-center gap-2 text-foreground">
            {r.type === "BILL" ? <Receipt className="h-4 w-4" /> : <BellRing className="h-4 w-4" />}
            {r.type === "BILL"
              ? t("tables.requests.wantsBill", { name: r.table.name ?? t("tables.tableLabel", { number: r.table.number }) })
              : t("tables.requests.needsWaiter", { name: r.table.name ?? t("tables.tableLabel", { number: r.table.number }) })}
          </span>
          <Button size="sm" variant="outline" disabled={resolve.isPending} onClick={() => resolve.mutate(r.id)}>
            {t("common.done")}
          </Button>
        </div>
      ))}
    </div>
  );
}
