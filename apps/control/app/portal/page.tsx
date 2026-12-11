'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, call, useRequestScope } from '../api';
import { PortalFeedbackProvider, PortalNotice, usePortalFeedback } from '../portal-feedback';
import { Downloads, Invoices, Outlets, PortalTickets } from './sections';

type Principal = { accountId: string; businessId: string; email: string };
type Summary = {
  business: { id: string; displayName: string };
  hostedStatus: 'active' | 'suspended';
  supportEmail: string;
  paymentInstructions: string;
};
const tabs = ['Invoices', 'Outlets', 'Downloads', 'Tickets'] as const;
type Tab = typeof tabs[number];

export default function CustomerPortal() {
  return <PortalFeedbackProvider><PortalShell /></PortalFeedbackProvider>;
}

function PortalShell() {
  const [account, setAccount] = useState<Principal | null>();
  const [activating, setActivating] = useState(false);
  const feedback = usePortalFeedback();
  const { fail, clear } = feedback;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const requests = useRequestScope();
  const expire = useCallback(() => setAccount(null), []);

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
      if (!scope.aborted) expire();
    });
  }

  return <>
    <header className="masthead">
      <div className="brand"><b aria-hidden="true">N</b><span>Nventra <small>Customer portal</small></span></div>
      {account && <button type="button" disabled={busy} onClick={signOut}>Sign out</button>}
    </header>
    <main>
      <PortalNotice />
      {account ? <CustomerWorkspace key={account.accountId} onExpired={expire} /> : account === null ?
        <section className="signin">
          <h1>{activating ? 'Activate portal account' : 'Customer portal sign-in'}</h1>
          <form key={activating ? 'activation' : 'credentials'} method="post" onSubmit={submit}>
            <fieldset disabled={busy}>
              {activating ? <label>Activation code<input name="code" type="password" autoComplete="off" maxLength={43} required /></label> :
                <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>}
              <label>Password<input name="password" type="password" autoComplete={activating ? 'new-password' : 'current-password'}
                minLength={activating ? 12 : undefined} maxLength={72} required /></label>
              <div className="actions">
                <button className="primary">{activating ? 'Set password' : 'Sign in'}</button>
                <button type="button" onClick={() => { setActivating(!activating); clear(); }}>
                  {activating ? 'Back to sign-in' : 'Activate account'}
                </button>
              </div>
            </fieldset>
          </form>
        </section> : <p>Checking customer session…</p>}
    </main>
  </>;
}

function CustomerWorkspace({ onExpired }: { onExpired: () => void }) {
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
      if (value.hostedStatus === 'suspended') setTab('Invoices');
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setSummaryFailed(true);
      showError(failure);
    });
    return () => controller.abort();
  }, [revision, showError]);

  useEffect(() => {
    if (!retryFocus.current || (!summary && !summaryFailed)) return;
    retryFocus.current = false;
    if (document.activeElement !== loadingRegion.current && document.activeElement !== document.body) return;
    if (summary) heading.current?.focus();
    else loadingRegion.current?.querySelector('button')?.focus();
  }, [summary, summaryFailed]);

  const active = summary?.hostedStatus === 'active';
  return <>
    {!summary ? <section ref={loadingRegion} tabIndex={-1} className="detail">
      {!summaryFailed && <p>Checking hosted access…</p>}
      {summaryFailed && <button type="button" onClick={retrySummary}>Retry</button>}
    </section> : <>
      <h1 ref={heading} tabIndex={-1}>{summary.business.displayName}</h1>
      {summary.hostedStatus === 'suspended' && <aside aria-label="Hosted access suspended">
        <h2>Hosted access suspended</h2>
        <p>{summary.paymentInstructions}</p>
        <p>Contact support at <a href={'mailto:' + summary.supportEmail}>{summary.supportEmail}</a>.</p>
      </aside>}
      <nav className="actions staff-workspace-nav" aria-label="Customer workspace">
        {(active ? tabs : ['Invoices'] as const).map((name) => <button key={name} type="button"
          aria-pressed={name === tab} onClick={() => { setTab(name); clear(); }}>{name}</button>)}
        <button type="button" onClick={refreshAccess}>Refresh access</button>
      </nav>
      {tab === 'Invoices' && <Invoices onError={showError} />}
      {active && tab === 'Outlets' && <Outlets onError={paidError} />}
      {active && tab === 'Downloads' && <Downloads onError={paidError} />}
      {active && tab === 'Tickets' && <PortalTickets onError={paidError} />}
    </>}
  </>;
}
