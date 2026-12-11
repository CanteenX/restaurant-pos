import * as React from "react"

import { cn } from "@/lib/utils"
import { ControlButton as Button } from "@nventra/ui/components/button"
import { Skeleton } from "@nventra/ui/components/skeleton"

// DataTable pattern, by composition:
//   <TableToolbar>filters / actions</TableToolbar>
//   <TableRegion label="Invoices table"><Table>…</Table></TableRegion>
//   {loading ? <TableSkeleton columns={5} /> : rows.length === 0 && <EmptyState title="No invoices." />}
//   <TablePager onPrevious={…} onNext={…} />   or a "More …" Button for cursor paging
// Build rows with components/ui/table (Table, TableHeader, TableRow, TableHead, TableCell).

// Keyboard-focusable, labelled horizontal scroll region around a table, with a
// visible cue on narrow screens.
export function TableRegion({ label, className, children }: {
  label: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div data-slot="table-region-wrapper" className="min-w-0">
      <p className="m-0 mb-1 hidden text-xs text-muted-foreground max-[600px]:block">Scroll horizontally to see all columns</p>
      <div className={cn("table-scroll mb-2 overflow-x-auto rounded-lg border border-border bg-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", className)}
        role="region" tabIndex={0} aria-label={label}>
        {children}
      </div>
    </div>
  )
}

export function TableToolbar({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div data-slot="table-toolbar" className={cn("mb-3 flex flex-wrap items-end gap-2", className)}>{children}</div>
}

// Placeholder rows while the first page loads. Hidden from assistive technology:
// keep the screen's existing role="status" loading text alongside it.
export function TableSkeleton({ columns, rows = 4, className }: { columns: number; rows?: number; className?: string }) {
  return (
    <div aria-hidden="true" data-slot="table-skeleton" className={cn("grid gap-2 py-2", className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="grid gap-3">
          <div className="flex gap-3">
            {Array.from({ length: columns }, (_, column) => <Skeleton key={column} className="h-4 flex-1" />)}
          </div>
        </div>
      ))}
    </div>
  )
}

// Previous / Next paging. Only the buttons with a handler render; names default
// to the ones existing tests click ("Previous", "Next").
export function TablePager({ onPrevious, onNext, previousLabel = "Previous", nextLabel = "Next", disabled, className }: {
  onPrevious?: () => void
  onNext?: () => void
  previousLabel?: string
  nextLabel?: string
  disabled?: boolean
  className?: string
}) {
  if (!onPrevious && !onNext) return null
  return (
    <div data-slot="table-pager" className={cn("mt-3 flex items-center justify-end gap-2", className)}>
      {onPrevious && <Button type="button" variant="outline" disabled={disabled} onClick={onPrevious}>{previousLabel}</Button>}
      {onNext && <Button type="button" variant="outline" disabled={disabled} onClick={onNext}>{nextLabel}</Button>}
    </div>
  )
}
