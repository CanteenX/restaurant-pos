import * as React from "react"

import { cn } from "@/lib/utils"

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral"

const tones: Record<StatusTone, string> = {
  success: "border-success/25 bg-success/10 text-success-foreground",
  warning: "border-warning/30 bg-warning/10 text-warning-foreground",
  danger: "border-destructive/25 bg-destructive/10 text-destructive-foreground",
  info: "border-info/25 bg-info/10 text-info-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
}

// A small coloured pill for a record's state. The text stays exactly as before
// (tests match it with { exact: true }); colour is never the only signal.
export function StatusBadge({ tone = "neutral", className, children }: {
  tone?: StatusTone
  className?: string
  children: React.ReactNode
}) {
  return (
    <span data-slot="status-badge" data-tone={tone}
      className={cn("inline-flex h-5 w-fit shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap", tones[tone], className)}>
      {children}
    </span>
  )
}
