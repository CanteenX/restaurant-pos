"use client";

import { useI18n } from "@/lib/i18n/context";
import { Users } from "lucide-react";
import { useState } from "react";
import { Button } from "@nventra/ui/components/button";
import { Card } from "@nventra/ui/components/card";
import { Input } from "@nventra/ui/components/input";
import { Skeleton } from "@nventra/ui/components/skeleton";
import { useApplyReferralCode, useCustomerReferrals } from "@/hooks/use-customers";
import { ApiError } from "@/lib/api";
import { isPlausibleReferralCode, normalizeReferralCode } from "@/lib/referrals";
import { toast } from "@/lib/toast";

export function ReferralCard({ branchId, customerId }: { branchId: string | null; customerId: string }) {
  const { t } = useI18n();
  const { data, isLoading, isError } = useCustomerReferrals(branchId, customerId);
  const apply = useApplyReferralCode(branchId);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (isLoading) return <Skeleton className="h-32 rounded-2xl" />;
  if (isError || !data) return null;

  const statusLabel = (status: string) => {
    if (status === "PENDING") return t("customers.referral.pending");
    if (status === "REWARDED") return t("customers.referral.rewarded");
    return status;
  };

  const onApply = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isPlausibleReferralCode(code)) {
      setError(t("customers.referral.invalid"));
      return;
    }
    apply.mutate(
      { customerId, code: normalizeReferralCode(code) },
      {
        onSuccess: (r) => {
          toast.success(r.referrerName ? t("customers.referral.from", { name: r.referrerName }) : t("customers.referral.applied"));
          setCode("");
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : t("customers.referral.applyFailed")),
      },
    );
  };

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="referral-card">
      <div className="flex items-center gap-2">
        <Users className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="text-[18px] font-medium text-foreground">{t("customers.detail.referral")}</h2>
      </div>
      {data.usedCode ? (
        <p className="text-sm text-foreground" data-testid="referral-used">
          {t("customers.referral.withCode", {
            name: data.usedCode.referrer.name ?? t("customers.referral.unnamed"),
            code: data.usedCode.code,
          })} · {statusLabel(data.usedCode.status)}
        </p>
      ) : (
        <form onSubmit={onApply} className="flex flex-col gap-2">
          <label htmlFor="referral-code" className="text-xs text-muted-foreground">
            {t("customers.referral.haveCode")}
          </label>
          <div className="flex gap-2">
            <Input
              id="referral-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="font-mono uppercase"
            />
            <Button type="submit" size="sm" disabled={apply.isPending}>
              {apply.isPending ? t("customers.referral.applying") : t("customers.referral.apply")}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-xs text-destructive" data-testid="referral-error">
              {error}
            </p>
          )}
        </form>
      )}
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t("customers.referral.customers")}
        </p>
        {data.made.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">{t("customers.referral.none")}</p>
        ) : (
          <ul className="mt-1 flex flex-col divide-y divide-border" data-testid="referral-list">
            {data.made.map((r) => (
              <li key={r.id} className="flex items-center justify-between py-2 text-sm">
                <span>{r.referred.name ?? t("customers.referral.unnamed")}</span>
                <span className="text-xs text-muted-foreground">{statusLabel(r.status)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
