import * as React from "react"

import { cn } from "@/lib/utils"
import { Label } from "@nventra/ui/components/label"

type FieldControlProps = {
  id?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean | "true" | "false"
}

// One labelled form control with an optional hint and inline error. The label
// holds only `label`, so getByLabel('Password', { exact: true }) keeps
// matching; hint and error sit outside it and are linked by aria-describedby.
// The error is plain text: announce form-level failures with the screen's own
// role="alert" region instead of one per field.
export function FormField({ label, hint, error, className, children }: {
  label: React.ReactNode
  hint?: React.ReactNode
  error?: React.ReactNode
  className?: string
  children: React.ReactElement<FieldControlProps>
}) {
  const generated = React.useId()
  const id = children.props.id ?? generated
  const hintId = hint ? id + "-hint" : undefined
  const errorId = error ? id + "-error" : undefined
  const describedBy = [children.props["aria-describedby"], hintId, errorId].filter(Boolean).join(" ") || undefined
  const control = React.cloneElement(children, {
    id,
    "aria-describedby": describedBy,
    ...(error ? { "aria-invalid": true } : {}),
  })
  return (
    <div data-slot="form-field" className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {control}
      {hint && <p id={hintId} className="m-0 text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={errorId} className="m-0 text-xs font-medium text-destructive-foreground">{error}</p>}
    </div>
  )
}
