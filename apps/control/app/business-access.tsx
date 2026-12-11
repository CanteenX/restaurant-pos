import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useRequestScope } from './api';
import { useOperationList } from './business-billing';
import { SectionCard } from '@/components/section-card';
import { FormField } from '@/components/form-field';
import { EmptyState } from '@/components/empty-state';
import { StatusBadge } from '@/components/status-badge';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { accountTone, hostedTone, ticketPriorityTone, ticketStatusTone } from './business-tones';
import { FormActions, ListSkeleton, LoadError, Notice, inlinePanel, legendClass, plainList, rowCard, sectionSpacing } from './business-ui';

type Failure = (error: unknown) => void;
type Hosted = { status: 'active' | 'suspended'; version: string; reason?: string };
type Account = { id: string; email: string; status: 'pending' | 'active' | 'revoked' };
type Activation = { account: Account; activationCode: string; expiresAt: string };
type AccessProps = { id: string; manage: boolean; onError: Failure };

export function HostedAccess({ id, name, manage, onError }: AccessProps & { name: string }) {
  const path = 'businesses/' + id + '/hosted-access';
  const [access, setAccess] = useState<Hosted>();
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined);
  const pending = useRef(false);
  const requests = useRequestScope();

  useEffect(() => {
    const controller = new AbortController();
    void call<Hosted>(path, undefined, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setAccess(value);
      setLoadFailed(false);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setAccess(undefined);
      setLoadFailed(true);
      onError(error);
    });
    return () => controller.abort();
  }, [path, refresh, onError]);

  function close() {
    setEditing(false);
    setReason('');
    setConfirmation('');
    attempt.current = undefined;
  }

  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = requests.current;
    if (!access || !signal || signal.aborted || pending.current || confirmation.trim() !== name || !reason.trim()) return;
    const status = access.status === 'active' ? 'suspended' : 'active';
    const body = { status, reason: reason.trim() };
    const fingerprint = JSON.stringify(body);
    const requestKey = attempt.current?.body === fingerprint ? attempt.current.key : crypto.randomUUID();
    attempt.current = { body: fingerprint, key: requestKey };
    pending.current = true;
    setBusy(true);
    setStale(false);
    try {
      const response = await fetch('/api/control/v1/' + path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'if-match': '"' + access.version + '"' },
        body: JSON.stringify({ ...body, requestKey }),
      });
      if (!response.ok) throw new ApiError(response.status);
      if (signal.aborted) return;
      close();
      setAccess(undefined);
      setRefresh((value) => value + 1);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 412) {
        close();
        setStale(true);
        setAccess(undefined);
        setRefresh((value) => value + 1);
      } else {
        if (error instanceof ApiError && error.status === 403) {
          close();
          setAccess(undefined);
          setRefresh((value) => value + 1);
        }
        onError(error);
      }
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const active = access?.status === 'active';
  return <SectionCard aria-label="Hosted access" title="Hosted access" headingLevel={3} aria-busy={!access && !loadFailed}
    className={sectionSpacing}
    actions={access && <StatusBadge tone={hostedTone(access.status)}>{active ? 'Active' : 'Suspended'}</StatusBadge>}>
    {stale && <Notice role="alert" tone="warning" className="mb-3">Access changed in another session. Review the current status before trying again.</Notice>}
    {!access && !loadFailed && <ListSkeleton rows={1} />}
    {loadFailed && !access && <LoadError what="hosted access" />}
    {access && <>
      {access.reason && <p className="m-0 mb-3 text-sm text-muted-foreground">{access.reason}</p>}
      {manage && !editing && <Button variant={active ? 'outline' : 'default'} onClick={() => { setStale(false); setEditing(true); }}>
        {active ? 'Suspend hosted access' : 'Restore hosted access'}
      </Button>}
      {manage && editing && <form onSubmit={change} className={inlinePanel + ' m-0'}><fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
        <legend className={legendClass}>{active ? 'Suspend' : 'Restore'} hosted services for {name}</legend>
        <p className="m-0 text-sm text-muted-foreground">Restaurant billing on the installed POS continues independently.</p>
        <FormField label="Reason"><Input maxLength={240} required value={reason} onChange={(event) => setReason(event.target.value)} /></FormField>
        <FormField label="Confirm business name" hint="Type the business name exactly to confirm.">
          <Input required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
        </FormField>
        <FormActions>
          <Button type="submit" variant={active ? 'destructive-solid' : 'default'} disabled={!reason.trim() || confirmation.trim() !== name}>
            {active ? 'Confirm suspension' : 'Confirm restoration'}
          </Button>
          <Button type="button" variant="outline" onClick={close}>Cancel</Button>
        </FormActions>
      </fieldset></form>}
    </>}
  </SectionCard>;
}

export function PortalContacts({ id, canCreate, manage, onError }: AccessProps & { canCreate: boolean }) {
  const path = 'businesses/' + id + '/portal-accounts';
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState(false);
  const [action, setAction] = useState<{ account: Account; kind: 'reissue' | 'revoke' }>();
  const [activation, setActivation] = useState<{ source: 'create' | 'reissue'; receipt: Activation }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const requests = useRequestScope();
  const { page, more, loading, failed } = useOperationList<Account>(path, refresh, onError);

  async function run(body: { email: string } | { account: Account; kind: 'reissue' | 'revoke' }) {
    if (!('email' in body ? canCreate : manage)) return;
    const signal = requests.current;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true;
    setBusy(true);
    setActivation(undefined);
    try {
      if ('email' in body) {
        const created = await call<Activation>(path, { email: body.email });
        if (!signal.aborted) setActivation({ source: 'create', receipt: created });
      } else if (body.kind === 'reissue') {
        const issued = await call<Activation>(path + '/' + body.account.id + '/reissue', {});
        if (!signal.aborted) setActivation({ source: 'reissue', receipt: issued });
      } else {
        await call(path + '/' + body.account.id + '/revoke', {});
      }
      if (signal.aborted) return;
      setAdding(false);
      setAction(undefined);
      setRefresh((value) => value + 1);
    } catch (error) {
      if (!signal.aborted) onError(error);
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run({ email: String(form.get('email')).trim() });
  }

  const showAdd = canCreate && !adding && !(manage && action);
  return <SectionCard aria-label="Customer contacts" title="Customer contacts" headingLevel={3} aria-busy={!page && !failed}
    className={sectionSpacing} actions={showAdd && <Button size="sm" onClick={() => setAdding(true)}>Add contact</Button>}>
    {!page && !failed && <ListSkeleton rows={2} />}
    {failed && <LoadError what="customer contacts" />}
    {page?.items.length === 0 && <EmptyState title="No portal accounts yet."
      description={canCreate ? 'Add a contact so this business can sign in to the customer portal.' : 'Contacts with customer portal access appear here.'} />}
    {!!page?.items.length && <ul className={plainList}>{page.items.map((account) => <li key={account.id} className={rowCard}>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 break-all text-sm font-medium">{account.email}</span>
        <StatusBadge tone={accountTone(account.status)} className="capitalize">{account.status}</StatusBadge>
      </span>
      {manage && <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { setAdding(false); setAction({ account, kind: 'reissue' }); }}>Reissue activation</Button>
        {account.status !== 'revoked' && <Button variant="destructive" size="sm" disabled={busy}
          onClick={() => { setAdding(false); setAction({ account, kind: 'revoke' }); }}>Revoke access</Button>}
      </div>}
    </li>)}</ul>}
    {page?.nextCursor && <Button variant="outline" size="sm" className="mt-3" disabled={loading} onClick={more}>More contacts</Button>}
    {canCreate && adding && <form onSubmit={create} className={inlinePanel + ' m-0 mt-4'}><fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
      <legend className={legendClass}>New contact</legend>
      <FormField label="Contact email" hint="An activation code appears after the account is created; pass it to the contact.">
        <Input name="email" type="email" maxLength={254} required />
      </FormField>
      <FormActions>
        <Button type="submit">Create portal account</Button>
        <Button type="button" variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
      </FormActions>
    </fieldset></form>}
    {manage && action && <aside className="mt-4 grid gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4">
      <p className="m-0 text-sm">{action.kind === 'reissue' ? 'Reissuing activation signs this contact out.' : 'This contact will lose portal access.'} <span className="font-medium break-all">{action.account.email}</span></p>
      <FormActions>
        <Button variant={action.kind === 'revoke' ? 'destructive-solid' : 'default'} disabled={busy} onClick={() => void run(action)}>Confirm {action.kind}</Button>
        <Button variant="outline" disabled={busy} onClick={() => setAction(undefined)}>Cancel</Button>
      </FormActions>
    </aside>}
    {page && activation && (activation.source === 'create' ? canCreate : manage) && <aside aria-label="New activation" className="mt-4 grid gap-2 rounded-lg border border-success/25 bg-success/10 p-4">
      <p className="m-0 text-sm"><strong>Activation code</strong> for {activation.receipt.account.email}</p>
      <p className="m-0"><code className="inline-block rounded-md border border-border bg-background px-3 py-2 font-mono text-base font-semibold tracking-wider select-all">{activation.receipt.activationCode}</code></p>
      <p className="m-0 text-xs text-muted-foreground">Expires at {new Date(activation.receipt.expiresAt).toLocaleTimeString()}</p>
      <div><Button variant="outline" size="sm" onClick={() => setActivation(undefined)}>Close activation code</Button></div>
    </aside>}
  </SectionCard>;
}

type Ticket = { id: string; subject: string; status: string; priority: string };

export function BusinessTicketHistory({ id, onError }: { id: string; onError: Failure }) {
  const { page, more, loading, failed } = useOperationList<Ticket>('tickets?businessId=' + encodeURIComponent(id), 0, onError);
  return <SectionCard aria-label="Business support tickets" title="Business support tickets" headingLevel={3}
    aria-busy={!page && !failed} className={sectionSpacing}>
    {!page && !failed && <ListSkeleton rows={2} />}
    {failed && <LoadError what="support tickets" />}
    {page?.items.length === 0 && <EmptyState title="No tickets linked to this business." description="Support tickets raised for this business will show up here." />}
    {!!page?.items.length && <ul className={plainList}>{page.items.map((ticket) => <li key={ticket.id} className={rowCard}>
      <strong className="min-w-0 break-words text-sm font-medium">{ticket.subject}</strong>
      <span className="flex items-center gap-2">
        <StatusBadge tone={ticketStatusTone(ticket.status)} className="capitalize">{ticket.status}</StatusBadge>
        <StatusBadge tone={ticketPriorityTone(ticket.priority)} className="capitalize">{ticket.priority}</StatusBadge>
      </span>
    </li>)}</ul>}
    {page?.nextCursor && <Button variant="outline" size="sm" className="mt-3" disabled={loading} onClick={more}>More business tickets</Button>}
  </SectionCard>;
}
