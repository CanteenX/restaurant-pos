"use client"

import type { ComponentProps } from "react"
import { PasswordInput as SharedPasswordInput } from "@nventra/ui/components/password-input"
import { useI18n } from "@/lib/i18n/context"

export function PasswordInput(props: ComponentProps<typeof SharedPasswordInput>) {
  const { t } = useI18n()
  return <SharedPasswordInput showLabel={t("auth.password.show")} hideLabel={t("auth.password.hide")} {...props} />
}
