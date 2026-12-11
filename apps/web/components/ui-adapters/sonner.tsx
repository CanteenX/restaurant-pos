"use client"

import type { CSSProperties } from "react"
import { useTheme } from "next-themes"
import { Toaster as SharedToaster, type ToasterProps } from "@nventra/ui/components/sonner"
import { useI18n } from "@/lib/i18n/context"

export function Toaster(props: ToasterProps) {
  const { theme = "system" } = useTheme()
  const { t } = useI18n()
  return (
    <SharedToaster
      containerAriaLabel={t("toast.notifications")}
      theme={theme as ToasterProps["theme"]}
      style={{
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--border-radius": "var(--radius)",
      } as CSSProperties}
      toastOptions={{ classNames: { toast: "cn-toast" } }}
      {...props}
    />
  )
}
