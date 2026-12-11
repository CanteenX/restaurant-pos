import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "../lib/utils"

function Input({ className, type, appearance = "pos", ...props }: React.ComponentProps<"input"> & { appearance?: "pos" | "control" }) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "w-full min-w-0 rounded-lg border border-input py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        appearance === "control" ? "h-9 bg-card px-3 shadow-xs focus-visible:ring-ring/40" : "h-8 bg-transparent px-2.5 focus-visible:ring-ring/50",
        className
      )}
      {...props}
    />
  )
}

function ControlInput(props: React.ComponentProps<"input">) {
  return <Input {...props} appearance="control" />
}

export { Input, ControlInput }
