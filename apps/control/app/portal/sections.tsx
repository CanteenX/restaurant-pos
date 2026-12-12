import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, pagePath, useRequestScope, type Page } from '../api';
import { Loader2Icon } from 'lucide-react';
import { formatInr } from '../money';
import { usePortalFeedback } from '../portal-feedback';
import { SectionCard } from '@/components/section-card';
import { TableRegion } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { StatusBadge } from '@/components/status-badge';
import { FormField } from '@/components/form-field';
import { ControlButton as Button, controlButtonVariants as buttonVariants } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { ControlTextarea as Textarea } from '@nventra/ui/components/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nventra/ui/components/table';

type Failure = (error: unknown) => void;
type Invoice = { id: string; reference: string; description: string; dueOn: string; amountPaise: number; balancePaise: number };
type Payment = { id: string; reference: string; method: string; amountPaise: number };
type Outlet = { id: string; displayName: string; timeZone: string;
  plan: { label: string; startsAt: string; endsAt: string } | null };
type Download = { id: string; label: string };
type Ticket = { id: string; subject: string; status: string };
type Message = { id: string; direction: 'inbound' | 'outbound'; text: string };

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

const RETRY_CONTROL = 'data-retry-control';

// Failure state plus the matching notice: recovering clears the notice only if a failure was shown.
// The previous value is read from a ref so no side effect runs inside a state updater.
function useFailure() {
  const { clear } = usePortalFeedback();
  const [failed, setFailed] = useState<'load' | 'more'>();
  const current = useRef(failed);
  const fail = useCallback((kind: 'load' | 'more') => {
    current.current = kind;
    setFailed(kind);
  }, []);
  const recover = useCallback(() => {
    if (current.current) clear();
    current.current = undefined;
    setFailed(undefined);
  }, [clear]);
  return { failed, fail, recover };
}

// A retry button unmounts once its retry succeeds; keyboard and screen-reader focus would fall to <body>.
// If it had focus, hand focus to the reloaded region instead.
function useRetryFocus() {
  const region = useRef<HTMLElement>(null);
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (token && document.activeElement === document.body) region.current?.focus();
  }, [token]);
  const restore = useCallback(() => {
    if (document.activeElement?.closest('[' + RETRY_CONTROL + ']')) setToken((value) => value + 1);
  }, []);
  return { region, restore };
}

function useCollection<T>(path: string, onError: Failure, refresh = 0) {
  const [data, setData] = useState<Page<T>>();
  const [loading, setLoading] = useState(false);
  const { failed, fail, recover } = useFailure();
  const { region, restore } = useRetryFocus();
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController | undefined>(undefined);
  const pending = useRef(false);

  useEffect(() => {
    const scope = new AbortController();
    active.current = scope;
    void call<Page<T>>(path, undefined, scope.signal).then((page) => {
      if (scope.signal.aborted) return;
      setData(page);
      restore();
      recover();
    }).catch((error: unknown) => {
      if (scope.signal.aborted) return;
      setData(undefined);
      fail('load');
      onError(error);
    });
    return () => scope.abort();
  }, [path, refresh, attempt, onError, fail, recover, restore]);

  // Retry a failed first load; a failed "more" keeps the rows already shown and retries from its button.
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  async function more() {
    const scope = active.current;
    if (!scope || scope.signal.aborted || !data?.nextCursor || pending.current) return;
    pending.current = true;
    setLoading(true);
    try {
      const page = await call<Page<T>>(pagePath(path, data.nextCursor), undefined, scope.signal);
      if (scope.signal.aborted) return;
      setData((current) => current && ({ items: [...current.items, ...page.items], nextCursor: page.nextCursor }));
      restore();
      recover();
    } catch (error) {
      if (!scope.signal.aborted) {
        fail('more');
        onError(error);
      }
    } finally {
      pending.current = false;
      // Always reset: a newer scope may have superseded this one and would never clear it. Setting state
      // after unmount is a no-op.
      setLoading(false);
    }
  }
  return { data, more, loading, failed, retry, region };
}

function LoadRetry({ what, failed, retry }: { what: string; failed?: 'load' | 'more'; retry: () => void }) {
  return failed === 'load' ? <Button type="button" variant="outline" {...{ [RETRY_CONTROL]: '' }} onClick={retry}>Retry loading {what}</Button> : null;
}

function Payments({ id, onError }: { id: string; onError: Failure }) {
  const { data, more, loading, failed, retry, region } = useCollection<Payment>('portal/invoices/' + encodeURIComponent(id) + '/payments', onError);
  return <SectionCard ref={region} tabIndex={-1} title="Invoice payments" headingLevel={3} className={focusRing} contentClassName="space-y-3">
    {!data && !failed && <p className="text-sm text-muted-foreground">Loading payments…</p>}
    {data?.items.length === 0 && <EmptyState title="No payments recorded." />}
    {!!data?.items.length && <ul className="m-0 grid list-none gap-2 p-0">{data.items.map((payment) => <li key={payment.id} className="rounded-lg bg-muted px-3 py-2 text-sm wrap-anywhere">
      {payment.reference} · {payment.method === 'upi' ? 'UPI' : 'Bank transfer'} · {formatInr(payment.amountPaise)}
    </li>)}</ul>}
    <LoadRetry what="payments" failed={failed} retry={retry} />
    {data?.nextCursor && <Button type="button" variant="outline" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more payments' : 'More payments'}</Button>}
  </SectionCard>;
}

export function Invoices({ onError }: { onError: Failure }) {
  const [selected, setSelected] = useState<string>();
  const { data, more, loading, failed, retry, region } = useCollection<Invoice>('portal/invoices', onError);
  return <SectionCard ref={region} tabIndex={-1} title="Invoices" aria-label="Invoices" className={focusRing} contentClassName="space-y-4">
    {!data && !failed && <p className="text-sm text-muted-foreground">Loading invoices…</p>}
    {data?.items.length === 0 && <EmptyState title="No invoices." />}
    {!!data?.items.length && <TableRegion label="Invoices table"><Table className="min-w-[32rem]">
      <TableHeader><TableRow><TableHead scope="col">Reference</TableHead><TableHead scope="col">Due date</TableHead><TableHead scope="col">Invoice amount</TableHead>
        <TableHead scope="col">Balance</TableHead><TableHead scope="col">Payments</TableHead></TableRow></TableHeader>
      <TableBody>{data.items.map((row) => <TableRow key={row.id}>
        <TableCell><strong>{row.reference}</strong><br />{row.description}</TableCell><TableCell>{row.dueOn}</TableCell>
        <TableCell>{formatInr(row.amountPaise)}</TableCell><TableCell>{formatInr(row.balancePaise)}</TableCell>
        <TableCell><Button type="button" variant="outline" aria-expanded={selected === row.id} onClick={() => setSelected(selected === row.id ? undefined : row.id)}>View payments</Button></TableCell>
      </TableRow>)}</TableBody>
    </Table></TableRegion>}
    <LoadRetry what="invoices" failed={failed} retry={retry} />
    {data?.nextCursor && <Button type="button" variant="outline" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more invoices' : 'More invoices'}</Button>}
    {selected && data?.items.some((row) => row.id === selected) && <Payments key={selected} id={selected} onError={onError} />}
  </SectionCard>;
}

export function Outlets({ onError }: { onError: Failure }) {
  const { data, more, loading, failed, retry, region } = useCollection<Outlet>('portal/outlets', onError);
  return <SectionCard ref={region} tabIndex={-1} title="Outlets and service plans" aria-label="Outlets" className={focusRing} contentClassName="space-y-4">
    {!data && !failed && <p className="text-sm text-muted-foreground">Loading outlets…</p>}
    {data?.items.length === 0 && <EmptyState title="No active outlets." />}
    {!!data?.items.length && <ul className="m-0 grid list-none gap-2 p-0">{data.items.map((outlet) => <li key={outlet.id} className="rounded-lg border bg-card px-4 py-3 text-sm wrap-anywhere">
      <strong>{outlet.displayName}</strong> · {outlet.timeZone}
      {outlet.plan && <p className="mt-1 mb-0 text-muted-foreground"><strong>{outlet.plan.label}</strong> · Ends {outlet.plan.endsAt.slice(0, 10)}</p>}
    </li>)}</ul>}
    <LoadRetry what="outlets" failed={failed} retry={retry} />
    {data?.nextCursor && <Button type="button" variant="outline" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more outlets' : 'More outlets'}</Button>}
  </SectionCard>;
}

export function Downloads({ onError }: { onError: Failure }) {
  const { data, failed, retry, region } = useCollection<Download>('portal/downloads', onError);
  return <SectionCard ref={region} tabIndex={-1} title="Downloads" aria-label="Downloads" className={focusRing} contentClassName="space-y-4">
    {!data && !failed && <p className="text-sm text-muted-foreground">Loading downloads…</p>}
    {data?.items.length === 0 && <EmptyState title="No files are available." />}
    {!!data?.items.length && <ul className="m-0 grid list-none gap-2 p-0">{data.items.map((file) => <li key={file.id}>
      <a className={buttonVariants({ variant: 'outline', className: 'h-auto max-w-full whitespace-normal wrap-anywhere' })}
        href={'/api/control/v1/portal/downloads/' + encodeURIComponent(file.id)} download>{file.label}</a>
    </li>)}</ul>}
    <LoadRetry what="downloads" failed={failed} retry={retry} />
  </SectionCard>;
}

function TicketConversation({ id, onError }: { id: string; onError: Failure }) {
  const path = 'portal/tickets/' + encodeURIComponent(id);
  const [ticket, setTicket] = useState<(Ticket & { messages: Page<Message> })>();
  const requests = useRequestScope();
  const paging = useRef(false);
  const [loading, setLoading] = useState(false);
  const { failed, fail, recover } = useFailure();
  const { region, restore } = useRetryFocus();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const scope = requests.current;
    if (!scope) return;
    void call<Ticket & { messages: Page<Message> }>(path, undefined, scope).then((value) => {
      if (scope.aborted) return;
      setTicket(value);
      restore();
      recover();
    }).catch((error: unknown) => {
      if (scope.aborted) return;
      fail('load');
      onError(error);
    });
  }, [path, onError, requests, attempt, fail, recover, restore]);

  async function more() {
    const scope = requests.current;
    if (!scope || scope.aborted || !ticket?.messages.nextCursor || paging.current) return;
    paging.current = true;
    setLoading(true);
    try {
      const next = await call<Ticket & { messages: Page<Message> }>(pagePath(path, ticket.messages.nextCursor), undefined, scope);
      if (!scope.aborted) {
        setTicket((current) => current && ({
          ...next, messages: { items: [...current.messages.items, ...next.messages.items], nextCursor: next.messages.nextCursor },
        }));
        restore();
        recover();
      }
    } catch (error) {
      if (!scope.aborted) {
        fail('more');
        onError(error);
      }
    } finally {
      paging.current = false;
      setLoading(false);
    }
  }

  if (!ticket) return failed
    ? <LoadRetry what="conversation" failed={failed} retry={() => setAttempt((value) => value + 1)} />
    : <p className="text-sm text-muted-foreground">Loading conversation…</p>;
  return <SectionCard ref={region} tabIndex={-1} title={ticket.subject} headingLevel={3} aria-label="Ticket conversation"
    className={focusRing} contentClassName="space-y-4 wrap-anywhere">
    <ol className="m-0 grid list-none gap-3 p-0">{ticket.messages.items.map((message) => <li key={message.id}
      className="rounded-lg bg-muted px-4 py-3 text-sm">
      <strong>{message.direction === 'outbound' ? 'Nventra support' : 'Customer'}</strong>
      <p className="mt-1 mb-0 whitespace-break-spaces">{message.text}</p>
    </li>)}</ol>
    {ticket.messages.nextCursor && <Button type="button" variant="outline" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more messages' : 'More messages'}</Button>}
  </SectionCard>;
}

export function PortalTickets({ onError }: { onError: Failure }) {
  const [selected, setSelected] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const requests = useRequestScope();
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined);
  const pending = useRef(false);
  const { data, more, loading, failed, retry, region } = useCollection<Ticket>('portal/tickets', onError, refresh);
  const { succeed, clear } = usePortalFeedback();

  async function raise(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const scope = requests.current;
    if (!scope || scope.aborted || pending.current) return;
    const form = event.currentTarget, fields = new FormData(form);
    const body = { subject: String(fields.get('subject')).trim(), text: String(fields.get('text')).trim() };
    if (!body.subject || !body.text) return;
    const fingerprint = JSON.stringify(body);
    const requestKey = attempt.current?.body === fingerprint ? attempt.current.key : crypto.randomUUID();
    attempt.current = { body: fingerprint, key: requestKey };
    pending.current = true;
    setBusy(true);
    clear();
    try {
      await call('portal/tickets', { ...body, requestKey });
      if (scope.aborted) return;
      form.reset();
      attempt.current = undefined;
      setRefresh((value) => value + 1);
      succeed('Ticket raised. It appears in your list below.');
    } catch (error) {
      if (scope.aborted) return;
      // A conflicting key can never succeed on retry; a rate limit or outage can, with the same key.
      if (error instanceof ApiError && error.status === 409) attempt.current = undefined;
      onError(error);
    } finally {
      pending.current = false;
      if (!scope.aborted) setBusy(false);
    }
  }

  return <SectionCard ref={region} tabIndex={-1} title="Support tickets" aria-label="Support tickets" className={focusRing} contentClassName="space-y-4">
    <SectionCard title="New ticket" headingLevel={3}>
      <form onSubmit={raise} className="m-0">
        <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
          <FormField label="Subject"><Input className="border-muted-foreground focus-visible:ring-ring" name="subject" required maxLength={160} /></FormField>
          <FormField label="Message"><Textarea className="border-muted-foreground focus-visible:ring-ring" name="text" required maxLength={4000} rows={4} /></FormField>
          <div>
            <Button type="submit">
              {busy && <Loader2Icon aria-hidden="true" className="motion-safe:animate-spin" />}Raise ticket
            </Button>
          </div>
        </fieldset>
      </form>
    </SectionCard>
    <LoadRetry what="tickets" failed={failed} retry={retry} />
    {!data && !failed && <p className="text-sm text-muted-foreground">Loading tickets…</p>}
    {data && !data.items.length && <EmptyState title="No tickets yet." />}
    {data && <ul className="m-0 grid list-none gap-2 p-0">{data.items.map((ticket) => <li key={ticket.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
      <Button type="button" variant={selected === ticket.id ? 'secondary' : 'ghost'}
        className="h-auto min-h-9 max-w-full justify-start text-left whitespace-normal wrap-anywhere"
        aria-pressed={selected === ticket.id} onClick={() => setSelected(ticket.id)}>{ticket.subject}</Button>
      <StatusBadge className="text-foreground">{ticket.status}</StatusBadge>
    </li>)}</ul>}
    {data?.nextCursor && <Button type="button" variant="outline" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more tickets' : 'More tickets'}</Button>}
    {selected && data?.items.some((row) => row.id === selected) && <TicketConversation key={selected} id={selected} onError={onError} />}
  </SectionCard>;
}
