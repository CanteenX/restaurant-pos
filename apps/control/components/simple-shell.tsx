import * as React from "react"

import { cn } from "@/lib/utils"
import { Brand } from "@/components/brand"

// Page frame without navigation: centred (sign-in) or with a top bar (signed
// in). The element tree is identical in both modes, so a screen can switch
// mode without remounting `notice`: it is always the first child of <main>.
// Use it for always-mounted live regions (portal-feedback.tsx).
export function SimpleShell({ product, centered, account, notice, children }: {
  product: string
  centered: boolean
  account?: React.ReactNode
  notice?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className={cn("flex min-h-dvh flex-col bg-background",
      centered && "bg-[radial-gradient(60rem_30rem_at_50%_-10%,color-mix(in_oklab,var(--primary)_9%,transparent),transparent)]")}>
      <header className={cn(centered
        ? "flex justify-center px-4 pt-10 sm:pt-16"
        : "flex h-16 items-center justify-between gap-2 border-b border-border bg-sidebar px-4 sm:px-6")}>
        <Brand product={product} />
        {account}
      </header>
      <main className={cn("m-0 flex w-full max-w-none flex-1 flex-col p-0", centered ? "items-center px-4 py-8 sm:py-10" : "")}>
        <div className={cn("w-full [&>[role=alert]:not(:empty)]:mb-4 [&>[role=status]:not(:empty)]:mb-4",
          centered ? "max-w-md" : "mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8")}>
          {notice}
        </div>
        <div className={cn("w-full", centered ? "flex justify-center" : "mx-auto max-w-7xl px-4 pb-6 sm:px-6 lg:px-8 lg:pb-8")}>
          {children}
        </div>
      </main>
    </div>
  )
}
