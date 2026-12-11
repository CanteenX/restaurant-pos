'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call, pagePath, useRequestScope, type Page } from './api';
import { SectionCard } from '@/components/section-card';
import { FormField } from '@/components/form-field';
import { EmptyState } from '@/components/empty-state';
import { StatusBadge } from '@/components/status-badge';
import { TableRegion } from '@/components/data-table';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { NativeSelect } from '@nventra/ui/components/native-select';
import { Skeleton } from '@nventra/ui/components/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nventra/ui/components/table';
import { termTone } from './business-tones';
import { FormActions, Notice, plainList, rowCard, sectionSpacing } from './business-ui';

type Plan = { code: string; version: number; label: string };
type Term = { id: string; operation: 'assign' | 'renew' | 'cancel'; startsAt: string | null; endsAt: string | null; planCode: string | null; planVersion: number | null };
const operationLabels = { assign: 'Assigned', renew: 'Renewed', cancel: 'Cancelled' };
const day = (value: Date) => value.toISOString().slice(0, 10);
const dateLabel = (value: string | null) => value ? day(new Date(value)) : '—';

export function OutletPlans({ outletId, verifiedAt, allowManage, onError, onSaved }: {
  outletId: string; verifiedAt: string; allowManage: boolean; onError: (failure: unknown) => void; onSaved: () => void;
}) {
  const path = 'outlets/' + outletId + '/service-plans';
  const [catalog, setCatalog] = useState<Plan[]>();
  const [history, setHistory] = useState<Page<Term>>();
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(Date.now);
  const requests = useRequestScope();
  const attempt = useRef<{ body: string; key: string }>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([call<Plan[]>('plans', undefined, controller.signal), call<Page<Term>>(path, undefined, controller.signal)])
      .then(([plans, terms]) => { setCatalog(plans); setHistory(terms); })
      .catch((failure: unknown) => { if (!controller.signal.aborted) onError(failure); });
    return () => controller.abort();
  }, [path, onError]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const latest = history?.items[0];
  const ending = latest?.endsAt;
  const operation = ending ? 'renew' : 'assign';
  const today = day(new Date(clock));
  const earliestRenewal = ending && day(new Date(Math.ceil(Date.parse(ending) / 86_400_000) * 86_400_000));
  const recommendedStart = earliestRenewal && earliestRenewal > today ? earliestRenewal : today;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const scope = requests.current;
    if (!scope || scope.aborted) return;
    const values = new FormData(event.currentTarget);
    const [planCode, planVersion] = String(values.get('plan')).split(':');
    const startsAt = new Date(String(values.get('starts'))).toISOString();
    const endsAt = new Date(String(values.get('ends'))).toISOString();
    const change = { planCode, planVersion: Number(planVersion), startsAt, endsAt };
    const body = JSON.stringify([operation, change]);
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    try {
      await call<Term>(path + '/' + operation, { ...change, requestKey: attempt.current.key });
      if (scope.aborted) return;
      const latestHistory = await call<Page<Term>>(path, undefined, scope);
      if (scope.aborted) return;
      setHistory(latestHistory);
      attempt.current = undefined;
      onSaved();
    } catch (failure) { if (!scope.aborted) onError(failure); } finally { if (!scope.aborted) setBusy(false); }
  }

  async function more() {
    const scope = requests.current;
    if (!history || !scope || scope.aborted) return;
    setBusy(true);
    try {
      const next = await call<Page<Term>>(pagePath(path, history.nextCursor), undefined, scope);
      if (!scope.aborted) setHistory({ items: [...history.items, ...next.items], nextCursor: next.nextCursor });
    } catch (failure) { if (!scope.aborted) onError(failure); } finally { if (!scope.aborted) setBusy(false); }
  }

  if (!catalog || !history) return <div className={sectionSpacing} aria-busy="true">
    <p role="status" className="sr-only">Loading service plans…</p>
    <div aria-hidden="true" data-slot="plans-skeleton" className="grid gap-3">
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  </div>;
  const changeLabel = operation === 'assign' ? 'Assign service plan' : 'Renew service plan';
  return <>
    {ending && Date.parse(ending) > clock && <aside aria-label="Upcoming renewal" className={sectionSpacing}><Notice>
      <h3 className="m-0 mb-1 text-sm font-semibold">Upcoming renewal</h3>
      <p className="m-0 text-sm">Term ends <time dateTime={ending} className="font-medium">{dateLabel(ending)} UTC</time>.</p>
    </Notice></aside>}
    {allowManage && (clock - Date.parse(verifiedAt) <= 600_000 ?
      <SectionCard className={sectionSpacing} title={changeLabel} headingLevel={3}
        description={operation === 'assign' ? 'Choose a plan and the dates its service term runs.' : 'Extend this outlet with a new service term.'}>
        <form key={latest?.id ?? 'initial'} onSubmit={save}><fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
          <FormField label="Plan"><NativeSelect name="plan" required defaultValue={latest?.planCode ? latest.planCode + ':' + latest.planVersion : ''}>
            <option value="" disabled>Choose a plan</option>
            {catalog.map((plan) => <option key={plan.code + ':' + plan.version} value={plan.code + ':' + plan.version}>{plan.label} · v{plan.version}</option>)}
          </NativeSelect></FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Starts on"><Input type="date" name="starts" defaultValue={recommendedStart} required /></FormField>
            <FormField label="Ends on" hint="Dates start at midnight UTC."><Input type="date" name="ends" required /></FormField>
          </div>
          <FormActions><Button type="submit">{operation === 'assign' ? 'Assign plan' : 'Renew plan'}</Button></FormActions>
        </fieldset></form>
      </SectionCard> : <Notice tone="warning" className={sectionSpacing}>Sign in again to change service plans.</Notice>)}
    <details className={sectionSpacing + ' group rounded-xl border border-border bg-card shadow-xs'}>
      <summary className="cursor-pointer rounded-xl px-5 py-3 text-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">Plan catalog</summary>
      <ul className={plainList + ' border-t border-border px-5 py-4'}>{catalog.map((plan) =>
        <li key={plan.code + ':' + plan.version} className={rowCard}>
          <span className="text-sm font-medium">{plan.label}</span><StatusBadge>{'v' + plan.version}</StatusBadge>
        </li>)}</ul>
    </details>
    <SectionCard className={sectionSpacing} title="Plan history" headingLevel={3}>
      {history.items.length ? <TableRegion label="Plan history table"><Table>
        <TableHeader><TableRow><TableHead scope="col">Change</TableHead><TableHead scope="col">Plan</TableHead>
          <TableHead scope="col">Starts (UTC)</TableHead><TableHead scope="col">Ends (UTC)</TableHead></TableRow></TableHeader>
        <TableBody>{history.items.map((term) => <TableRow key={term.id}>
          <TableCell><StatusBadge tone={termTone(term.operation)}>{operationLabels[term.operation]}</StatusBadge></TableCell>
          <TableCell className="font-medium">{catalog.find((plan) => plan.code === term.planCode && plan.version === term.planVersion)?.label ?? term.planCode ?? '—'}</TableCell>
          <TableCell className="tabular-nums">{dateLabel(term.startsAt)}</TableCell><TableCell className="tabular-nums">{dateLabel(term.endsAt)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></TableRegion> : <EmptyState title="No service plan history yet."
        description={allowManage ? 'Assign a plan above to start this outlet\'s service term.' : 'Assigned and renewed plans appear here.'} />}
      {history.nextCursor !== null && <Button variant="outline" size="sm" className="mt-3" disabled={busy} onClick={more}>More plan history</Button>}
    </SectionCard>
  </>;
}
