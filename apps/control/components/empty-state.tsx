import * as React from "react"
import { InboxIcon } from "lucide-react"

import { cn } from "../lib/utils"

// Shown when a list or table has no rows. Keep `title` identical to the old
// empty-state sentence (tests read it, e.g. "No tickets found.").
export function EmptyState({ title, description, icon, action, className }: {
  title: React.ReactNode
  description?: React.ReactNode
  icon?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div data-slot="empty-state"
      className={cn("flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-6 py-8 text-center", className)}>
      <div aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5">
        {icon ?? <InboxIcon />}
      </div>
      <p className="m-0 text-sm font-medium text-foreground">{title}</p>
      {description && <p className="m-0 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
