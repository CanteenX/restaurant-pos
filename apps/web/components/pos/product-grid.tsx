"use client";

import { useState } from "react";
import { Input } from "@nventra/ui/components/input";
import { QueryError } from "@/components/ui/query-error";
import { WordClampedText } from "@/components/ui/word-clamped-text";
import { Skeleton } from "@nventra/ui/components/skeleton";
import { ResponsiveTabs } from "@/components/ui/nav-picker";
import { useCategories, useMenuItems, type MenuItem } from "@/hooks/use-menu";
import { useI18n } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

export function ProductGrid({
  branchId,
  onSelect,
}: {
  branchId: string | null;
  onSelect: (item: MenuItem) => void;
}) {
  const { t, formatCurrency } = useI18n();
  const { data: categories } = useCategories(branchId);
  const [activeCategoryId, setActiveCategoryId] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const { data: items, isLoading, isError, error, refetch, isFetching } = useMenuItems(branchId, activeCategoryId);

  const filtered = items?.filter((i) => i.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="flex h-full flex-col gap-4">
      <Input
        placeholder={t("pos.grid.search")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-11"
      />

      {categories && categories.length > 0 && (
        <ResponsiveTabs
          mobileOnly
          className="lg:hidden"
          label={t("pos.grid.category")}
          value={activeCategoryId ?? "all"}
          onChange={(id) => setActiveCategoryId(id === "all" ? undefined : id)}
          desktopListClassName="justify-start lg:h-auto lg:flex-wrap"
          items={[{ id: "all", label: t("pos.grid.all") }, ...categories.map((c) => ({ id: c.id, label: c.name, hint: t("pos.grid.itemsCount", { count: c._count.items }) }))]}
        />
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:gap-5">
      {categories && categories.length > 0 && (
        <nav
          aria-label={t("pos.grid.category")}
          className="hidden w-24 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border pr-3 lg:flex xl:w-44 2xl:w-60"
        >
          {[{ id: undefined as string | undefined, name: t("pos.grid.all"), count: undefined as number | undefined }, ...categories.map((c) => ({ id: c.id as string | undefined, name: c.name, count: c._count.items as number | undefined }))].map((c) => {
            const active = c.id === activeCategoryId;
            return (
              <button
                key={c.id ?? "all"}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => setActiveCategoryId(c.id)}
                className={cn(
                  "flex min-h-10 items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors max-xl:flex-col max-xl:items-start max-xl:gap-0.5 max-xl:px-2",
                  active
                    ? "bg-primary font-semibold text-primary-foreground shadow-sm"
                    : "font-medium text-foreground hover:bg-secondary",
                )}
              >
                <span className="min-w-0 leading-tight" title={c.name}>
                  {c.name}
                </span>
                {c.count !== undefined && (
                  <span className={cn("shrink-0 text-xs tabular-nums", active ? "opacity-80" : "text-muted-foreground")}>
                    {c.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {isError && !items ? (
        <QueryError error={error} what={t("pos.grid.theMenu")} onRetry={() => void refetch()} retrying={isFetching} />
      ) : (
      <div className="grid flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))] gap-3 overflow-y-auto pb-4 lg:gap-4">
        {isLoading &&
          Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-xl lg:h-32" />)}
        {filtered?.map((item) => (
          <button
            key={item.id}
            type="button"
            title={item.name}
            onClick={() => onSelect(item)}
            className="flex min-h-24 min-w-0 flex-col items-start gap-2 rounded-xl border border-border bg-card p-3 text-left sm:p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-[0.97] active:translate-y-0 lg:min-h-32 lg:justify-between lg:p-4 lg:hover:border-primary/50"
          >
            <span
              className={`h-2.5 w-2.5 rounded-full ${item.isVeg ? "bg-success" : "bg-destructive"}`}
            />
            <WordClampedText className="w-full min-w-0 text-sm font-medium leading-tight text-foreground lg:text-[15px]">
              {item.name}
            </WordClampedText>
            <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap text-sm font-semibold tabular-nums text-foreground lg:text-base">
                {formatCurrency(item.price)}
              </span>
              {item.halfPrice != null && (
                <span className="hidden text-[11px] tabular-nums text-muted-foreground lg:inline">
                  {t("pos.grid.half", { price: formatCurrency(item.halfPrice) })}
                </span>
              )}
            </span>
          </button>
        ))}
        {filtered?.length === 0 && !isLoading && (
          <p className="col-span-full py-10 text-center text-sm text-muted-foreground">
            {search ? t("pos.grid.noMatch", { search }) : t("pos.grid.emptyCategory")}
          </p>
        )}
      </div>
      )}
      </div>
      </div>
    </div>
  );
}
