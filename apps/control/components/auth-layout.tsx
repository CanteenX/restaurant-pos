import * as React from "react"

import { cn } from "@/lib/utils"
import { SimpleShell } from "@/components/simple-shell"

// The sign-in card: title (the page's h1), optional description, content.
export function AuthCard({ title, description, footer, children, wide = false }: {
  title: React.ReactNode
  description?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  wide?: boolean
}) {
  return (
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
  )
}

// Centred sign-in page (staff sign-in, 2FA, recovery codes, portal 404).
// Renders the page's only <main>. Screens with always-mounted live regions use
// SimpleShell + AuthCard directly so the regions survive sign-in.
export function AuthLayout({ product, ...card }: React.ComponentProps<typeof AuthCard> & { product: string }) {
  return <SimpleShell product={product} centered><AuthCard {...card} /></SimpleShell>
}

// Inline form-level message inside an auth card. `role` keeps the screen's
// existing live-region semantics (tests read main [role=alert]).
export function AuthMessage({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="alert"
      className={cn("m-0 mb-5 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm font-medium text-destructive-foreground", className)}>
      {children}
    </p>
  )
}
