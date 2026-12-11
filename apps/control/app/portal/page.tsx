'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useRequestScope } from '../api';
import { PortalFeedbackProvider, PortalNotice, usePortalFeedback } from '../portal-feedback';
import { Downloads, Invoices, Outlets, PortalTickets } from './sections';
import { ChevronDownIcon, Loader2Icon, LogOutIcon } from 'lucide-react';
import { AuthCard } from '@/components/auth-layout';
import { SimpleShell } from '@/components/simple-shell';
import { FormField } from '@/components/form-field';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { ControlPasswordInput as PasswordInput } from '@nventra/ui/components/password-input';
import { SectionCard } from '@/components/section-card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@nventra/ui/components/dropdown-menu';

type Principal = { accountId: string; businessId: string; email: string };
type Summary = {
  business: { id: string; displayName: string };
  hostedStatus: 'active' | 'suspended';
  supportEmail: string;
  paymentInstructions: string;
};
const tabs = ['Invoices', 'Outlets', 'Downloads', 'Tickets'] as const;
const PRODUCT = 'Customer portal';
type Tab = typeof tabs[number];

export default function CustomerPortal() {
  return <PortalFeedbackProvider><PortalShell /></PortalFeedbackProvider>;
}

function PortalShell() {
  const [account, setAccount] = useState<Principal | null>();
  const [businessName, setBusinessName] = useState<string>();
  const [activating, setActivating] = useState(false);
  const feedback = usePortalFeedback();
  const { fail, clear } = feedback;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const signInEmail = useRef<HTMLInputElement>(null);
  const focusAfterSignOut = useRef(false);
  const requests = useRequestScope();
  const expire = useCallback(() => {
    setAccount(null);
    setBusinessName(undefined);
  }, []);

  useEffect(() => {
    const scope = requests.current;
    if (!scope) return;
    void call<Principal>('portal/session', undefined, scope).then((value) => {
      if (!scope.aborted) setAccount(value);
    }).catch((failure: unknown) => {
      if (scope.aborted) return;
      setAccount(null);
      if (!(failure instanceof ApiError && failure.status === 401)) fail(failure, 'The customer portal is unavailable.');
    });
  }, [requests, fail]);

  useEffect(() => {
    if (account !== null || busy || !focusAfterSignOut.current) return;
    focusAfterSignOut.current = false;
    signInEmail.current?.focus();
  }, [account, busy]);

  async function run(work: (scope: AbortSignal) => Promise<void>) {
    const scope = requests.current;
    if (!scope || scope.aborted || pending.current) return;
    pending.current = true;
    setBusy(true);
    clear();
    try { await work(scope); }
    catch (failure) {
      if (!scope.aborted) fail(failure, account ? 'Sign-out could not be completed.' :
        activating ? 'Activation failed. Check your code.' : 'Sign-in failed. Check your email and password.');
    } finally {
      pending.current = false;
      if (!scope.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = form.get('password');
    const body = activating ? { code: String(form.get('code')).trim(), password } :
      { email: String(form.get('email')).trim(), password };
    void run(async (scope) => {
      const value = await call<Principal>(activating ? 'portal/activate' : 'portal/session', body);
      if (!scope.aborted) {
        setAccount(value);
        setActivating(false);
      }
    });
  }

  function signOut() {
    void run(async (scope) => {
      try { await call('portal/logout', {}); }
      catch (failure) {
        if (!(failure instanceof ApiError && failure.status === 401)) throw failure;
      }
      if (!scope.aborted) {
        focusAfterSignOut.current = true;
        expire();
      }
    });
  }

  // One frame for every state, so PortalNotice's live regions stay mounted
  // from the first render (see portal-feedback.tsx).
  return <SimpleShell product={account ? businessName ?? PRODUCT : PRODUCT} centered={!account} notice={<PortalNotice />}
    account={account && <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" className="shrink-0" />} disabled={busy}>
        Customer account <ChevronDownIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="motion-reduce:animate-none">
        <DropdownMenuItem onClick={signOut}><LogOutIcon aria-hidden="true" />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}>
    {account ? <CustomerWorkspace key={account.accountId} onExpired={expire} onBusinessName={setBusinessName} />
      : account === undefined ? <p className="m-0 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2Icon aria-hidden="true" className="size-4 motion-safe:animate-spin" />Checking customer session…
      </p> : <AuthCard title={activating ? 'Activate portal account' : 'Customer portal sign-in'}
        description={activating ? 'Enter the activation code from Nventra support and choose a password.'
          : 'View invoices, outlets, downloads and support tickets for your business.'}>
        <form key={activating ? 'activation' : 'credentials'} method="post" onSubmit={submit} className="m-0">
          <fieldset disabled={busy} className="m-0 grid min-w-0 gap-5 border-0 p-0">
            {activating ? <FormField label="Activation code" hint="The one-time code Nventra support sent you.">
              <Input className="border-muted-foreground focus-visible:ring-ring" name="code" type="password" autoComplete="off" maxLength={43} required />
            </FormField> : <FormField label="Email">
              <Input ref={signInEmail} className="border-muted-foreground focus-visible:ring-ring" name="email" type="email" autoComplete="username" maxLength={254} placeholder="you@business.com" required />
            </FormField>}
            <FormField label="Password" hint={activating ? 'At least 12 characters.' : undefined}>
              <PasswordInput className="border-muted-foreground focus-visible:ring-ring" name="password" autoComplete={activating ? 'new-password' : 'current-password'}
                minLength={activating ? 12 : undefined} maxLength={72} required />
            </FormField>
            <div className="grid gap-2">
              <Button type="submit" size="lg" className="w-full">
                {busy && <Loader2Icon aria-hidden="true" className="motion-safe:animate-spin" />}{activating ? 'Set password' : 'Sign in'}
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => { setActivating(!activating); clear(); }}>
                {activating ? 'Back to sign-in' : 'Activate account'}
              </Button>
            </div>
          </fieldset>
        </form>
      </AuthCard>}
  </SimpleShell>;
}

function CustomerWorkspace({ onExpired, onBusinessName }: {
  onExpired: () => void;
  onBusinessName: (name: string) => void;
}) {
  const [summary, setSummary] = useState<Summary>();
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Tab>('Invoices');
  const [summaryFailed, setSummaryFailed] = useState(false);
  const { fail, clear } = usePortalFeedback();
  const refreshAccess = useCallback(() => {
    setSummary(undefined);
    setSummaryFailed(false);
    clear();
    setRevision((next) => next + 1);
  }, [clear]);

  const loadingRegion = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRef(false);
  // The Retry button unmounts while access is rechecked: park focus on its section, then move it to the
  // loaded heading (or back to a failed Retry) once the check settles, unless the user moved elsewhere.
  function retrySummary() {
    retryFocus.current = true;
    loadingRegion.current?.focus();
    refreshAccess();
  }

  const showError = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) return onExpired();
    fail(failure);
  }, [onExpired, fail]);
  const paidError = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 403) {
      setTab('Invoices');
      setSummary(undefined);
      setSummaryFailed(false);
      setRevision((next) => next + 1);
    }
    showError(failure);
  }, [showError]);

  useEffect(() => {
    const controller = new AbortController();
    void call<Summary>('portal/summary', undefined, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setSummary(value);
      onBusinessName(value.business.displayName);
      if (value.hostedStatus === 'suspended') setTab('Invoices');
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setSummaryFailed(true);
      showError(failure);
    });
    return () => controller.abort();
  }, [revision, showError, onBusinessName]);

  useEffect(() => {
    if (!retryFocus.current || (!summary && !summaryFailed)) return;
    retryFocus.current = false;
    if (document.activeElement !== loadingRegion.current && document.activeElement !== document.body) return;
    if (summary) heading.current?.focus();
    else loadingRegion.current?.querySelector('button')?.focus();
  }, [summary, summaryFailed]);

  const active = summary?.hostedStatus === 'active';
  return <div className="grid min-w-0 gap-4 sm:gap-6">
    {!summary ? <SectionCard ref={loadingRegion} tabIndex={-1} aria-label="Hosted access">
      {!summaryFailed && <p className="m-0 text-sm text-muted-foreground">Checking hosted access…</p>}
      {summaryFailed && <Button variant="outline" onClick={retrySummary}>Retry</Button>}
    </SectionCard> : <>
      <h1 ref={heading} tabIndex={-1} className="m-0 text-2xl font-semibold tracking-tight wrap-anywhere">
        {summary.business.displayName}
      </h1>
      {summary.hostedStatus === 'suspended' && <SectionCard title="Hosted access suspended" role="complementary" contentClassName="space-y-2 text-sm">
        <p className="m-0">{summary.paymentInstructions}</p>
        <p className="m-0">Contact support at <a className="font-medium text-primary underline underline-offset-4 wrap-anywhere"
          href={'mailto:' + summary.supportEmail}>{summary.supportEmail}</a>.</p>
      </SectionCard>}
      <nav className="flex flex-wrap gap-2" aria-label="Customer workspace">
        {(active ? tabs : ['Invoices'] as const).map((name) => <Button key={name}
          variant={name === tab ? 'default' : 'outline'} aria-pressed={name === tab}
          onClick={() => { setTab(name); clear(); }}>{name}</Button>)}
        <Button variant="ghost" className="sm:ml-auto" onClick={refreshAccess}>Refresh access</Button>
      </nav>
      {tab === 'Invoices' && <Invoices onError={showError} />}
      {active && tab === 'Outlets' && <Outlets onError={paidError} />}
      {active && tab === 'Downloads' && <Downloads onError={paidError} />}
      {active && tab === 'Tickets' && <PortalTickets onError={paidError} />}
    </>}
  </div>;
}
