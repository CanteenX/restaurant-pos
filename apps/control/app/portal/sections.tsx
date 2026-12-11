import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, pagePath, useRequestScope, type Page } from '../api';
import { formatInr } from '../money';
import { usePortalFeedback } from '../portal-feedback';

type Failure = (error: unknown) => void;
type Invoice = { id: string; reference: string; description: string; dueOn: string; amountPaise: number; balancePaise: number };
type Payment = { id: string; reference: string; method: string; amountPaise: number };
type Outlet = { id: string; displayName: string; timeZone: string;
  plan: { label: string; startsAt: string; endsAt: string } | null };
type Download = { id: string; label: string };
type Ticket = { id: string; subject: string; status: string };
type Message = { id: string; direction: 'inbound' | 'outbound'; text: string };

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
  return failed === 'load' ? <button type="button" {...{ [RETRY_CONTROL]: '' }} onClick={retry}>Retry loading {what}</button> : null;
}

function Payments({ id, onError }: { id: string; onError: Failure }) {
  const { data, more, loading, failed, retry, region } = useCollection<Payment>('portal/invoices/' + encodeURIComponent(id) + '/payments', onError);
  return <section ref={region} tabIndex={-1} aria-label="Invoice payments">
    {data?.items.length === 0 && <p>No payments recorded.</p>}
    {!!data?.items.length && <ul>{data.items.map((payment) => <li key={payment.id}>
      {payment.reference} · {payment.method === 'upi' ? 'UPI' : 'Bank transfer'} · {formatInr(payment.amountPaise)}
    </li>)}</ul>}
    <LoadRetry what="payments" failed={failed} retry={retry} />
    {data?.nextCursor && <button type="button" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more payments' : 'More payments'}</button>}
  </section>;
}

export function Invoices({ onError }: { onError: Failure }) {
  const [selected, setSelected] = useState<string>();
  const { data, more, loading, failed, retry, region } = useCollection<Invoice>('portal/invoices', onError);
  return <section ref={region} tabIndex={-1} className="detail" aria-label="Invoices"><h2>Invoices</h2>
    {data?.items.length === 0 && <p>No invoices.</p>}
    {!!data?.items.length && <div className="table-scroll" role="region" tabIndex={0} aria-label="Invoices table"><table>
      <thead><tr><th scope="col">Reference</th><th scope="col">Due date</th><th scope="col">Invoice amount</th>
        <th scope="col">Balance</th><th scope="col">Payments</th></tr></thead>
      <tbody>{data.items.map((row) => <tr key={row.id}>
        <td><strong>{row.reference}</strong><br />{row.description}</td><td>{row.dueOn}</td>
        <td>{formatInr(row.amountPaise)}</td><td>{formatInr(row.balancePaise)}</td>
        <td><button type="button" aria-expanded={selected === row.id} onClick={() => setSelected(selected === row.id ? undefined : row.id)}>View payments</button></td>
      </tr>)}</tbody>
    </table></div>}
    <LoadRetry what="invoices" failed={failed} retry={retry} />
    {data?.nextCursor && <button type="button" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more invoices' : 'More invoices'}</button>}
    {selected && data?.items.some((row) => row.id === selected) && <Payments key={selected} id={selected} onError={onError} />}
  </section>;
}

export function Outlets({ onError }: { onError: Failure }) {
  const { data, more, loading, failed, retry, region } = useCollection<Outlet>('portal/outlets', onError);
  return <section ref={region} tabIndex={-1} className="detail" aria-label="Outlets"><h2>Outlets and service plans</h2>
    {data?.items.length === 0 && <p>No active outlets.</p>}
    {!!data?.items.length && <ul>{data.items.map((outlet) => <li key={outlet.id}>
      <strong>{outlet.displayName}</strong> · {outlet.timeZone}
      {outlet.plan && <p><strong>{outlet.plan.label}</strong> · Ends {outlet.plan.endsAt.slice(0, 10)}</p>}
    </li>)}</ul>}
    <LoadRetry what="outlets" failed={failed} retry={retry} />
    {data?.nextCursor && <button type="button" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more outlets' : 'More outlets'}</button>}
  </section>;
}

export function Downloads({ onError }: { onError: Failure }) {
  const { data, failed, retry, region } = useCollection<Download>('portal/downloads', onError);
  return <section ref={region} tabIndex={-1} className="detail" aria-label="Downloads"><h2>Downloads</h2>
    {data?.items.length === 0 && <p>No files are available.</p>}
    {!!data?.items.length && <ul>{data.items.map((file) => <li key={file.id}>
      <a href={'/api/control/v1/portal/downloads/' + encodeURIComponent(file.id)} download>{file.label}</a>
    </li>)}</ul>}
    <LoadRetry what="downloads" failed={failed} retry={retry} />
  </section>;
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

  if (!ticket) return <LoadRetry what="conversation" failed={failed} retry={() => setAttempt((value) => value + 1)} />;
  return <section ref={region} tabIndex={-1} aria-label="Ticket conversation">
    <h3>{ticket.subject}</h3>
    <ol>{ticket.messages.items.map((message) => <li key={message.id}>
      <strong>{message.direction === 'outbound' ? 'Nventra support' : 'Customer'}</strong>
      <p style={{ whiteSpace: 'pre-wrap' }}>{message.text}</p>
    </li>)}</ol>
    {ticket.messages.nextCursor && <button type="button" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more messages' : 'More messages'}</button>}
  </section>;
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

  return <section ref={region} tabIndex={-1} className="detail" aria-label="Support tickets"><h2>Support tickets</h2>
    <form onSubmit={raise}><fieldset disabled={busy}>
      <label>Subject<input name="subject" required maxLength={160} /></label>
      <label>Message<textarea name="text" required maxLength={4000} rows={4} /></label>
      <button className="primary">Raise ticket</button>
    </fieldset></form>
    <LoadRetry what="tickets" failed={failed} retry={retry} />
    {data && !data.items.length && <p>No tickets yet.</p>}
    {data && <ul>{data.items.map((ticket) => <li key={ticket.id}>
      <button type="button" aria-pressed={selected === ticket.id} onClick={() => setSelected(ticket.id)}>{ticket.subject}</button> · {ticket.status}
    </li>)}</ul>}
    {data?.nextCursor && <button type="button" disabled={loading} {...{ [RETRY_CONTROL]: failed === 'more' ? '' : undefined }} onClick={more}>{failed === 'more' ? 'Retry more tickets' : 'More tickets'}</button>}
    {selected && data?.items.some((row) => row.id === selected) && <TicketConversation key={selected} id={selected} onError={onError} />}
  </section>;
}
