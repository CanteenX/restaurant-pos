import * as React from "react"

import { cn } from "../lib/utils"

type HeadingLevel = 2 | 3 | 4

// A white card that is also a labelled <section> (region) named by its heading.
// Pass `aria-label` instead of a title when the section must keep a name that
// differs from its visible heading (some e2e tests look regions up by name).
export function SectionCard({ title, description, actions, headingLevel = 2, className, contentClassName, children, ...rest }: {
  title?: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  headingLevel?: HeadingLevel
  className?: string
  contentClassName?: string
  children?: React.ReactNode
} & Omit<React.ComponentProps<"section">, "title">) {
  const headingId = React.useId()
  const Heading = `h${headingLevel}` as const
  const named = title !== undefined && !rest["aria-label"]
  return (
    <section
      data-slot="section-card"
      aria-labelledby={named ? headingId : undefined}
      className={cn("min-w-0 rounded-xl border border-border bg-card text-card-foreground shadow-xs", className)}
      {...rest}
    >
      {(title !== undefined || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 space-y-1">
            {title !== undefined && <Heading id={headingId} className="m-0 text-base font-semibold tracking-tight">{title}</Heading>}
            {description && <p className="m-0 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("px-5 py-4", contentClassName)}>{children}</div>
    </section>
  )
}
