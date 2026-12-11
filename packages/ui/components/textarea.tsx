import * as React from "react"

import { cn } from "../lib/utils"

function Textarea({ className, appearance = "pos", ...props }: React.ComponentProps<"textarea"> & { appearance?: "pos" | "control" }) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        appearance === "control" ? "bg-card px-3 shadow-xs focus-visible:ring-ring/40" : "bg-transparent px-2.5 focus-visible:ring-ring/50",
        className
      )}
      {...props}
    />
  )
}

function ControlTextarea(props: React.ComponentProps<"textarea">) {
  return <Textarea {...props} appearance="control" />
}

export { Textarea, ControlTextarea }
