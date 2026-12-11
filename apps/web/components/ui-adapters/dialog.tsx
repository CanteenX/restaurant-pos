"use client"

import type { ComponentProps } from "react"
import { DialogContent as SharedDialogContent } from "@nventra/ui/components/dialog"
import { useI18n } from "@/lib/i18n/context"

export * from "@nventra/ui/components/dialog"

export function DialogContent(props: ComponentProps<typeof SharedDialogContent>) {
  const { t } = useI18n()
  return <SharedDialogContent closeLabel={t("common.close")} {...props} />
}
