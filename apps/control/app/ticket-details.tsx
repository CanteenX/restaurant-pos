'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, isAbortError, pagePath, useRequestScope, type Page } from './api';
import { ticketPatch } from '@nventra/types/dist/control-ticket';
import { TicketReply, type ReplyTarget } from './ticket-reply';
import { TicketAssignment } from './ticket-routing';
import { PortalReply, PortalTicketScope } from './portal-ticket';
import { EmptyState } from '@/components/empty-state';
import { FormField } from '@/components/form-field';
import { SectionCard } from '@/components/section-card';
import { StatusBadge } from '@/components/status-badge';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlCard as Card, CardContent } from '@nventra/ui/components/card';
import { NativeSelect } from '@nventra/ui/components/native-select';
import { Skeleton } from '@nventra/ui/components/skeleton';
import { toast } from '@nventra/ui/components/sonner';
import { ControlTextarea as Textarea } from '@nventra/ui/components/textarea';

export const statuses = ticketPatch.shape.status.unwrap().options;
const priorities = ticketPatch.shape.priority.unwrap().options;
export type Ticket = {
  id: string; subject: string; status: (typeof statuses)[number]; priority: (typeof priorities)[number];
  businessId: string | null; outletId: string | null; ownerId: string | null; unansweredSince?: string;
};
export type TicketTriage = Pick<Ticket, 'status' | 'priority' | 'businessId' | 'outletId' | 'ownerId'>;
const triageOf = ({ status, priority, businessId, outletId, ownerId }: Ticket): TicketTriage =>
  ({ status, priority, businessId, outletId, ownerId });
export const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const deliveryLabels = new Map([
  ['queued', 'Queued'], ['sending', 'Sending'], ['held', 'Held for review'], ['sent', 'Sent'], ['failed', 'Delivery failed'],
]);
type Message = { id: string; direction: string; visibility: string; text: string; deliveryState?: string };
type Detail = Ticket & { messages: Page<Message>; replyTarget?: ReplyTarget | null; needsBusinessLinkConfirmation?: boolean;
  scopeLocked?: boolean; replyChannel?: 'portal' | 'email' | null };

class ReplyRefreshError extends Error {
  constructor(cause: unknown) {
    super('Could not refresh the conversation after the reply was accepted.', { cause });
  }
}

export function TicketDetails({ id, manage, directory, reply, report, clearError, onTriageChange }: {
  id: string; manage: boolean; directory: boolean; reply: boolean; report: (failure: unknown) => void; clearError: () => void;
  onTriageChange: (id: string, triage: TicketTriage) => void;
}) {
  const path = 'tickets/' + id;
  const [ticket, setTicket] = useState<Detail | null>();
  const [pendingAction, setPendingAction] = useState<'ticket' | 'reply'>();
  const busy = pendingAction !== undefined;
  const inFlight = useRef(false);
  const [notice, setNotice] = useState('');
  const requests = useRequestScope();
  const noteAttempt = useRef<{ text: string; key: string }>(undefined);

  useEffect(() => {
    const scope = requests.current;
    if (!scope) return;
    void call<Detail>(path, undefined, scope).then((detail) => {
      if (!scope.aborted) setTicket(detail);
    }).catch((failure: unknown) => {
      if (isAbortError(failure)) return;
      if (!scope.aborted) setTicket(null);
      report(failure);
    });
  }, [path, report, requests]);

  async function change(action: (scope: AbortSignal) => Promise<void>, replyAction = false) {
    const scope = requests.current;
    if (!scope || scope.aborted || inFlight.current) return;
    inFlight.current = true;
    setPendingAction(replyAction ? 'reply' : 'ticket');
    setNotice('');
    clearError();
    try { await action(scope); }
    catch (error) {
      const accepted = error instanceof ReplyRefreshError;
      const failure = accepted ? error.cause : error;
      // Leaving the ticket cancels its fetches; that is expected. Any other failure is still reported.
      if (isAbortError(failure)) return;
      if (failure instanceof ApiError && failure.status === 403) {
        setTicket(null);
        noteAttempt.current = undefined;
      }
      report(failure);
      if (replyAction && !scope.aborted && !(failure instanceof ApiError && [401, 403].includes(failure.status))) {
        toast.error(accepted ? 'Reply accepted, but the conversation could not refresh.' : 'Could not complete the reply.');
      }
    } finally {
      inFlight.current = false;
      if (!scope.aborted) setPendingAction(undefined);
    }
  }

  function saveTriage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const parsed = ticketPatch.safeParse({ status: values.get('status'), priority: values.get('priority') });
    if (!ticket || !parsed.success || !parsed.data.status || !parsed.data.priority) return;
    const { status, priority } = parsed.data;
    const changed = { ...(status !== ticket.status && { status }), ...(priority !== ticket.priority && { priority }) };
    if (Object.keys(changed).length === 0) return;
    savePatch(changed);
  }

  function savePatch(patch: ReturnType<typeof ticketPatch.parse>, success = '') {
    void change(async (scope) => {
      await call(path, patch, undefined, 'PATCH');
      if (scope.aborted) return;
      const refreshed = await call<Detail>(path, undefined, scope);
      if (scope.aborted) return;
      setTicket((current) => current && { ...refreshed, messages: current.messages });
      onTriageChange(id, triageOf(refreshed));
      setNotice(success);
    });
  }

  function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = new FormData(form).get('note');
    if (typeof text !== 'string' || !text.trim()) { setNotice('Enter a note before saving.'); return; }
    const attempt = noteAttempt.current?.text === text ? noteAttempt.current : { text, key: crypto.randomUUID() };
    noteAttempt.current = attempt;
    void change(async (scope) => {
      await call(path + '/notes', { text, requestKey: attempt.key });
      if (scope.aborted) return;
      const refreshed = await call<Detail>(path, undefined, scope);
      if (scope.aborted) return;
      setTicket(refreshed);
      onTriageChange(id, triageOf(refreshed));
      noteAttempt.current = undefined;
      form.reset();
      setNotice('Internal note added.');
    });
  }

  async function refreshConversation(scope: AbortSignal) {
    const refreshed = await call<Detail>(path, undefined, scope);
    if (!scope.aborted) {
      setTicket(refreshed);
      onTriageChange(id, triageOf(refreshed));
    }
  }

  async function refreshAfterReply(scope: AbortSignal) {
    try {
      await refreshConversation(scope);
    } catch (failure) {
      throw new ReplyRefreshError(failure);
    }
  }

  function more() {
    const cursor = ticket?.messages.nextCursor;
    if (!cursor) return;
    void change(async (scope) => {
      const next = await call<Detail>(pagePath(path, cursor), undefined, scope);
      if (scope.aborted) return;
      setTicket((current) => current && {
        ...next, messages: { items: [...current.messages.items, ...next.messages.items], nextCursor: next.messages.nextCursor },
      });
      onTriageChange(id, triageOf(next));
    });
  }

  if (!ticket) return <Card><CardContent className="grid gap-2">
    <p role="status">{ticket === null ? 'Ticket unavailable.' : 'Loading ticket…'}</p>
    {ticket === null ? <Button variant="outline" className="justify-self-start" disabled={busy}
      onClick={() => void change(refreshConversation)}>Retry ticket</Button> : <Skeleton aria-hidden="true" className="h-24" />}
  </CardContent></Card>;

  return <SectionCard title={ticket.subject} className="min-w-0 [overflow-wrap:anywhere]">
    <div className="grid min-w-0 gap-4">
      <p className="m-0 text-sm text-muted-foreground">{label(ticket.status)} · {label(ticket.priority)} priority</p>
      {ticket.scopeLocked && <><div><StatusBadge tone="info">Portal ticket</StatusBadge></div>
        <PortalTicketScope businessId={ticket.businessId} directory={directory} /></>}
      {manage && <form key={ticket.status + ticket.priority} onSubmit={saveTriage}>
        <fieldset className="flex min-w-0 flex-wrap items-end gap-3" disabled={busy}>
          <FormField label="Status"><NativeSelect name="status" defaultValue={ticket.status}>
            {statuses.map((status) => <option key={status} value={status}>{label(status)}</option>)}
          </NativeSelect></FormField>
          <FormField label="Priority"><NativeSelect name="priority" defaultValue={ticket.priority}>
            {priorities.map((priority) => <option key={priority} value={priority}>{label(priority)}</option>)}
          </NativeSelect></FormField>
          <Button type="submit">Save status and priority</Button>
        </fieldset>
      </form>}
      {manage && <TicketAssignment key={[ticket.businessId, ticket.outletId, ticket.ownerId].join(':')}
        ticket={ticket} directory={directory && !ticket.scopeLocked} busy={busy} save={(patch) => savePatch(patch, 'Ticket assignment saved.')} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 font-semibold">Conversation</h3>
        <Button variant="outline" disabled={busy} onClick={() => void change(refreshConversation)}>Refresh conversation</Button>
      </div>
      {!ticket.messages.items.length && <EmptyState title="No messages yet." />}
      <ol role="list" className="m-0 grid list-none gap-3 p-0">{ticket.messages.items.map((message) => {
        const outbound = message.visibility === 'public' && message.direction === 'outbound';
        const status = outbound && deliveryLabels.get(message.deliveryState ?? '');
        const title = message.visibility === 'staff' ? 'Internal note' : outbound
          ? (message.deliveryState ? 'Email reply' : 'Staff reply') : 'Customer message';
        return <li key={message.id}>
          <article>
            <Card className={message.visibility === 'staff' ? 'bg-muted' : undefined} size="sm">
              <CardContent className="grid gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{title}</strong>
                  {status && <StatusBadge tone={message.deliveryState === 'failed' ? 'danger' : 'neutral'}>{status}</StatusBadge>}
                </div>
                <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{message.text}</p>
              </CardContent>
            </Card>
          </article>
        </li>;
      })}</ol>
      {ticket.messages.nextCursor && <Button variant="outline" className="justify-self-start" disabled={busy} onClick={more}>More messages</Button>}
      {manage && <form onSubmit={addNote}><fieldset disabled={busy} className="grid min-w-0 gap-3">
        <FormField label="Internal note" hint="Visible only to staff.">
          <Textarea name="note" maxLength={4000} required rows={3} />
        </FormField>
        <Button className="justify-self-start" type="submit">Add internal note</Button>
      </fieldset></form>}
      {reply && ticket.replyChannel === 'portal' && <PortalReply path={path} busy={busy} change={(action) => change(action, true)}
        refresh={refreshAfterReply} posted={() => {
          setNotice('Portal reply posted.');
          toast.success('Reply posted to the portal.');
        }} />}
      {reply && ticket.replyChannel !== 'portal' && (ticket.replyTarget ?
        <TicketReply key={ticket.replyTarget.address + ':' + ticket.replyTarget.verified}
          path={path} target={ticket.replyTarget} busy={busy} sending={pendingAction === 'reply'}
          change={(action) => change(action, true)}
          refresh={refreshAfterReply} queued={() => {
            setNotice('Reply queued.');
            toast.success('Email reply queued for delivery.');
          }} /> :
        <p>No reply address is available for this ticket.</p>)}
      {notice && <p role="status">{notice}</p>}
    </div>
  </SectionCard>;
}
