import * as React from "react"

import { cn } from "../lib/utils"

// The top of every staff or portal screen: one h1, an optional one-line
// description, and right-aligned actions that wrap below on small screens.
export function PageHeader({ title, description, actions, headingRef, className }: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  headingRef?: React.Ref<HTMLHeadingElement>
  className?: string
}) {
  return (
    <div data-slot="page-header" className={cn("mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3", className)}>
      <div className="min-w-0 space-y-1">
        <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined}
          className="m-0 text-2xl font-semibold tracking-tight text-foreground outline-none sm:text-[1.75rem]">
          {title}
        </h1>
        {description && <p className="m-0 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
