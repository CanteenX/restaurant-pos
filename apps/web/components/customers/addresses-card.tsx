"use client";

import { useI18n } from "@/lib/i18n/context";
import { formatCustomerAddress } from "@nventra/types";
import { MapPin, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@nventra/ui/components/badge";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui-adapters/dialog";
import { Input } from "@nventra/ui/components/input";
import { Label } from "@nventra/ui/components/label";
import { StatusNote, useNoteToast } from "@/components/ui/status-note";
import {
  useAddAddress,
  useDeleteAddress,
  useUpdateAddress,
  type CustomerAddress,
} from "@/hooks/use-customers";
import { ApiError } from "@/lib/api";

const EMPTY = {
  label: "",
  line1: "",
  street: "",
  landmark: "",
  city: "",
  state: "",
  pincode: "",
  instructions: "",
};

export function AddressesCard({
  branchId,
  customerId,
  addresses,
}: {
  branchId: string | null;
  customerId: string;
  addresses: CustomerAddress[];
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<CustomerAddress | "new" | null>(null);
  const update = useUpdateAddress(branchId, customerId);
  const remove = useDeleteAddress(branchId, customerId);
  const { note, clear, toast } = useNoteToast();

  const fail = (err: unknown) =>
    toast.error(err instanceof ApiError ? err.message : t("customers.address.saveFailed"));

  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[18px] font-medium text-foreground">{t("customers.detail.addresses")}</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
          <Plus className="h-3.5 w-3.5" />
          {t("customers.address.add")}
        </Button>
      </div>
      <StatusNote note={note} onClear={clear} />
      {addresses.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">
          {t("customers.address.empty")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {addresses.map((a) => (
            <li key={a.id} className="flex items-start justify-between gap-3 py-3">
              <div className="flex min-w-0 gap-3">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 text-sm">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                    {a.label || t("customers.address.labelFallback")}
                    {a.isDefault && <Badge variant="secondary">{t("customers.address.default")}</Badge>}
                  </p>
                  <p className="[overflow-wrap:anywhere] text-muted-foreground">
                    {formatCustomerAddress(a)}
                    {a.pincode ? ` – ${a.pincode}` : ""}
                  </p>
                  {a.instructions && (
                    <p className="text-xs text-muted-foreground">{t("customers.address.note", { note: a.instructions })}</p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {!a.isDefault && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t("customers.address.makeDefault")}
                    title={t("customers.address.makeDefaultTitle")}
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate({ id: a.id, dto: { isDefault: true } }, { onError: fail })
                    }
                  >
                    <Star className="h-4 w-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={t("customers.address.edit")}
                  onClick={() => setEditing(a)}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-destructive"
                  aria-label={t("customers.address.delete")}
                  disabled={remove.isPending}
                  onClick={() => {
                    if (!confirm(t("customers.address.confirmDelete"))) return;
                    remove.mutate(a.id, {
                      onSuccess: () => toast.success(t("customers.address.deleted")),
                      onError: fail,
                    });
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <AddressDialog
          key={editing === "new" ? "new" : editing.id}
          branchId={branchId}
          customerId={customerId}
          address={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function AddressDialog({
  branchId,
  customerId,
  address,
  onClose,
}: {
  branchId: string | null;
  customerId: string;
  address: CustomerAddress | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const add = useAddAddress(branchId, customerId);
  const update = useUpdateAddress(branchId, customerId);
  const { note, clear, toast } = useNoteToast();
  const [f, setF] = useState(
    address
      ? {
          label: address.label ?? "",
          line1: address.line1,
          street: address.street ?? "",
          landmark: address.landmark ?? "",
          city: address.city ?? "",
          state: address.state ?? "",
          pincode: address.pincode ?? "",
          instructions: address.instructions ?? "",
        }
      : EMPTY,
  );
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.value });
  const pending = add.isPending || update.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // Empty optional fields are omitted so the API's own validation applies.
    const dto = Object.fromEntries(
      Object.entries(f).map(([k, v]) => [k, v.trim()]).filter(([k, v]) => v || k === "line1"),
    ) as typeof EMPTY;
    const opts = {
      // The list behind the dialog shows the saved address; errors stay here.
      onSuccess: onClose,
      onError: (err: unknown) =>
        toast.error(err instanceof ApiError ? err.message : t("customers.address.saveFailed")),
    };
    if (address) update.mutate({ id: address.id, dto }, opts);
    else add.mutate(dto, opts);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{address ? t("customers.address.edit") : t("customers.address.add")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="a-label">{t("customers.address.label")}</Label>
              <Input id="a-label" value={f.label} onChange={set("label")} placeholder={t("customers.address.labelHint")} maxLength={40} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="a-pin">{t("customers.address.pin")}</Label>
              <Input id="a-pin" value={f.pincode} onChange={set("pincode")} inputMode="numeric" />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="a-line1">{t("customers.address.line1")}</Label>
            <Input id="a-line1" value={f.line1} onChange={set("line1")} required maxLength={200} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="a-street">{t("customers.address.street")}</Label>
            <Input id="a-street" value={f.street} onChange={set("street")} maxLength={200} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="a-landmark">{t("customers.address.landmark")}</Label>
            <Input id="a-landmark" value={f.landmark} onChange={set("landmark")} maxLength={200} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="a-city">{t("customers.address.city")}</Label>
              <Input id="a-city" value={f.city} onChange={set("city")} maxLength={100} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="a-state">{t("customers.address.state")}</Label>
              <Input id="a-state" value={f.state} onChange={set("state")} maxLength={100} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="a-notes">{t("customers.address.instructions")}</Label>
            <Input id="a-notes" value={f.instructions} onChange={set("instructions")} maxLength={300} />
          </div>
          <StatusNote note={note} onClear={clear} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={pending || !f.line1.trim()}>
              {pending ? t("customers.address.saving") : t("customers.address.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
