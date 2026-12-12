"use client";

import { Gift, Pencil, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { AddCustomerDialog } from "@/components/customers/add-customer-dialog";
import { EditCustomerDialog } from "@/components/customers/edit-customer-dialog";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Input } from "@nventra/ui/components/input";
import { Skeleton } from "@nventra/ui/components/skeleton";
import { useBranch } from "@/hooks/use-branch";
import { useCustomers, useDeleteCustomer, type Customer } from "@/hooks/use-customers";
import { ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n/context";

export default function CustomersPage() {
  const { t } = useI18n();
  const { branchId } = useBranch();
  const [search, setSearch] = useState("");
  const { data: customers, isLoading } = useCustomers(branchId, search || undefined);
  const deleteCustomer = useDeleteCustomer(branchId);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);

  const onDelete = (e: React.MouseEvent, customer: Customer) => {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(t("customers.deleteConfirm", { name: customer.name ?? t("customers.thisCustomer") }))) return;
    deleteCustomer.mutate(customer.id, {
      onSuccess: () => toast.success(t("customers.deleted", { name: customer.name ?? t("customers.customer") })),
      onError: (err) =>
        toast.error(err instanceof ApiError ? err.message : t("customers.deleteFailed")),
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-foreground">{t("customers.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("customers.subtitle")}</p>
        </div>
        <AddCustomerDialog branchId={branchId} />
      </div>

      <Input
        placeholder={t("customers.searchPlaceholder")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="max-w-sm"
      />

      <Card className="flex flex-col divide-y divide-border p-2">
        {isLoading ? (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-lg" />
            ))}
          </div>
        ) : customers && customers.length > 0 ? (
          customers.map((c) => (
            <Link
              key={c.id}
              href={`/customers/${c.id}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-secondary"
            >
              <div className="flex min-w-0 flex-[1_1_12rem] flex-col">
                <span className="text-sm font-medium text-foreground">
                  {c.name ?? t("customers.unnamed")}
                </span>
                <span className="text-xs text-muted-foreground wrap-anywhere">
                  {[c.phone, c.email].filter(Boolean).join(" · ") || t("customers.noContact")}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1 whitespace-nowrap">
                  <Star className="h-3.5 w-3.5" />
                  {t("pos.customerPts", { count: c.loyaltyPoints })}
                </span>
                {Number(c.walletBalance) > 0 && (
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <Gift className="h-3.5 w-3.5" />₹{c.walletBalance}
                  </span>
                )}
                <div className="flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-primary"
                    title={t("customers.edit")}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setEditingCustomer(c);
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    title={t("customers.delete")}
                    onClick={(e) => onDelete(e, c)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </Link>
          ))
        ) : (
          <div className="flex flex-col items-center gap-2 py-16 text-center">
            <p className="text-sm font-medium text-foreground">{t("customers.empty.title")}</p>
            <p className="text-sm text-muted-foreground">
              {t("customers.empty.hint")}
            </p>
          </div>
        )}
      </Card>

      {editingCustomer && (
        <EditCustomerDialog
          branchId={branchId}
          customer={editingCustomer}
          onClose={() => setEditingCustomer(null)}
        />
      )}
    </div>
  );
}
