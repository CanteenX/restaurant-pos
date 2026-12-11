"use client";

import { Clock, Trash2, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ScanOrderInput } from "@/components/orders/scan-order-input";
import { DeleteOrdersDialog } from "@/components/orders/delete-orders-dialog";
import { ChannelBadge, TypeBadge } from "@/components/orders/channel-badges";
import { Badge } from "@nventra/ui/components/badge";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@nventra/ui/components/skeleton";
import { hasPermission, useCurrentUser } from "@/hooks/use-auth";
import { useBranch } from "@/hooks/use-branch";
import {
  useManagedOrders,
  type ManagedOrder,
  type OrderChannel,
  type OrderTab,
} from "@/hooks/use-orders";
import { formatCurrency } from "@/lib/format";
import { openEntity } from "@/lib/entity-events";
import { useI18n, type TranslationKey } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useI18n>["t"];

const TABS: { key: OrderTab; labelKey: TranslationKey }[] = [
  { key: "pending", labelKey: "orders.tab.pending" },
  { key: "active", labelKey: "orders.tab.active" },
  { key: "history", labelKey: "orders.tab.history" },
];

// One chip = one filter. Online/Offline filter by channel, the rest by how
// the order is fulfilled.
const FILTERS: { key: string; labelKey: TranslationKey; channel?: OrderChannel; type?: string }[] = [
  { key: "all", labelKey: "orders.filter.all" },
  { key: "online", labelKey: "orders.filter.online", channel: "ONLINE" },
  { key: "offline", labelKey: "orders.filter.offline", channel: "STAFF" },
  { key: "takeaway", labelKey: "orders.filter.takeaway", type: "TAKEAWAY" },
  { key: "delivery", labelKey: "orders.filter.delivery", type: "DELIVERY" },
  { key: "dinein", labelKey: "orders.filter.dineIn", type: "DINE_IN" },
];

const chip = (on: boolean) =>
  cn(
    "rounded-full border px-3.5 py-1.5 text-sm transition-colors",
    on
      ? "border-primary bg-primary text-primary-foreground"
      : "border-border text-muted-foreground hover:bg-secondary",
  );

function timeAgo(iso: string, t: Translate) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return t("orders.ago.justNow");
  if (m < 60) return t("orders.ago.minutes", { count: m });
  const h = Math.round(m / 60);
  return h < 24
    ? t("orders.ago.hours", { count: h })
    : t("orders.ago.days", { count: Math.round(h / 24) });
}

function OrdersView() {
  const { t } = useI18n();
  const { branchId } = useBranch();
  // Deep links from the dashboard (?tab=history&filter=online) pick the
  // starting view; after that the chips and tabs drive it as before.
  const params = useSearchParams();
  const [tab, setTab] = useState<OrderTab>(() => {
    const q = params.get("tab");
    return TABS.some((x) => x.key === q) ? (q as OrderTab) : "pending";
  });
  const [filterKey, setFilterKey] = useState(() => {
    const f = params.get("filter");
    return FILTERS.some((x) => x.key === f) ? (f as string) : "all";
  });
  const filter = FILTERS.find((f) => f.key === filterKey) ?? FILTERS[0];
  const { data: orders, isLoading } = useManagedOrders(branchId, tab, filter.channel, filter.type);
  const { data: pendingOrders } = useManagedOrders(branchId, "pending");
  const pendingCount = pendingOrders?.length ?? 0;

  // Admin-only multi-select delete of finished transactions (History tab).
  const { data: me } = useCurrentUser();
  const canDelete =
    hasPermission(me?.user, "orders.delete") &&
    ["OWNER", "ADMINISTRATOR"].includes(me?.user.roleName ?? "");
  const selectable = canDelete && tab === "history";
  const finished = (orders ?? []).filter((o) => o.status === "PAID" || o.status === "CANCELLED");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const visibleSelected = finished.filter((o) => selected.has(o.id)).map((o) => o.id);
  const allSelected = finished.length > 0 && visibleSelected.length === finished.length;
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(finished.map((o) => o.id)));

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[32px] font-semibold tracking-tight text-foreground">{t("orders.title")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("orders.subtitle")}
        </p>
      </div>

      <ScanOrderInput branchId={branchId} />

      <div className="flex flex-wrap gap-2">
        {TABS.map((tb) => (
          <button key={tb.key} type="button" onClick={() => {
              setTab(tb.key);
              setSelected(new Set());
            }} className={chip(tab === tb.key)}>
            {t(tb.labelKey)}
            {tb.key === "pending" && pendingCount > 0 && (
              <span className="ml-2 rounded-full bg-destructive px-1.5 text-xs text-white">
                {pendingCount}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilterKey(f.key)}
            className={cn(chip(filterKey === f.key), "py-1 text-xs")}
          >
            {t(f.labelKey)}
          </button>
        ))}
      </div>

      {selectable && finished.length > 0 && (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label={t("orders.selectAllAria")} />
          {t("orders.selectAll", { count: finished.length })}
        </label>
      )}

      <Card className="flex flex-col divide-y divide-border p-2">
        {isLoading ? (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-16 rounded-lg" />
            ))}
          </div>
        ) : orders && orders.length > 0 ? (
          orders.map((o) => (
            <OrderRow
              key={o.id}
              order={o}
              selectable={selectable && (o.status === "PAID" || o.status === "CANCELLED")}
              selected={selected.has(o.id)}
              onToggle={() => toggle(o.id)}
            />
          ))
        ) : (
          <div className="flex flex-col items-center gap-1 py-16 text-center">
            <p className="text-sm font-medium text-foreground">
              {tab === "pending" ? t("orders.empty.pending") : t("orders.empty.other")}
            </p>
            <p className="text-sm text-muted-foreground">
              {t("orders.empty.hint")}
            </p>
          </div>
        )}
      </Card>

      {/* Floating bar: transform/opacity only, instant under reduced motion */}
      <div
        aria-hidden={visibleSelected.length === 0}
        className={cn(
          "pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
          visibleSelected.length > 0 ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0",
        )}
      >
        <div
          className={cn(
            "flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-[0_12px_32px_rgba(23,21,34,0.14)]",
            visibleSelected.length > 0 && "pointer-events-auto",
          )}
        >
          <span className="text-sm font-medium tabular-nums text-foreground" aria-live="polite">
            {t("orders.selectedCount", { count: visibleSelected.length })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            tabIndex={visibleSelected.length > 0 ? 0 : -1}
            onClick={() => setSelected(new Set())}
          >
            <X className="h-4 w-4" aria-hidden /> {t("orders.clear")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            tabIndex={visibleSelected.length > 0 ? 0 : -1}
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 className="h-4 w-4" aria-hidden /> {t("common.delete")}
          </Button>
        </div>
      </div>

      <DeleteOrdersDialog
        branchId={branchId}
        orderIds={visibleSelected}
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onDeleted={() => setSelected(new Set())}
      />
    </div>
  );
}

function OrderRow({
  order,
  selectable,
  selected,
  onToggle,
}: {
  order: ManagedOrder;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const name = order.guestName ?? order.customer?.name ?? t("orders.walkIn");
  const summary = order.items.map((i) => `${i.quantity}× ${i.nameSnapshot}`).join(", ");
  const rejected = order.acceptance === "REJECTED";
  return (
    <div
      className={cn(
        "flex items-start gap-1 rounded-lg transition-colors duration-150 motion-reduce:transition-none",
        selected && "bg-primary/5",
      )}
    >
      {selectable && (
        <div className="flex h-full items-center py-4 pl-4">
          <Checkbox
            checked={selected}
            onCheckedChange={onToggle}
            aria-label={t("orders.selectTransaction", { number: order.orderNumber })}
          />
        </div>
      )}
    <button
      type="button"
      onClick={() => openEntity("Order", order.id)}
      className="flex flex-1 items-start justify-between gap-4 rounded-lg px-4 py-3 text-left transition hover:bg-secondary/50"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground">#{order.orderNumber}</span>
          <span className="text-sm text-foreground">{name}</span>
          <ChannelBadge channel={order.channel} />
          <TypeBadge type={order.type} />
          {order.acceptance === "PENDING" && (
            <Badge className="font-normal">{t("orders.needsAction")}</Badge>
          )}
          {rejected && <Badge variant="secondary" className="font-normal">{t("orders.rejected")}</Badge>}
          {!rejected && order.status === "CANCELLED" && (
            <Badge variant="secondary" className="font-normal">{t("orders.cancelled")}</Badge>
          )}
        </div>
        <span className="truncate text-xs text-muted-foreground">{summary}</span>
        {order.type === "DELIVERY" && order.deliveryAddress && (
          <span className="truncate text-xs text-muted-foreground">
            📍 {order.deliveryAddress}
            {order.deliveryLat != null ? ` · ${t("orders.locationShared")}` : ""}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-sm font-medium tabular-nums text-foreground">
          {formatCurrency(order.totalAmount)}
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="h-3 w-3" /> {timeAgo(order.createdAt, t)}
        </span>
      </div>
    </button>
    </div>
  );
}

export default function OrdersPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
      <OrdersView />
    </Suspense>
  );
}
