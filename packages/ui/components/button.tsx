import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "../lib/utils"

const createButtonVariants = (control: boolean) => cva(
  `group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap ${control ? "transition-[box-shadow,translate]" : "transition-all"} outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`,
  {
    variants: {
      variant: {
        default: `bg-primary text-primary-foreground ${control ? "shadow-xs hover:bg-primary/90" : "hover:bg-primary/80"}`,
        outline:
          `border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50 ${control ? "shadow-xs" : ""}`,
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive/10 text-ui-danger hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        "destructive-solid":
          "bg-destructive text-destructive-on-solid shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/30",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          `gap-1.5 ${control ? "h-9 px-3.5 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3" : "h-8 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2"}`,
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: `gap-1 rounded-[min(var(--radius-md),12px)] text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5 ${control ? "h-8 px-3" : "h-7 px-2.5"}`,
        lg: ` ${control ? "h-10 gap-2 px-4 has-data-[icon=inline-end]:pr-3.5 has-data-[icon=inline-start]:pl-3.5" : "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2"}`,
        icon: ` ${control ? "size-9" : "size-8"}`,
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          `rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg ${control ? "size-8" : "size-7"}`,
        "icon-lg": ` ${control ? "size-10" : "size-9"}`,
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const buttonVariants = createButtonVariants(false)
const controlButtonVariants = createButtonVariants(true)

type ButtonProps = ButtonPrimitive.Props & VariantProps<typeof buttonVariants>

function StyledButton({
  appearance,
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonProps & { appearance: "pos" | "control" }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      data-variant={variant}
      className={cn((appearance === "control" ? controlButtonVariants : buttonVariants)({ variant, size, className }))}
      {...props}
    />
  )
}

function Button(props: ButtonProps) {
  return <StyledButton {...props} appearance="pos" />
}

function ControlButton(props: ButtonProps) {
  return <StyledButton {...props} appearance="control" />
}

export { Button, buttonVariants, ControlButton, controlButtonVariants }
