import { useEffect, useState } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nventra/ui/components/table';
import { TablePager, TableRegion, TableSkeleton } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { ApiError, call, pagePath } from './api';

type AuditEvent = {
  sequence: string; occurredAtMs: string; action: string; outcome: string;
  actorType: string; actorId: string; subjectType: string; subjectId: string | null;
};
type AuditPage = { items: AuditEvent[]; nextCursor: string | null };

const columns = ['Time', 'Action', 'Result', 'Actor', 'Subject'];
const outcomeTone = (outcome: string): StatusTone => outcome === 'succeeded' ? 'success' : outcome === 'denied' ? 'warning' : outcome === 'failed' ? 'danger' : 'neutral';

export function AuditLog({ onExpired }: { onExpired: () => void }) {
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const cursor = history[history.length - 1];
  return <section>
    <PageHeader title="Audit log" description="Read-only history of staff and system actions, newest first." />
    <Events key={cursor ?? 'first'} cursor={cursor} onExpired={onExpired}
      next={(value) => setHistory(previous => [...previous,value])}
      back={() => setHistory(previous => previous.slice(0,-1))} />
  </section>;
}

function Reference({ type, id }: { type: string; id: string | null }) {
  return <>{type} {id && <code className="break-all text-xs text-muted-foreground">{id}</code>}</>;
}

export function AuditTable({ items }: { items: AuditEvent[] }) {
  return <TableRegion label="Audit events table"><Table aria-label="Audit events">
    <TableHeader><TableRow>{columns.map(label => <TableHead key={label} scope="col" className="whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{items.map(event => <TableRow key={event.sequence} className="align-top">
      <TableCell className="whitespace-nowrap tabular-nums">{new Date(Number(event.occurredAtMs)).toLocaleString()}</TableCell>
      <TableCell className="font-mono text-xs">{event.action}</TableCell>
      <TableCell><StatusBadge tone={outcomeTone(event.outcome)}>{event.outcome}</StatusBadge></TableCell>
      <TableCell><Reference type={event.actorType} id={event.actorId} /></TableCell>
      <TableCell><Reference type={event.subjectType} id={event.subjectId} /></TableCell>
    </TableRow>)}</TableBody>
  </Table></TableRegion>;
}

function Events({ cursor, next, back, onExpired }: {
  cursor: string | null; next: (cursor: string) => void; back: () => void; onExpired: () => void;
}) {
  const [page, setPage] = useState<AuditPage>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void call<AuditPage>(pagePath('audit-events?limit=20',cursor),undefined,controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) return onExpired();
      setError(failure instanceof ApiError && failure.status === 403
        ? 'Your current permissions do not allow access to the audit log.' : 'Could not load the audit log.');
    });
    return () => controller.abort();
  }, [cursor,onExpired]);
  if (error) return <p role="alert" className="m-0 flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-sm text-destructive-foreground">
    <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{error}</p>;
  if (!page) return <>
    <p role="status" className="m-0 mb-2 text-sm text-muted-foreground">Loading audit events…</p>
    <TableSkeleton columns={columns.length} rows={6} />
  </>;
  const nextCursor = page.nextCursor;
  return <>
    {page.items.length ? <AuditTable items={page.items} />
      : <EmptyState title="No audit events found." description="Actions taken by staff and the system will be recorded here." />}
    <TablePager onPrevious={cursor ? back : undefined} onNext={nextCursor ? () => next(nextCursor) : undefined} />
  </>;
}
