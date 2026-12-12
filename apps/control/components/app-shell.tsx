import * as React from "react"

import { cn } from "@/lib/utils"
import { Brand } from "@/components/brand"

// Signed-in layout. Desktop: sidebar (brand + navigation) beside a top bar
// (account actions) and the page. Mobile: brand + account actions on top, the
// navigation as a horizontally scrolling strip, then the page. Each slot is a
// single element at every size, so names and roles never duplicate.
export function AppShell({ product, navigation, account, children }: {
  product: string
  navigation?: React.ReactNode
  account?: React.ReactNode
  children: React.ReactNode
}) {
  const sidebar = Boolean(navigation)
  return (
    <div className={cn("grid min-h-dvh grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto_1fr] bg-background",
      sidebar ? "lg:grid-cols-[15.5rem_minmax(0,1fr)] lg:grid-rows-[auto_1fr]" : "grid-rows-[auto_1fr]")}>
      <div className={cn("col-start-1 row-start-1 flex h-16 items-center border-b border-border bg-sidebar px-4 sm:px-6",
        sidebar && "lg:border-r lg:px-5")}>
        <Brand product={product} />
      </div>
      <div className={cn("col-start-2 row-start-1 flex h-16 items-center justify-end gap-2 border-b border-border bg-sidebar px-4 sm:px-6",
        sidebar && "lg:bg-background/80 lg:backdrop-blur")}>
        {account}
      </div>
      {navigation && (
        <div className="col-span-2 row-start-2 border-b border-border bg-sidebar lg:col-span-1 lg:col-start-1 lg:border-r lg:border-b-0">
          <div className="lg:sticky lg:top-0">{navigation}</div>
        </div>
      )}
      <main className={cn("col-span-2 m-0 w-full max-w-none min-w-0 p-0", sidebar ? "row-start-3 lg:col-span-1 lg:col-start-2 lg:row-start-2" : "row-start-2")}>
        <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</div>
      </main>
    </div>
  )
}

// One navigation button. Keeps aria-pressed (the existing contract) and shows
// the active item with a tinted background and a leading bar, not colour alone.
export function NavButton({ active, icon, children, onClick }: {
  active: boolean
  icon?: React.ReactNode
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button type="button" data-slot="nav-button" aria-pressed={active} onClick={onClick}
      className={cn(
        "relative flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/40 [&_svg]:size-4 [&_svg]:shrink-0",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:inset-x-3 before:-bottom-2 before:h-0.5 before:rounded-full before:bg-primary lg:before:inset-x-auto lg:before:inset-y-2 lg:before:-left-3 lg:before:h-auto lg:before:w-0.5"
          : "text-muted-foreground hover:bg-muted hover:text-foreground"
      )}>
      {icon}
      {children}
    </button>
  )
}
