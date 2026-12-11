"use client";

import { useI18n } from "@/lib/i18n/context";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { Button } from "@nventra/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui-adapters/dialog";
import { Input } from "@nventra/ui/components/input";
import { Label } from "@nventra/ui/components/label";
import { useRestoreBackup, type BackupEntry } from "@/hooks/use-backups";
import { ApiError } from "@/lib/api";

const CONFIRM_WORD = "RESTORE";

// Mounted only while a specific backup is targeted for restore (see
// BackupPage) — conditional mount, not an open-prop + reset-effect, so the
// typed confirmation text always starts empty on a fresh open, same
// pattern as CreateRoleDialog/EditRoleDialog. Mirrors zulivio's actual
// type-"RESTORE"-to-confirm interaction (~/zulivio/apps/web/src/app/(app)/
// settings/page.tsx) rather than reinventing the confirmation UX.
export function RestoreBackupDialog({
  backup,
  onClose,
}: {
  backup: BackupEntry;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [confirmText, setConfirmText] = useState("");
  const restoreBackup = useRestoreBackup();

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (confirmText !== CONFIRM_WORD) return;
    restoreBackup.mutate(
      { id: backup.id, dto: { confirm: CONFIRM_WORD } },
      {
        onSuccess: () => {
          toast.success(t("settings.restore.done"));
          onClose();
        },
        onError: (err) =>
          toast.error(err instanceof ApiError ? err.message : t("settings.restore.failed")),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("settings.restore.title")}</DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            <p>
              {t("settings.restore.warning", { date: new Date(backup.createdAt).toLocaleString() })}
            </p>
            <p>
              {(() => {
                const [before, after] = t("settings.restore.typeToConfirm", { word: "\u0000" }).split("\u0000");
                return (
                  <>
                    {before}
                    <code className="rounded bg-background/50 px-1 font-mono">{CONFIRM_WORD}</code>
                    {after}
                  </>
                );
              })()}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="restore-confirm">{t("settings.restore.confirmation")}</Label>
            <Input
              id="restore-confirm"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={CONFIRM_WORD}
              autoFocus
              autoComplete="off"
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={restoreBackup.isPending}
            >
              {t("settings.restore.cancel")}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={confirmText !== CONFIRM_WORD || restoreBackup.isPending}
            >
              {restoreBackup.isPending ? t("settings.restore.restoring") : t("settings.restore.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
