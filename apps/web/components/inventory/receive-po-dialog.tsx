"use client";

import { useState } from "react";
import { toast } from "@/lib/toast";
import { Button } from "@nventra/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui-adapters/dialog";
import { Input } from "@nventra/ui/components/input";
import { Label } from "@nventra/ui/components/label";
import type { IngredientUnit } from "@nventra/types";
import { UnitSelect, usePackSizes } from "@/components/inventory/unit-select";
import { useCreateGoodsReceipt, type PurchaseOrderDetail } from "@/hooks/use-inventory";
import { ApiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n/context";

interface ReceiveRow {
  purchaseOrderItemId: string;
  ingredientId: string;
  name: string;
  unit: IngredientUnit;
  enteredUnit: IngredientUnit;
  remaining: number;
  quantity: string;
  unitCost: string;
  expiryDate: string;
}

export function ReceivePoDialog({ branchId, po }: { branchId: string | null; po: PurchaseOrderDetail }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const outstanding = po.items.filter(
    (item) => Number(item.quantityOrdered) > Number(item.quantityReceived),
  );
  const [rows, setRows] = useState<ReceiveRow[]>(() =>
    outstanding.map((item) => ({
      purchaseOrderItemId: item.id,
      ingredientId: item.ingredientId,
      name: item.ingredient?.name ?? item.ingredientId,
      unit: item.ingredient?.unit ?? "KG",
      enteredUnit: item.ingredient?.unit ?? "KG",
      remaining: Number(item.quantityOrdered) - Number(item.quantityReceived),
      quantity: String(Number(item.quantityOrdered) - Number(item.quantityReceived)),
      unitCost: item.unitCost,
      expiryDate: "",
    })),
  );
  const createGrn = useCreateGoodsReceipt(branchId);

  const updateRow = (index: number, patch: Partial<ReceiveRow>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const activeRows = rows.filter((r) => Number(r.quantity) > 0);
  const canSubmit = activeRows.length > 0 && activeRows.every((r) => Number(r.unitCost) >= 0);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    createGrn.mutate(
      {
        supplierId: po.supplierId,
        purchaseOrderId: po.id,
        items: activeRows.map((r) => ({
          ingredientId: r.ingredientId,
          purchaseOrderItemId: r.purchaseOrderItemId,
          quantity: Number(r.quantity),
          unit: r.enteredUnit !== r.unit ? r.enteredUnit : undefined,
          unitCost: Number(r.unitCost),
          expiryDate: r.expiryDate ? new Date(r.expiryDate) : undefined,
        })),
      },
      {
        onSuccess: () => {
          toast.success(t("inv.receive.done"));
          setOpen(false);
        },
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : t("inv.receive.failed")),
      },
    );
  };

  if (outstanding.length === 0) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm">{t("inv.receive.trigger")}</Button>} />
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("inv.receive.title", { number: po.poNumber })}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("inv.receive.help")}
          </p>
          <div className="flex flex-col gap-4">
            {rows.map((row, index) => (
              <div key={row.purchaseOrderItemId} className="rounded-lg border border-border p-3">
                <div className="mb-2 flex items-center justify-between text-sm font-medium text-foreground">
                  <span>{row.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("inv.receive.outstanding", { remaining: row.remaining, unit: row.unit })}
                  </span>
                </div>
                <ReceiveUnit branchId={branchId} row={row} onChange={(u) => updateRow(index, { enteredUnit: u })} />
                <div className="grid grid-cols-3 gap-2">
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">{t("inv.receive.qtyReceived")}</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.001"
                      value={row.quantity}
                      onChange={(e) => updateRow(index, { quantity: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">{t("inv.col.costPerUnit")}</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.unitCost}
                      onChange={(e) => updateRow(index, { unitCost: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label className="text-xs">{t("inv.receive.expiry")}</Label>
                    <Input
                      type="date"
                      value={row.expiryDate}
                      onChange={(e) => updateRow(index, { expiryDate: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!canSubmit || createGrn.isPending}>
              {createGrn.isPending ? t("inv.recording") : t("inv.receive.record")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReceiveUnit({
  branchId,
  row,
  onChange,
}: {
  branchId: string | null;
  row: ReceiveRow;
  onChange: (unit: IngredientUnit) => void;
}) {
  const packs = usePackSizes(branchId, row.ingredientId);
  return (
    <div className="mb-2 max-w-40">
      <UnitSelect base={row.unit} packs={packs} value={row.enteredUnit} onChange={onChange} quantity={row.quantity} />
    </div>
  );
}
