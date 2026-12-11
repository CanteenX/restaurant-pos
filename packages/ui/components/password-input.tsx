"use client"

import * as React from "react"
import { EyeIcon, EyeOffIcon } from "lucide-react"

import { cn } from "../lib/utils"
import { ControlInput, Input } from "./input"

// Password field with a show/hide toggle. The toggle is a real button outside
// the field's label, so the field's accessible name stays exactly its label.
// Toggle semantics: fixed name "Show password" + aria-pressed (on = visible).
function PasswordInput({
  className,
  appearance = "pos",
  showLabel = "Show password",
  hideLabel = showLabel,
  ...props
}: Omit<React.ComponentProps<"input">, "type"> & {
  appearance?: "pos" | "control"
  showLabel?: string
  hideLabel?: string
}) {
  const control = appearance === "control"
  const Field = control ? ControlInput : Input
  const iconClass = control ? "size-4" : "h-[18px] w-[18px]"
  const [visible, setVisible] = React.useState(false)
  return (
    <div data-slot={control ? "password-input" : undefined} className={control ? "relative w-full min-w-0" : "relative"}>
      <Field
        {...props}
        type={visible ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={cn(control ? "pr-11" : "pr-12", className)}
      />
      <button
        type="button"
        data-slot={control ? "password-toggle" : undefined}
        onClick={() => setVisible((value) => !value)}
        onMouseDown={(event) => event.preventDefault()}
        aria-label={visible ? hideLabel : showLabel}
        aria-pressed={visible}
        disabled={control ? props.disabled : undefined}
        className={cn(
          "absolute inset-y-0 right-0 flex items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground",
          control
            ? "w-10 outline-none focus-visible:ring-3 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50"
            : "w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )}
      >
        {visible ? <EyeOffIcon aria-hidden={control || undefined} className={iconClass} /> : <EyeIcon aria-hidden={control || undefined} className={iconClass} />}
      </button>
    </div>
  )
}

function ControlPasswordInput(props: Omit<React.ComponentProps<typeof PasswordInput>, "appearance">) {
  return <PasswordInput {...props} appearance="control" />
}

export { PasswordInput, ControlPasswordInput }
