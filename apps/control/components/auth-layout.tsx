import * as React from "react"

import { cn } from "@/lib/utils"
import { Brand } from "@/components/brand"

// Centred sign-in layout shared by staff sign-in, 2FA, recovery codes and the
// customer portal. Renders the page's only <main>; `title` is its h1.
export function AuthLayout({ product, title, description, footer, children, wide = false }: {
  product: string
  title: React.ReactNode
  description?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  wide?: boolean
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-background bg-[radial-gradient(60rem_30rem_at_50%_-10%,color-mix(in_oklab,var(--primary)_9%,transparent),transparent)]">
      <header className="flex justify-center px-4 pt-10 sm:pt-16">
        <Brand product={product} />
      </header>
      <main className="m-0 flex w-full max-w-none flex-1 justify-center p-0 px-4 py-8 sm:py-10">
        <div className={cn("w-full", wide ? "max-w-lg" : "max-w-md")}>
          <div className="rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm sm:p-8">
            <div className="mb-6 space-y-1.5">
              <h1 className="m-0 text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
              {description && <p className="m-0 text-sm text-muted-foreground">{description}</p>}
            </div>
            {children}
          </div>
          {footer && <div className="mt-6 text-center text-sm text-muted-foreground">{footer}</div>}
        </div>
      </main>
    </div>
  )
}

// Inline form-level message inside an auth card. `role` keeps the screen's
// existing live-region semantics (tests read main [role=alert]).
export function AuthMessage({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="alert"
      className={cn("m-0 mb-5 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm font-medium text-destructive", className)}>
      {children}
    </p>
  )
}
