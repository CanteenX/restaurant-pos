'use client';

import { useCallback, useEffect, useState } from 'react';
import { controlPermissionSatisfied } from '@nventra/types/dist/permissions';
import { ApiError, call, pagePath, useRequestScope, type Page, type Session } from './api';
import { TicketDetails, label, statuses, type Ticket, type TicketTriage } from './ticket-details';
import { BusinessOutletChoice } from './ticket-routing';
import { ticketPriorityTone, ticketStatusTone } from './business-tones';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { FormField } from '@/components/form-field';
import { SectionCard } from '@/components/section-card';
import { StatusBadge } from '@/components/status-badge';
import { TablePager, TableRegion, TableSkeleton, TableToolbar } from '@/components/data-table';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { NativeSelect } from '@nventra/ui/components/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nventra/ui/components/table';

const deniedMessage = 'Your current permissions do not allow this action.';

export function Helpdesk({ session, onExpired }: { session: Session; onExpired: () => void }) {
  const [filter, setFilter] = useState('');
  const [scope, setScope] = useState({ businessId: '', outletId: '' });
  const [sort, setSort] = useState('');
  const [queueDenied, setQueueDenied] = useState(false);
  const denyQueue = useCallback(() => setQueueDenied(true), []);
  const manage = controlPermissionSatisfied(session.grants, 'cc.ticket.manage');
  const reply = controlPermissionSatisfied(session.grants, 'cc.ticket.reply');
  const directory = controlPermissionSatisfied(session.grants, 'cc.business.read');
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ status: filter, ...scope, sort })) {
    if (value) query.set(key, value);
  }
  const path = query.size ? 'tickets?' + query : 'tickets';
  if (queueDenied) return <>
    <PageHeader title="Helpdesk" />
    <p role="alert" className="mb-3 text-sm text-destructive-foreground">{deniedMessage}</p>
    <Button variant="outline" onClick={() => setQueueDenied(false)}>Retry ticket queue</Button>
  </>;
  return <>
    <PageHeader title="Helpdesk" />
    <TableToolbar className="items-start">
      <FormField label="Filter by status">
        <NativeSelect value={filter} onChange={(event) => setFilter(event.currentTarget.value)}>
          <option value="">All statuses</option>
          {statuses.map((status) => <option key={status} value={status}>{label(status)}</option>)}
        </NativeSelect>
      </FormField>
      {directory && <BusinessOutletChoice scope={scope} change={setScope} filter />}
      <FormField label="Ticket order"><NativeSelect
        value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
        <option value="">All tickets</option>
        <option value="oldest-unanswered">Oldest unanswered</option>
      </NativeSelect></FormField>
    </TableToolbar>
    <TicketQueue key={path} path={path} filter={filter} scope={scope} directory={directory}
      manage={manage} reply={reply} onExpired={onExpired} onDenied={denyQueue} />
  </>;
}

function TicketQueue({ path, filter, scope, directory, manage, reply, onExpired, onDenied }: {
  path: string; filter: string; scope: { businessId: string; outletId: string }; directory: boolean;
  manage: boolean; reply: boolean; onExpired: () => void; onDenied: () => void;
}) {
  const [page, setPage] = useState<Page<Ticket>>();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requests = useRequestScope();

  const report = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) return onExpired();
    setError(failure instanceof ApiError && failure.status === 403
      ? deniedMessage : 'Could not complete the ticket request. Try again.');
  }, [onExpired]);

  const reportListFailure = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 403) return onDenied();
    report(failure);
  }, [onDenied, report]);

  useEffect(() => {
    const scope = requests.current;
    if (!scope) return;
    void call<Page<Ticket>>(path, undefined, scope).then((initial) => {
      if (!scope.aborted) setPage(initial);
    }).catch((failure: unknown) => {
      if (!scope.aborted) reportListFailure(failure);
    });
  }, [path, reportListFailure, requests]);

  async function more() {
    const scope = requests.current;
    if (!page?.nextCursor || !scope || scope.aborted) return;
    setLoading(true);
    setError('');
    try {
      const next = await call<Page<Ticket>>(pagePath(path, page.nextCursor), undefined, scope);
      if (!scope.aborted) {
        setPage((current) => current && { items: [...current.items, ...next.items], nextCursor: next.nextCursor });
      }
    } catch (failure) { if (!scope.aborted) reportListFailure(failure); } finally { if (!scope.aborted) setLoading(false); }
  }

  function triageChanged(id: string, triage: TicketTriage) {
    const withinFilter = (ticket: TicketTriage) => (!filter || ticket.status === filter) &&
      (!scope.businessId || ticket.businessId === scope.businessId) && (!scope.outletId || ticket.outletId === scope.outletId);
    setPage((current) => current && {
      ...current, items: current.items.map((ticket) => ticket.id === id ? { ...ticket, ...triage } : ticket)
        .filter(withinFilter),
    });
    if (!withinFilter(triage)) setSelected(undefined);
  }

  const term = search.trim().toLowerCase();
  const tickets = page?.items.filter((ticket) => ticket.subject.toLowerCase().includes(term));

  return <>
    {error && <p role="alert" className="mb-3 text-sm text-destructive-foreground">{error}</p>}
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <SectionCard title="Ticket queue" aria-label="Ticket queue">
        <TableToolbar>
          <FormField label="Search loaded tickets" className="w-full">
            <Input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
          </FormField>
        </TableToolbar>
        {!page && !error && <>
          <p role="status" className="sr-only">Loading tickets…</p>
          <TableSkeleton columns={2} />
        </>}
        {tickets?.length === 0 && <EmptyState title="No tickets found."
          description={term ? 'Try another subject or load more tickets if available.' : undefined} />}
        {!!tickets?.length && <TableRegion label="Tickets">
          <Table>
            <TableHeader><TableRow>
              <TableHead scope="col">Ticket</TableHead>
              <TableHead scope="col">Waiting since</TableHead>
            </TableRow></TableHeader>
            <TableBody>{tickets.map((ticket) => <TableRow key={ticket.id}
              data-state={selected === ticket.id ? 'selected' : undefined}>
              <TableCell className="w-full min-w-0 whitespace-normal">
                <Button variant="ghost" aria-pressed={selected === ticket.id}
                  className="h-auto w-full flex-col items-start gap-1 whitespace-normal text-left"
                  onClick={() => { setSelected(ticket.id); setError(''); }}>
                  <span className="[overflow-wrap:anywhere]">{ticket.subject}</span>
                  <span className="flex flex-wrap gap-1">
                    <StatusBadge tone={ticketStatusTone(ticket.status)}>{label(ticket.status)}</StatusBadge>
                    <StatusBadge tone={ticketPriorityTone(ticket.priority)}>{label(ticket.priority)}</StatusBadge>
                  </span>
                </Button>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {ticket.unansweredSince ? <time dateTime={ticket.unansweredSince}>
                  {new Date(ticket.unansweredSince).toLocaleDateString()}
                </time> : <><span aria-hidden="true">—</span><span className="sr-only">No waiting date</span></>}
              </TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </TableRegion>}
        <TablePager onNext={page?.nextCursor ? more : undefined} nextLabel="More tickets" disabled={loading} />
      </SectionCard>
      {selected ? <TicketDetails key={selected} id={selected} manage={manage} directory={directory} reply={reply} report={report}
        clearError={() => setError('')} onTriageChange={triageChanged} /> :
        <EmptyState title="Choose a ticket to view its conversation." />}
    </div>
  </>;
}
