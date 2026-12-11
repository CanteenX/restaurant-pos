"use client"

import * as React from "react"

import { ControlButton as Button } from "@nventra/ui/components/button"
import {
  Dialog, ControlDialogContent as DialogContent, DialogDescription, ControlDialogFooter as DialogFooter, DialogHeader, DialogTitle,
} from "@nventra/ui/components/dialog"

// Modal confirmation for destructive or account-changing actions. Controlled:
// the screen keeps its own "which action is pending" state and busy flag.
// Base UI mounts/unmounts the popup (keeping the exit animation) and returns
// focus to the element that had it before opening. While `busy`, Escape,
// outside clicks and both buttons are inert. Pass the exact confirm button
// name existing tests click (e.g. "Confirm suspension").
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, cancelLabel = "Cancel",
  onConfirm, busy = false, destructive = false, finalFocus, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  busy?: boolean
  destructive?: boolean
  // Where focus goes on close. Omit for the default: back to the element that opened the dialog.
  finalFocus?: React.ComponentProps<typeof DialogContent>["finalFocus"]
  children?: React.ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent showCloseButton={false} finalFocus={finalFocus} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
          <Button type="button" variant={destructive ? "destructive-solid" : "default"} disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
