import { cn } from "@/lib/utils"

// Nventra mark + product name. Decorative mark; the name is real text.
export function Brand({ product, className, compact = false }: { product: string; className?: string; compact?: boolean }) {
  return (
    <div data-slot="brand" className={cn("flex min-w-0 items-center gap-2.5", className)}>
      <span aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-base font-bold text-primary-foreground shadow-xs">
        N
      </span>
      <span className="grid min-w-0 leading-tight">
        <span className="truncate text-sm font-semibold text-foreground">Nventra</span>
        {!compact && <span className="truncate text-xs text-muted-foreground">{product}</span>}
      </span>
    </div>
  )
}
