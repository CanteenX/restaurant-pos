"use client";

import { kitchenProgress, type PaymentMethodDto } from "@nventra/types";
import { ArrowLeft, CheckCircle2, ChefHat, Pencil, Printer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { StatusNote, useNoteToast } from "@/components/ui/status-note";
import { Button } from "@nventra/ui/components/button";
import { Input } from "@nventra/ui/components/input";
import { Label } from "@nventra/ui/components/label";
import { QueryError } from "@/components/ui/query-error";
import { PaymentMethodButtons } from "@/components/pos/payment-method-buttons";
import { CustomerPicker } from "@/components/pos/customer-picker";
import { ReceiptEmailField, RECEIPT_EMAIL_PATTERN } from "@/components/pos/receipt-email-field";
import { useReceiptEmailStatus, useResendReceiptEmail } from "@/hooks/use-receipt-email";
import { SplitBillDialog } from "@/components/pos/split-bill-dialog";
import { GatewayUpiQr } from "@/components/pos/gateway-upi-qr";
import { useAvailableGateways, useOpenGatewayAttempt } from "@/hooks/use-payment-gateway";
import { gatewayHold, type GatewayQrPhase } from "@/lib/gateway-qr";
import type { Customer } from "@/hooks/use-customers";
import { lookupGiftCard } from "@/hooks/use-gift-cards";
import { CancelOrderDialog, useCanCancelOrders } from "@/components/orders/cancel-order-dialog";
import { EditBillDialog } from "@/components/orders/edit-bill-dialog";
import { hasPermission, useCurrentUser } from "@/hooks/use-auth";
import { GatewayReview } from "@/components/pos/gateway-review";
import {
  useBillPreview,
  useCheckoutOrder,
  useOrder,
  type BillPreview,
  type CheckoutResult,
  type CreatedOrder,
} from "@/hooks/use-orders";
import { usePrintKot, usePrintOrderUsb, type PrintJobResult } from "@/hooks/use-print";
import { useDisplaySettings } from "@/hooks/use-settings";
import { api, ApiError } from "@/lib/api";
import { discountSummary, parseMoney, planPayment } from "@/lib/bill";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { publishDisplay } from "@/lib/customer-display";
import { playPaymentReceived } from "@/lib/celebrate";
import { buildUpiUri } from "@/lib/upi";
import { QRCodeSVG } from "qrcode.react";
import { canPrintOnDevice } from "@/lib/device-print";
import { openKotPrint, openReceiptPrint } from "@/lib/print";
import { round2 } from "@/lib/pricing-preview";

const METHODS: PaymentMethodDto[] = ["CASH", "CARD", "UPI", "OTHER"];

const KITCHEN_LABEL: Record<string, TranslationKey> = {
  NEW: "pos.kitchen.new",
  ACCEPTED: "pos.kitchen.accepted",
  PREPARING: "pos.kitchen.preparing",
  READY: "pos.kitchen.ready",
  SERVED: "pos.kitchen.served",
};

/** Re-evaluates a value after the user has stopped changing it for `ms`. */
function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

export function CheckoutPanel({
  order: orderSnapshot,
  branchId,
  initialCustomer = null,
  onDone,
}: {
  order: CreatedOrder;
  branchId: string | null;
  initialCustomer?: Customer | null;
  onDone: () => void;
}) {
  // The order passed in is a snapshot from when it was sent; the live copy
  // carries edits (removed lines, new totals), payments already taken, the
  // kitchen's progress, and a cancel/pay by someone else.
  const { t, formatCurrency } = useI18n();
  const { data: live } = useOrder(branchId, orderSnapshot.id);
  const order: CreatedOrder = live
    ? {
        ...orderSnapshot,
        subtotal: live.subtotal,
        taxAmount: live.taxAmount,
        totalAmount: live.totalAmount,
        status: live.status,
      }
    : orderSnapshot;
  const [method, setMethod] = useState<PaymentMethodDto>("CASH");
  const [amountText, setAmountText] = useState("");
  // The cashier enters either a percentage or a fixed cash amount; the server
  // prices both the same way (and enforces the cap and the reason rule).
  const [discountMode, setDiscountMode] = useState<"PERCENT" | "FLAT">("PERCENT");
  const [discountValue, setDiscountValue] = useState("0");
  const [discountReason, setDiscountReason] = useState("");
  const [tipAmount, setTipAmount] = useState("0");
  const [pointsToRedeem, setPointsToRedeem] = useState("0");
  const [giftCardCode, setGiftCardCode] = useState("");
  const [giftCardBalance, setGiftCardBalance] = useState<number | null>(null);
  const [checkingGiftCard, setCheckingGiftCard] = useState(false);
  const [splitCount, setSplitCount] = useState("1");
  const [splitOpen, setSplitOpen] = useState(false);
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer);
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const checkout = useCheckoutOrder(branchId);
  const { note, clear: clearNote, toast } = useNoteToast();
  const canCancelRole = useCanCancelOrders();
  const { data: me } = useCurrentUser();
  const canEditRole = hasPermission(me?.user, "orders.edit");
  const canDiscount = hasPermission(me?.user, "discounts.apply");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const phone = canPrintOnDevice();
  const printUsb = usePrintOrderUsb(branchId);
  const printKot = usePrintKot(branchId);
  const onPrinted = (r: PrintJobResult) =>
    r.unsupportedChars?.length
      ? toast.warning(t("pos.checkout.printSentUnsupported", { chars: r.unsupportedChars.join(" ") }))
      : toast.success(t("pos.checkout.printSent"));
  // First print sends only tickets not yet printed. If they already went out
  // (e.g. a double tap or retry) the server refuses to print a duplicate and we
  // offer an explicit, REPRINT-stamped copy instead.
  const printKotNow = (reprint: boolean) =>
    printKot.mutate(
      { orderId: order.id, reprint },
      {
        onSuccess: (r) => {
          onPrinted(r);
          if (reprint) toast.success(t("pos.checkout.reprintSent"));
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === "ALREADY_PRINTED") {
            toast.info(t("pos.checkout.kotAlreadyPrinted"), {
              action: { label: t("pos.checkout.printReprint"), onClick: () => printKotNow(true) },
            });
            return;
          }
          toast.error(err instanceof Error ? err.message : t("pos.checkout.kitchenPrintFailed"));
        },
      },
    );
  const [completed, setCompleted] = useState<CheckoutResult | null>(null);
  const { data: settings } = useDisplaySettings(branchId);
  const receiptsOn = !!settings?.restaurant.digitalReceiptsEnabled;
  const [receiptEmail, setReceiptEmail] = useState(initialCustomer?.receiptEmail ?? "");
  const [receiptConsent, setReceiptConsent] = useState(!!initialCustomer?.receiptEmail);
  const canResendReceipt = hasPermission(me?.user, "bills.resendReceipt");
  const receiptStatus = useReceiptEmailStatus(completed?.id ?? null, branchId, receiptsOn && !!completed);
  const resendReceipt = useResendReceiptEmail(order.id, branchId);
  const selectCustomer = (c: Customer | null) => {
    setCustomer(c);
    setReceiptEmail(c?.receiptEmail ?? "");
    setReceiptConsent(!!c?.receiptEmail);
  };

  // What the guest has typed in, as numbers. Once a payment has been taken the
  // server locks the figures, so these stop mattering (and are not sent).
  const adjustments = useMemo(
    () => ({
      ...(discountMode === "PERCENT"
        ? { discountPercent: Math.min(Number(discountValue) || 0, 100) }
        : { discountFlat: Number(discountValue) || 0 }),
      tipAmount: Number(tipAmount) || 0,
      loyaltyPointsToRedeem: Math.max(0, Math.floor(Number(pointsToRedeem) || 0)),
      couponCode: appliedCoupon || undefined,
    }),
    [discountMode, discountValue, tipAmount, pointsToRedeem, appliedCoupon],
  );
  const settled = useDebounced(adjustments);
  // Once any payment is on the bill the server fixes its figures and refuses
  // further adjustments, so none are sent from then on.
  const hasPayments = (live?.payments.length ?? 0) > 0;

  // The server prices the bill: this is the single source for the figures on
  // screen, on the printed bill, and at checkout.
  const billQuery = useBillPreview(
    branchId,
    order.id,
    hasPayments ? {} : { ...settled, customerId: customer?.id },
    order.status === "OPEN",
  );
  const bill: BillPreview | undefined = billQuery.data;
  const locked = (bill?.locked ?? false) || hasPayments;
  const repricing = adjustments !== settled || billQuery.isPlaceholderData;

  // A coupon is checked when applied, so the bill above only ever sees a valid
  // code (or none) and never drops the happy-hour discount on an error.
  const applyCoupon = async () => {
    const code = couponInput.trim();
    if (!code) return setAppliedCoupon("");
    try {
      // Validate this code on its own before adopting it.
      await api.post(`/orders/${order.id}/bill-preview?branchId=${branchId}`, { couponCode: code });
      setAppliedCoupon(code);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("pos.checkout.couponFailed"));
    }
  };

  const balance = bill?.balanceDue ?? 0;
  const giftCardApplied = giftCardBalance !== null ? round2(Math.min(giftCardBalance, balance)) : 0;
  const remainingDue = round2(balance - giftCardApplied);
  const entered = parseMoney(amountText);
  const plan = planPayment({ remaining: remainingDue, entered, method });
  const split = Math.max(1, Math.floor(Number(splitCount) || 1));

  const checkGiftCard = async () => {
    if (!giftCardCode) return;
    setCheckingGiftCard(true);
    try {
      const card = await lookupGiftCard(branchId, giftCardCode);
      if (!card) {
        toast.error(t("pos.checkout.giftCardNotFound"));
        setGiftCardBalance(null);
        return;
      }
      setGiftCardBalance(Number(card.balance));
    } finally {
      setCheckingGiftCard(false);
    }
  };

  // What the QR asks the guest to pay: the amount being recorded now.
  const upiAmount = plan.valid ? plan.applied : remainingDue;
  const upiVpa = settings?.restaurant.upiVpa;
  const upiName = settings?.restaurant.upiPayeeName || settings?.restaurant.name;
  // A connected gateway (Razorpay) replaces the static QR with a dynamic one.
  const { data: gateways } = useAvailableGateways();
  const gateway = gateways?.[0] ?? null;
  // The server is the source of truth for an open QR (survives reloads and
  // method switches, and a gateway switched off with a QR open); the mounted
  // QR's own phase covers the moment before.
  const { data: openQr } = useOpenGatewayAttempt(branchId, order.id, remainingDue > 0);
  const openAttempt = openQr?.attempt ?? null;
  const [gatewayPhase, setGatewayPhase] = useState<GatewayQrPhase | null>(null);
  // While a gateway QR can still be paid, any manual payment could collect the
  // bill twice; the server refuses it too unless the cashier overrides.
  const [overrideFor, setOverrideFor] = useState<string | null>(null);
  const hold = gatewayHold({
    gateway,
    localPhase: gatewayPhase,
    serverOpen: openAttempt,
    overridden: overrideFor === order.id,
    method,
  });
  const overrideQr = hold.live && !hold.held;
  const manualUpiHeld = hold.held;
  const upiUri =
    method !== "UPI" || gateway || !upiVpa || !(upiAmount > 0)
      ? null
      : buildUpiUri({
          vpa: upiVpa,
          name: upiName,
          amount: upiAmount,
          note: t("pos.checkout.upiNote", { ref: order.id.slice(-6).toUpperCase() }),
          ref: order.id,
        });

  // Mirror the QR to the customer-facing screen while UPI is selected, and
  // clear it again if the cashier switches method.
  useEffect(() => {
    if (completed) return;
    if (upiUri) {
      publishDisplay({ kind: "upi", total: upiAmount, uri: upiUri, payee: upiName || "" });
    }
  }, [upiUri, upiAmount, upiName, completed]);

  // One id per distinct attempt: a retry after a dropped connection (same
  // payload) reuses it, so the server records the payment once.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const requestIdFor = (payload: unknown) => {
    const key = JSON.stringify(payload);
    if (attempt.current?.key !== key) {
      attempt.current = { key, id: crypto.randomUUID() };
    }
    return attempt.current.id;
  };

  // Digital receipt: the address goes with the payment only when the guest
  // agreed; unticking a saved consent withdraws it.
  const receiptAddress = receiptEmail.trim();
  const receiptEmailBad = receiptsOn && receiptConsent && receiptAddress !== "" && !RECEIPT_EMAIL_PATTERN.test(receiptAddress);
  const receiptDto: { receiptEmail?: string; receiptEmailConsent?: boolean } = !receiptsOn
    ? {}
    : receiptConsent && receiptAddress !== "" && !receiptEmailBad
      ? { receiptEmail: receiptAddress, receiptEmailConsent: true }
      : customer?.receiptEmail && !receiptConsent
        ? { receiptEmailConsent: false }
        : {};

  const handleCheckout = () => {
    if (!bill || repricing || manualUpiHeld || receiptEmailBad) return;
    const payments =
      plan.applied > 0
        ? [
            {
              method,
              amount: plan.applied,
              ...(plan.tendered ? { tendered: plan.tendered } : {}),
            },
          ]
        : [];
    const dto = {
      customerId: customer?.id,
      ...(locked ? {} : settled),
      ...(!locked && Number(discountValue) > 0 && discountReason.trim()
        ? { discountReason: discountReason.trim() }
        : {}),
      giftCardCode: giftCardBalance !== null ? giftCardCode : undefined,
      payments,
      allowPartial: plan.partial || undefined,
      ...(overrideQr ? { overrideOpenGatewayQr: true } : {}),
      ...receiptDto,
    };
    checkout.mutate(
      { orderId: order.id, dto: { ...dto, requestId: requestIdFor(dto) } },
      {
        onSuccess: (result) => {
          attempt.current = null;
          setAmountText("");
          if (result.settlement.fullyPaid) {
            setCompleted(result);
            publishDisplay({ kind: "paid", total: Number(result.totalAmount), method });
            playPaymentReceived(formatCurrency(result.totalAmount));
            toast.success(t("pos.checkout.paymentRecorded"));
          } else {
            toast.success(
              t("pos.checkout.partRecorded", {
                paid: formatCurrency(result.settlement.amountPaid),
                due: formatCurrency(result.settlement.balanceDue),
              }),
            );
          }
        },
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : t("pos.checkout.failed")),
      },
    );
  };

  const printBill = () => branchId && openReceiptPrint(order.id, branchId, locked ? {} : settled);
  const printBillThermal = () =>
    printUsb.mutate(
      { orderId: order.id, adjustments: locked ? {} : settled },
      {
        onSuccess: onPrinted,
        onError: (err) =>
          toast.error(err instanceof Error ? err.message : t("pos.checkout.thermalPrintFailed")),
      },
    );

  if (completed) {
    const { settlement } = completed;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <StatusNote note={note} onClear={clearNote} className="w-full text-left" />
        <CheckCircle2 className="h-10 w-10 text-success" />
        <p className="text-lg font-semibold text-foreground">
          {t("pos.checkout.orderPaid", { number: order.orderNumber })}
        </p>
        <p className="text-2xl font-semibold tabular-nums text-foreground">
          {formatCurrency(completed.totalAmount)}
        </p>
        {settlement.changeDue > 0 && (
          <p className="rounded-lg bg-success/10 px-4 py-2 text-lg font-semibold tabular-nums text-success">
            {t("pos.checkout.changeDue", { amount: formatCurrency(settlement.changeDue) })}
          </p>
        )}
        {Number(completed.loyaltyDiscountAmount) > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("pos.checkout.pointsRedeemed", { count: completed.loyaltyPointsRedeemed })}
          </p>
        )}
        {receiptsOn && receiptStatus.data?.hasEmail && (
          <div className="flex flex-col items-center gap-1 text-xs text-muted-foreground" data-testid="receipt-email-status">
            <p>
              {receiptStatus.data.status === "SENT"
                ? t("pos.checkout.receiptEmail.sentTo", { email: receiptStatus.data.maskedEmail ?? "" })
                : t("pos.checkout.receiptEmail.notSent", { email: receiptStatus.data.maskedEmail ?? "" })}
            </p>
            {canResendReceipt && (
              <Button
                variant="outline"
                className="h-11"
                disabled={resendReceipt.isPending}
                onClick={() =>
                  resendReceipt.mutate(undefined, {
                    onSuccess: () => toast.success(t("pos.checkout.receiptEmail.resent")),
                    onError: (err) =>
                      toast.error(err instanceof ApiError ? err.message : t("pos.checkout.receiptEmail.resendFailed")),
                  })
                }
              >
                {t("pos.checkout.receiptEmail.resend")}
              </Button>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="outline"
            className="h-11"
            onClick={() => branchId && openReceiptPrint(completed.id, branchId)}
          >
            {phone ? t("pos.checkout.printReceiptPhone") : t("pos.checkout.printReceiptBrowser")}
          </Button>
          <Button
            variant="outline"
            className="h-11"
            disabled={printUsb.isPending}
            onClick={() =>
              printUsb.mutate({ orderId: completed.id, drawer: completed.payments?.some((p) => p.method === "CASH") }, {
                onSuccess: onPrinted,
                onError: (err) =>
                  toast.error(err instanceof Error ? err.message : t("pos.checkout.thermalPrintFailed")),
              })
            }
          >
            {printUsb.isPending ? t("pos.checkout.printing") : phone ? t("pos.checkout.receiptBluetooth") : t("pos.checkout.receiptThermal")}
          </Button>
          <Button className="h-11" onClick={onDone}>{t("pos.checkout.newOrder")}</Button>
        </div>
      </div>
    );
  }

  // Someone else (another terminal) already closed this bill.
  if (order.status === "CANCELLED" || (order.status === "PAID" && !completed)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <StatusNote note={note} onClear={clearNote} className="w-full text-left" />
        <p className="text-sm font-medium text-foreground">
          {order.status === "CANCELLED"
            ? t("pos.checkout.orderCancelled", { number: order.orderNumber })
            : t("pos.checkout.orderAlreadyPaid", { number: order.orderNumber })}
        </p>
        <p className="text-xs text-muted-foreground">
          {order.status === "CANCELLED"
            ? t("pos.checkout.cancelledDetail")
            : t("pos.checkout.nothingToDo")}
        </p>
        <Button className="h-11" onClick={onDone}>{t("common.done")}</Button>
      </div>
    );
  }

  const kitchen = live ? kitchenProgress(live.kots.map((k) => k.status)) : null;
  const paidSoFar = live?.payments ?? [];
  const partialLabel = t("pos.checkout.partialLabel", { amount: formatCurrency(plan.applied) });

  return (
    <div className="flex h-full flex-col gap-5 overflow-y-auto">
      <StatusNote note={note} onClear={clearNote} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 shrink-0 text-muted-foreground"
          onClick={onDone}
        >
          <ArrowLeft className="h-4 w-4" />
          {t("common.back")}
        </Button>
        <div className="flex flex-wrap justify-end gap-2">
          {canEditRole && !locked && (
            <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4" />
              {t("pos.checkout.editBill")}
            </Button>
          )}
          {canCancelRole && !locked && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => setCancelOpen(true)}
            >
              {t("pos.checkout.cancelOrder")}
            </Button>
          )}
        </div>
        <CancelOrderDialog
          branchId={branchId}
          orderId={order.id}
          orderNumber={order.orderNumber}
          open={cancelOpen}
          onOpenChange={setCancelOpen}
        />
        <EditBillDialog branchId={branchId} orderId={order.id} open={editOpen} onOpenChange={setEditOpen} />
      </div>

      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">{t("pos.checkout.sentToKitchen", { number: order.orderNumber })}</p>
            {kitchen && (
              <p className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ChefHat className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                {KITCHEN_LABEL[kitchen] ? t(KITCHEN_LABEL[kitchen]) : kitchen}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => branchId && openKotPrint(order.id, branchId)}
          >
            <Printer className="h-4 w-4" />
            {phone ? t("pos.checkout.kotPhone") : t("pos.checkout.kotBrowser")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={printKot.isPending}
            onClick={() => printKotNow(false)}
          >
            <Printer className="h-4 w-4" />
            {printKot.isPending ? t("pos.checkout.printing") : phone ? t("pos.checkout.kotBluetooth") : t("pos.checkout.kotThermal")}
          </Button>
          </div>
        </div>
        {!locked && (
          <p className="mt-2 rounded-lg bg-secondary/60 px-3 py-2 text-xs text-muted-foreground">
            {t("pos.checkout.noNeedToPay", { back: t("common.back") })}
          </p>
        )}
      </div>

      {paidSoFar.length > 0 && (
        <div className="rounded-xl border border-border px-3 py-2">
          <p className="text-xs font-medium text-muted-foreground">{t("pos.checkout.paymentsSoFar")}</p>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm">
            {paidSoFar.map((p) => (
              <li key={p.id} className="flex justify-between tabular-nums">
                <span>{p.method}</span>
                <span>{formatCurrency(p.amount)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("pos.checkout.lockedNote")}
          </p>
        </div>
      )}

      <CustomerPicker branchId={branchId} customer={customer} onSelect={selectCustomer} />

      {receiptsOn && (
        <ReceiptEmailField
          email={receiptEmail}
          consent={receiptConsent}
          onEmail={setReceiptEmail}
          onConsent={setReceiptConsent}
        />
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="discount">{t("pos.checkout.discount")}</Label>
            <div role="group" aria-label={t("pos.checkout.discountType")} className="flex overflow-hidden rounded-lg border border-border text-xs">
              {(["PERCENT", "FLAT"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={discountMode === m}
                  disabled={locked || !canDiscount}
                  onClick={() => {
                    setDiscountMode(m);
                    setDiscountValue("0");
                  }}
                  className={cn(
                    "min-h-8 px-2.5 font-medium transition-colors disabled:opacity-50",
                    discountMode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-secondary",
                  )}
                >
                  {m === "PERCENT" ? "%" : t("pos.checkout.discountFlat")}
                </button>
              ))}
            </div>
          </div>
          <Input
            id="discount"
            type="number"
            min="0"
            max={discountMode === "PERCENT" ? 100 : undefined}
            inputMode="decimal"
            className="h-11"
            value={discountValue}
            disabled={locked || !canDiscount}
            onChange={(e) => setDiscountValue(e.target.value)}
          />
          {canDiscount && !locked && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("pos.checkout.discountPresets")}>
              {(discountMode === "PERCENT" ? [5, 10, 15, 20] : [10, 20, 50, 100]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setDiscountValue(String(v))}
                  className="min-h-8 rounded-full border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-secondary"
                >
                  {discountMode === "PERCENT" ? `${v}%` : `₹${v}`}
                </button>
              ))}
            </div>
          )}
          {!canDiscount && (
            <p className="text-[11px] text-muted-foreground">{t("pos.checkout.noDiscountRole")}</p>
          )}
          {canDiscount && !locked && Number(discountValue) > 0 && (
            <Input
              aria-label={t("pos.checkout.discountReason")}
              placeholder={t("pos.checkout.discountReasonPlaceholder")}
              maxLength={200}
              className="h-9 text-sm"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
            />
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="tip">{t("pos.checkout.tip")}</Label>
          <Input
            id="tip"
            type="number"
            min="0"
            className="h-11"
            value={tipAmount}
            disabled={locked}
            onChange={(e) => setTipAmount(e.target.value)}
          />
        </div>
      </div>

      {customer && customer.loyaltyPoints > 0 && !locked && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="points">{t("pos.checkout.redeemPoints")}</Label>
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline"
              onClick={() =>
                setPointsToRedeem(String(Math.min(customer.loyaltyPoints, Math.floor(bill?.totalDue ?? 0))))
              }
            >
              {t("pos.checkout.maxPoints", { count: customer.loyaltyPoints })}
            </button>
          </div>
          <Input
            id="points"
            type="number"
            min="0"
            max={customer.loyaltyPoints}
            className="h-11"
            value={pointsToRedeem}
            onChange={(e) => setPointsToRedeem(e.target.value)}
          />
        </div>
      )}

      {canDiscount && !locked && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="coupon">{t("pos.checkout.couponLabel")}</Label>
          <div className="flex gap-2">
            <Input
              id="coupon"
              className="h-11"
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value)}
              placeholder={t("pos.checkout.couponPlaceholder")}
            />
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={!couponInput.trim() && !appliedCoupon}
              onClick={applyCoupon}
            >
              {t("pos.checkout.apply")}
            </Button>
          </div>
        </div>
      )}

      {!locked && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="gift-card">{t("pos.checkout.giftCardLabel")}</Label>
          <div className="flex gap-2">
            <Input
              id="gift-card"
              className="h-11"
              value={giftCardCode}
              onChange={(e) => {
                setGiftCardCode(e.target.value);
                setGiftCardBalance(null);
              }}
              placeholder={t("pos.checkout.giftCardPlaceholder")}
            />
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={!giftCardCode || checkingGiftCard}
              onClick={checkGiftCard}
            >
              {checkingGiftCard ? "…" : t("pos.checkout.check")}
            </Button>
          </div>
          {giftCardBalance !== null && (
            <p className="text-xs text-success">
              {t("pos.checkout.giftCardBalance", { balance: formatCurrency(giftCardBalance), applied: formatCurrency(giftCardApplied) })}
            </p>
          )}
        </div>
      )}

      {billQuery.isError && !bill ? (
        <QueryError
          error={billQuery.error}
          what={t("pos.checkout.theBill")}
          onRetry={() => void billQuery.refetch()}
          retrying={billQuery.isFetching}
        />
      ) : (
        <>
          {remainingDue > 0 && (
            <div className="flex flex-col gap-2">
              <Label>{t("pos.checkout.paymentMethod")}</Label>
              <PaymentMethodButtons methods={METHODS} value={method} onChange={setMethod} />
            </div>
          )}

          {remainingDue > 0 && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="amount">{method === "CASH" ? t("pos.checkout.cashReceived") : t("pos.checkout.amountNow")}</Label>
              <Input
                id="amount"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className="h-12 text-lg tabular-nums"
                value={amountText}
                placeholder={String(remainingDue)}
                onChange={(e) => setAmountText(e.target.value)}
              />
              {plan.valid && plan.change > 0 && (
                <p className="rounded-lg bg-success/10 px-3 py-2 text-base font-semibold tabular-nums text-success" role="status">
                  {t("pos.checkout.changeDue", { amount: formatCurrency(plan.change) })}
                </p>
              )}
              {plan.valid && plan.partial && (
                <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning" role="status">
                  {t("pos.checkout.partPayment", { amount: formatCurrency(plan.balanceAfter) })}
                </p>
              )}
              {plan.clamped && (
                <p className="text-xs text-muted-foreground" role="status">
                  {t("pos.checkout.clamped", { method, amount: formatCurrency(remainingDue) })}
                </p>
              )}
            </div>
          )}

          {method === "UPI" && remainingDue > 0 && !(manualUpiHeld && !gateway) && (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-white p-4">
              {gateway && (
                <GatewayUpiQr
                  gateway={gateway}
                  branchId={branchId}
                  orderId={order.id}
                  amount={upiAmount}
                  isPartial={upiAmount < remainingDue}
                  resume={openAttempt}
                  onPhaseChange={setGatewayPhase}
                />
              )}
              {!gateway && upiUri && (
                <>
                  <QRCodeSVG value={upiUri} size={176} level="M" marginSize={1} />
                  <p className="text-xs font-medium text-[#17251d]">
                    {t("pos.checkout.upiScan", { amount: formatCurrency(upiAmount) })}
                  </p>
                  <p className="text-[11px] text-neutral-500">{t("pos.checkout.upiOnDisplay")}</p>
                </>
              )}
              {!gateway && !upiUri && (
                <p className="text-center text-xs text-neutral-600">
                  {t("pos.checkout.noUpiBefore")} <Link href="/settings" className="font-medium underline">{t("pos.checkout.noUpiLink")}</Link> {t("pos.checkout.noUpiAfter")}
                </p>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
            <Label htmlFor="split" className="text-xs text-muted-foreground">
              {t("pos.checkout.splitBetween")}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="split"
                type="number"
                min="1"
                value={splitCount}
                onChange={(e) => setSplitCount(e.target.value)}
                className="h-8 w-16 text-center"
              />
              <span className="text-xs text-muted-foreground">{t("pos.checkout.guests")}</span>
            </div>
          </div>
          {bill && (live?.items.length ?? 0) > 0 && (
            <>
              <Button type="button" variant="outline" className="h-10" onClick={() => setSplitOpen(true)}>
                {t("pos.checkout.splitByGuest")}
              </Button>
              <SplitBillDialog
                open={splitOpen}
                onOpenChange={setSplitOpen}
                lines={(live?.items ?? []).map((i) => ({
                  id: i.id,
                  name: i.nameSnapshot,
                  quantity: i.quantity,
                  total: Number(i.lineTotal),
                }))}
                bill={{ subtotal: bill.subtotal, taxAmount: bill.taxAmount, totalDue: bill.totalDue }}
                balanceDue={remainingDue}
                onPickAmount={(amt) => setAmountText(String(amt))}
              />
            </>
          )}
          {split > 1 && bill && (
            <p className="-mt-2 text-center text-xs text-muted-foreground">
              {t("pos.checkout.splitHint", { amount: formatCurrency(round2(balance / split)) })}
            </p>
          )}
        </>
      )}

      <div className="mt-auto flex flex-col gap-3 border-t border-border pt-4">
        <BillSummary bill={bill} giftCardApplied={giftCardApplied} pending={repricing || billQuery.isFetching} />

        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={!bill}
            onClick={printBill}
            title={t("pos.checkout.printBillTitle")}
          >
            <Printer className="h-4 w-4" />
            {phone ? t("pos.checkout.printReceiptPhone") : t("pos.checkout.printBill")}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={!bill || printUsb.isPending}
            onClick={printBillThermal}
            title={t("pos.checkout.printBillThermalTitle")}
          >
            <Printer className="h-4 w-4" />
            {printUsb.isPending ? t("pos.checkout.printing") : phone ? t("pos.checkout.printBillBluetooth") : t("pos.checkout.printBillThermal")}
          </Button>
        </div>

      </div>

      {/* Pinned to the bottom of the scrolling panel on phones, so billing is always one tap away. */}
      <div className="sticky bottom-0 z-10 -mx-1 bg-card px-1 pb-1 pt-2 max-lg:border-t max-lg:border-border max-lg:shadow-[0_-8px_12px_-10px_rgba(0,0,0,0.25)]">
        <GatewayReview branchId={branchId} orderId={order.id} />
        {hold.live && (
          <div className="mb-2 flex flex-col items-center gap-1 text-center" data-testid="gateway-qr-hold">
            <p id="manual-upi-held" className="text-xs text-muted-foreground" role="status">
              {overrideQr ? t("pos.gatewayQr.overrideOn") : t("pos.gatewayQr.manualHeld", { gateway: hold.gatewayName ?? "" })}
            </p>
            {hold.showOverride && (
              <Button variant="outline" size="sm" onClick={() => setOverrideFor(order.id)}>
                {t("pos.gatewayQr.override")}
              </Button>
            )}
          </div>
        )}
        <Button
          className="h-12 w-full text-base"
          disabled={checkout.isPending || !bill || repricing || !plan.valid || manualUpiHeld}
          onClick={handleCheckout}
          aria-describedby={manualUpiHeld ? "manual-upi-held" : undefined}
        >
          {checkout.isPending
            ? t("pos.checkout.processing")
            : plan.partial
              ? partialLabel
              : plan.change > 0
                ? t("pos.checkout.completeChange", { amount: formatCurrency(plan.change) })
                : bill
                  ? t("pos.checkout.completeAmount", { amount: formatCurrency(bill.totalDue) })
                  : t("pos.checkout.complete")}
        </Button>
      </div>
    </div>
  );
}

// The settlement summary: every figure on the printed bill, in the same order.
function BillSummary({
  bill,
  giftCardApplied,
  pending,
}: {
  bill: BillPreview | undefined;
  giftCardApplied: number;
  pending: boolean;
}) {
  const { t, formatCurrency } = useI18n();
  if (!bill) {
    return <p className="text-sm text-muted-foreground">{t("pos.checkout.pricing")}</p>;
  }
  const source = bill.couponCode
    ? t("pos.checkout.sourceCoupon", { code: bill.couponCode })
    : bill.promotionName
      ? bill.promotionName
      : bill.discountType === "FIXED"
        ? t("pos.checkout.sourceFlat")
        : null;
  return (
    <div className={pending ? "opacity-70" : undefined} aria-busy={pending}>
      <dl className="flex flex-col gap-1 text-sm">
        <Row label={t("pos.checkout.subtotal")} value={formatCurrency(bill.subtotal)} />
        {bill.discountAmount > 0 && (
          <Row
            label={`${t("pos.checkout.discount")}${source ? ` (${source})` : ""}`}
            value={`− ${discountSummary(bill.discountPercent, bill.discountAmount, formatCurrency)}`}
            accent
          />
        )}
        <Row label={t("pos.checkout.taxIncluded")} value={formatCurrency(bill.taxAmount)} muted />
        {bill.loyaltyDiscountAmount > 0 && (
          <Row
            label={t("pos.checkout.loyalty", { points: bill.loyaltyPointsRedeemed })}
            value={`− ${formatCurrency(bill.loyaltyDiscountAmount)}`}
            accent
          />
        )}
        {bill.tipAmount > 0 && <Row label={t("pos.checkout.tip")} value={formatCurrency(bill.tipAmount)} />}
        {bill.deliveryFee > 0 && <Row label={t("pos.checkout.deliveryFee")} value={formatCurrency(bill.deliveryFee)} />}
      </dl>
      <div className="mt-2 flex items-center justify-between border-t border-border pt-2">
        <span className="text-sm font-medium text-foreground">{t("pos.checkout.totalDue")}</span>
        <span className="text-lg font-semibold tabular-nums text-foreground">{formatCurrency(bill.totalDue)}</span>
      </div>
      {bill.amountPaid > 0 && (
        <dl className="mt-1 flex flex-col gap-1 text-sm">
          <Row label={t("pos.checkout.paidSoFar")} value={formatCurrency(bill.amountPaid)} />
        </dl>
      )}
      {giftCardApplied > 0 && <Row label={t("pos.checkout.giftCard")} value={`− ${formatCurrency(giftCardApplied)}`} accent />}
      <div className="mt-1 flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{t("pos.checkout.balanceDue")}</span>
        <span className="text-base font-semibold tabular-nums text-foreground">
          {formatCurrency(Math.max(round2(bill.balanceDue - giftCardApplied), 0))}
        </span>
      </div>
    </div>
  );
}

function Row({ label, value, accent, muted }: { label: string; value: string; accent?: boolean; muted?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className={muted ? "text-xs text-muted-foreground" : "text-muted-foreground"}>{label}</dt>
      <dd className={`tabular-nums ${accent ? "text-success" : muted ? "text-xs text-muted-foreground" : "text-foreground"}`}>
        {value}
      </dd>
    </div>
  );
}
