'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { controlPermissionSatisfied } from '@nventra/types/dist/permissions';
import { ApiError, call, pagePath, useRequestScope, type Page, type Session } from './api';
import { OutletPlans } from './outlet-plans';
import { BusinessBilling, OverdueInvoices, UpcomingRenewals, type BillingAttempts } from './business-billing';
import { BusinessTicketHistory, HostedAccess, PortalContacts } from './business-access';
import { Building2Icon, CalendarClockIcon, Loader2Icon, PlusIcon, ReceiptTextIcon, StoreIcon } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { FormField } from '@/components/form-field';
import { PageHeader } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';

type Business = { id: string; displayName: string; legalName: string; archived: boolean };
type Outlet = { id: string; displayName: string; timeZone: string; archived: boolean };
type Fail = (failure: unknown) => void;
const empty = { items: [], nextCursor: null };

function Directory<T extends Business | Outlet>({ path, name, onSelect, onError, allowCreate, selectedId }: {
  path: string; name: 'business' | 'outlet'; onSelect: (item: T) => void; onError: Fail; allowCreate: boolean; selectedId?: string;
}) {
  const [page, setPage] = useState<Page<T>>(empty);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void call<Page<T>>(path, undefined, controller.signal).then(setPage).catch((failure) => {
      if (!controller.signal.aborted) onError(failure);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, onError]);
  const requests = useRequestScope();
  const [creating, setCreating] = useState(false);
  const [creationUnconfirmed, setCreationUnconfirmed] = useState(false);
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const scope = requests.current;
    if (!scope || scope.aborted || creationUnconfirmed) return;
    const form = event.currentTarget;
    setLoading(true);
    try {
      const record = await call<T>(path, Object.fromEntries(new FormData(form)));
      if (scope.aborted) return;
      setPage((current) => ({ ...current, items: [...current.items, record] }));
      setCreating(false);
      onSelect(record);
    } catch (failure) {
      if (scope.aborted) return;
      const unconfirmed = !(failure instanceof ApiError) || failure.status === 408 || failure.status >= 500;
      if (unconfirmed) {
        setCreationUnconfirmed(true);
        setCreating(false);
      } else {
        onError(failure);
      }
    } finally { if (!scope.aborted) setLoading(false); }
  }
  async function more() {
    const scope = requests.current;
    if (!scope || scope.aborted) return;
    setLoading(true);
    try {
      const next = await call<Page<T>>(pagePath(path, page.nextCursor), undefined, scope);
      if (!scope.aborted) {
        setPage({ items: [...new Map([...page.items, ...next.items].map((item) => [item.id, item])).values()], nextCursor: next.nextCursor });
      }
    } catch (failure) { if (!scope.aborted) onError(failure); } finally { if (!scope.aborted) setLoading(false); }
  }
  const label = name === 'business' ? 'Businesses' : 'Outlets';
  return <section aria-label={label} className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
    <h2 className="m-0 flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold">
      {name === 'business' ? <Building2Icon aria-hidden="true" className="size-4 text-muted-foreground" />
        : <StoreIcon aria-hidden="true" className="size-4 text-muted-foreground" />}{label}
    </h2>
    <div className="grid gap-3 p-3">
      {page.items.length > 0 && <ul className="m-0 grid list-none gap-1 p-0">{page.items.map((item) => <li key={item.id}>
        <button type="button" data-slot="directory-item" aria-pressed={selectedId === item.id} onClick={() => onSelect(item)}
          className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm [overflow-wrap:anywhere] transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40 aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-accent-foreground">
          {item.displayName}{item.archived && <StatusBadge>Archived</StatusBadge>}
        </button>
      </li>)}</ul>}
      {loading ? <p role="status" className="m-0 flex items-center gap-2 px-1 text-sm text-muted-foreground">
        <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />Loading…
      </p> : page.items.length === 0 && <EmptyState title={'No ' + label.toLowerCase() + ' yet.'} className="py-6" />}
      {page.nextCursor !== null && <Button variant="outline" size="sm" disabled={loading} onClick={more}>More {label.toLowerCase()}</Button>}
      {allowCreate && !creating && <Button variant="outline" size="sm" disabled={loading || creationUnconfirmed}
        onClick={() => setCreating(true)}><PlusIcon aria-hidden="true" />Add {name}</Button>}
      {creationUnconfirmed && <p role="alert"
        className="m-0 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-foreground">
        Reload the directory and check whether it was created before submitting again.</p>}
      {creating && <form onSubmit={add} className="m-0 rounded-lg border border-border bg-muted/40 p-3">
        <fieldset disabled={loading} className="m-0 grid min-w-0 gap-3 border-0 p-0">
          <FormField label="Display name"><Input name="displayName" maxLength={160} required /></FormField>
          {name === 'business' ? <FormField label="Legal name"><Input name="legalName" maxLength={160} required /></FormField> :
            <FormField label="Time zone"><Input name="timeZone" placeholder="Asia/Kolkata" maxLength={64} required /></FormField>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm">Save {name}</Button>
            <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>Cancel</Button>
          </div>
        </fieldset>
      </form>}
    </div>
  </section>;
}

export function Dashboard({ session, onExpired, billingAttempts }: { session: Session; onExpired: () => void; billingAttempts: BillingAttempts }) {
  const [business, setBusiness] = useState<Business>();
  const [outlet, setOutlet] = useState<Outlet>();
  const [notice, setNotice] = useState('');
  const [queue, setQueue] = useState<'overdue' | 'renewals'>();
  const [renewalRefresh, setRenewalRefresh] = useState(0);
  const [billingRefresh, setBillingRefresh] = useState(0);
  const [billingBlocked, setBillingBlocked] = useState(false);
  const requests = useRequestScope();
  const can = (key: Parameters<typeof controlPermissionSatisfied>[1]) => controlPermissionSatisfied(session.grants, key);
  const onError = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) return onExpired();
    setNotice(failure instanceof ApiError && failure.status === 403 ? 'This action requires permission and recent verification.' :
      failure instanceof ApiError && failure.status === 409 ? 'These details conflict with an existing record.' :
      'The request could not be completed. Check the details and try again.');
  }, [onExpired]);
  const onBillingReadError = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 403) {
      billingAttempts.current.clear();
      setBillingBlocked(true);
    }
    onError(failure);
  }, [billingAttempts, onError]);
  const canReadBilling = !billingBlocked && can('cc.billing.read');
  const selection = useRef(0);
  function openBusiness(item: Business) {
    selection.current += 1;
    setBusiness(item);
    setOutlet(undefined);
    setNotice('');
  }
  function openOutlet(item: Outlet) { setOutlet(item); setNotice(''); }
  async function openQueuedBusiness(id: string) {
    const signal = requests.current;
    if (!signal || signal.aborted) return;
    const intent = ++selection.current;
    try {
      const item = await call<Business>('businesses/' + id, undefined, signal);
      if (!signal.aborted && intent === selection.current) openBusiness(item);
    } catch (failure) { if (!signal.aborted && intent === selection.current) onError(failure); }
  }

  return <>
    <PageHeader title="Client operations" description="Businesses, outlets, service plans and billing."
      actions={<>
        {canReadBilling && <Button variant={queue === 'overdue' ? 'secondary' : 'outline'} aria-expanded={queue === 'overdue'}
          onClick={() => setQueue(queue === 'overdue' ? undefined : 'overdue')}><ReceiptTextIcon aria-hidden="true" />Overdue invoices</Button>}
        {can('cc.plan.read') && <Button variant={queue === 'renewals' ? 'secondary' : 'outline'} aria-expanded={queue === 'renewals'}
          onClick={() => setQueue(queue === 'renewals' ? undefined : 'renewals')}><CalendarClockIcon aria-hidden="true" />Upcoming renewals</Button>}
      </>} />
    {notice && <div role="alert"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive-foreground">
      {notice} <Button variant="ghost" size="sm" onClick={() => setNotice('')}>Dismiss</Button>
    </div>}
    {queue === 'overdue' && canReadBilling && <div className="mb-6">
      <OverdueInvoices businessId={business?.id} onError={onBillingReadError} refresh={billingRefresh} openBusiness={openQueuedBusiness} /></div>}
    {queue === 'renewals' && can('cc.plan.read') && <div className="mb-6">
      <UpcomingRenewals businessId={business?.id} onError={onError} refresh={renewalRefresh} openBusiness={openQueuedBusiness} /></div>}
    {can('cc.business.read') ? <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[17rem_17rem_minmax(0,1fr)]">
      <Directory<Business> path="businesses" name="business" selectedId={business?.id} onSelect={openBusiness} onError={onError} allowCreate={can('cc.business.manage')} />
      {business && <Directory<Outlet> key={business.id} path={'businesses/' + business.id + '/outlets'}
        name="outlet" selectedId={outlet?.id} onSelect={openOutlet} onError={onError} allowCreate={!business.archived && can('cc.business.manage')} />}
      <section className="min-w-0 rounded-xl border border-border bg-card p-5 shadow-xs md:col-span-2 xl:col-span-1 xl:col-start-3">
        {outlet ? <><h2 className="m-0 text-lg font-semibold tracking-tight">{outlet.displayName}</h2>
          <p className="m-0 mt-1 mb-5 text-sm text-muted-foreground">{business?.displayName} · {outlet.timeZone}</p>
          {can('cc.plan.read') && <OutletPlans key={outlet.id} outletId={outlet.id} onError={onError} onSaved={() => { setNotice(''); setRenewalRefresh((value) => value + 1); }}
            allowManage={!business?.archived && !outlet.archived && can('cc.plan.manage')} verifiedAt={session.verifiedAt} />}
        </> : business ? <><h2 className="m-0 text-lg font-semibold tracking-tight">{business.displayName}</h2>
          <p className="m-0 mt-1 text-sm text-muted-foreground">{business.legalName}</p>
          <p className="m-0 mt-3 mb-5 text-sm">Choose an outlet to see its service plan.</p>
        </> : <EmptyState icon={<Building2Icon />} title="Choose a business to find its outlets." />}
        {business && can('cc.hosted.read') && <HostedAccess key={'access-' + business.id} id={business.id} name={business.displayName}
          manage={can('cc.hosted.manage') && !business.archived} onError={onError} />}
        {business && can('cc.portal.read') && <PortalContacts key={'contacts-' + business.id} id={business.id}
          canCreate={can('cc.portal.create') && !business.archived}
          manage={can('cc.portal.manage') && !business.archived} onError={onError} />}
        {business && can('cc.ticket.read') && <BusinessTicketHistory key={'tickets-' + business.id} id={business.id} onError={onError} />}
        {business && canReadBilling && <BusinessBilling key={business.id} id={business.id} attempts={billingAttempts}
          manage={can('cc.billing.manage') && !business.archived} onError={onError} onReadError={onBillingReadError}
          onChanged={() => setBillingRefresh((value) => value + 1)} />}
      </section>
    </div> : <EmptyState title="Your current permissions do not include the client registry." />}
  </>;
}
