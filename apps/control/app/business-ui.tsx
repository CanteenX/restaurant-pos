import type { ReactNode } from 'react';
import { Skeleton } from '@nventra/ui/components/skeleton';

// Small presentation helpers shared by the business, billing and plan panels.
export const sectionSpacing = 'mt-5';
export const inlinePanel = 'grid gap-4 rounded-lg border border-border bg-muted/40 p-4';
export const rowCard = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-border bg-background px-3 py-2.5';
export const plainList = 'm-0 grid list-none gap-2 p-0';
export const legendClass = 'mb-1 p-0 text-sm font-semibold text-foreground';

// Placeholder rows while a panel loads. Hidden from assistive technology; the
// section carries aria-busy instead, so no extra live region is announced.
export function ListSkeleton({ rows = 2 }: { rows?: number }) {
  return <div aria-hidden="true" data-slot="list-skeleton" className="grid gap-2">
    {Array.from({ length: rows }, (_, row) => <Skeleton key={row} className="h-11 w-full" />)}
  </div>;
}

// Plain text on purpose: the screen's own notice already carries the one role="alert".
export function LoadError({ what }: { what: string }) {
  return <p data-slot="load-error" className="m-0 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground">
    Could not load {what}. Reload the page to try again.
  </p>;
}

export function FormActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 pt-1">{children}</div>;
}

export function Notice({ children, tone = 'info', ...rest }: { children: ReactNode; tone?: 'info' | 'warning' } & React.ComponentProps<'div'>) {
  const tones = { info: 'border-info/25 bg-info/10 text-foreground', warning: 'border-warning/30 bg-warning/10 text-warning-foreground' };
  return <div {...rest} className={'rounded-lg border px-3 py-2.5 text-sm ' + tones[tone]}>{children}</div>;
}
