"use client";

import { useState } from "react";
import { Button } from "@nventra/ui/components/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui-adapters/dialog";
import { Input } from "@nventra/ui/components/input";
import { Label } from "@nventra/ui/components/label";
import { StatusNote, useStatusNote } from "@/components/ui/status-note";
import { Textarea } from "@nventra/ui/components/textarea";
import { hasPermission, useCurrentUser } from "@/hooks/use-auth";
import { useResolveGatewayAttempt, useUnresolvedGatewayAttempts } from "@/hooks/use-payment-gateway";
import { ApiError } from "@/lib/api";
import { RESOLUTION_PERMISSION, recordBody, refundedBody } from "@/lib/gateway-resolution";
import type { GatewayAttemptView } from "@/lib/gateway-qr";
import { useI18n } from "@/lib/i18n/context";

type Action = "record" | "refunded";

/**
 * A captured online payment the server could not put on this bill holds the
 * bill until a manager with the explicit online-payment permission records it
 * on the bill or marks it refunded at the provider (#391). Hidden otherwise.
 */
export function GatewayReview({ branchId, orderId }: { branchId: string | null; orderId: string }) {
  const { t, formatCurrency } = useI18n();
  const { data: me } = useCurrentUser();
  const allowed = hasPermission(me?.user, RESOLUTION_PERMISSION);
  const { data: attempts } = useUnresolvedGatewayAttempts(branchId, orderId, allowed);
  const [target, setTarget] = useState<{ attempt: GatewayAttemptView; action: Action } | null>(null);
  const { note, show, clear } = useStatusNote();

  if (!allowed || !attempts?.length) return null;

  return (
    <div className="mb-2 space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-2" data-testid="gateway-review">
      <p className="text-xs font-medium">{t("pos.gatewayReview.title")}</p>
      {attempts.map((a) => (
        <div key={a.id} className="space-y-1 text-xs">
          <p>{t("pos.gatewayReview.expected", { amount: formatCurrency(Number(a.amount)), provider: a.provider })}</p>
          {a.capturedAmount && (
            <p>{t("pos.gatewayReview.providerCaptured", { amount: formatCurrency(Number(a.capturedAmount)) })}</p>
          )}
          {a.settlementError && <p className="text-muted-foreground">{a.settlementError}</p>}
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setTarget({ attempt: a, action: "record" })}>
              {t("pos.gatewayReview.record")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setTarget({ attempt: a, action: "refunded" })}>
              {t("pos.gatewayReview.refunded")}
            </Button>
          </div>
        </div>
      ))}
      <StatusNote note={note} onClear={clear} />
      {target && (
        <ResolveDialog
          branchId={branchId}
          orderId={orderId}
          attempt={target.attempt}
          action={target.action}
          onClose={() => setTarget(null)}
          onDone={(text) => show("success", text)}
        />
      )}
    </div>
  );
}

function ResolveDialog({
  branchId,
  orderId,
  attempt,
  action,
  onClose,
  onDone,
}: {
  branchId: string | null;
  orderId: string;
  attempt: GatewayAttemptView;
  action: Action;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const { t, formatCurrency } = useI18n();
  const resolve = useResolveGatewayAttempt(branchId, orderId);
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const body = action === "record" ? recordBody(reason) : refundedBody({ reason, checked, reference });
  const amount = formatCurrency(Number(attempt.amount));

  const submit = () => {
    if (!body) return;
    setError(null);
    resolve.mutate(
      { id: attempt.id, action, body },
      {
        onSuccess: () => {
          onDone(t(action === "record" ? "pos.gatewayReview.recordedDone" : "pos.gatewayReview.refundedDone"));
          onClose();
        },
        onError: (e) => setError(e instanceof ApiError ? e.message : t("pos.gatewayReview.failed")),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t(action === "record" ? "pos.gatewayReview.recordTitle" : "pos.gatewayReview.refundedTitle")}
          </DialogTitle>
          <DialogDescription>
            {t(action === "record" ? "pos.gatewayReview.recordHelp" : "pos.gatewayReview.refundedHelp", { amount })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="gateway-review-reason">{t("pos.gatewayReview.reason")}</Label>
            <Textarea
              id="gateway-review-reason"
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("pos.gatewayReview.reasonHint")}
            />
          </div>
          {action === "refunded" && (
            <>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="gateway-review-checked"
                  checked={checked}
                  onCheckedChange={(v) => setChecked(v === true)}
                />
                <Label htmlFor="gateway-review-checked">{t("pos.gatewayReview.providerChecked")}</Label>
              </div>
              <div className="space-y-1">
                <Label htmlFor="gateway-review-reference">{t("pos.gatewayReview.reference")}</Label>
                <Input
                  id="gateway-review-reference"
                  value={reference}
                  required
                  minLength={3}
                  maxLength={100}
                  placeholder={t("pos.gatewayReview.referenceHint")}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!body || resolve.isPending} onClick={submit}>
            {t(action === "record" ? "pos.gatewayReview.recordConfirm" : "pos.gatewayReview.refundedConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
