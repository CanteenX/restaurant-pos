'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { visibleSections } from './team-permissions';
import { Team } from './team';
import { Dashboard } from './dashboard';
import { AuditLog } from './audit-log';
import { Helpdesk } from './helpdesk';
import { call, ApiError, type Session } from './api';
import { Building2Icon, LifeBuoyIcon, Loader2Icon, LogOutIcon, ScrollTextIcon, ShieldCheckIcon, UserRoundIcon, UsersIcon } from 'lucide-react';
import { AppShell, NavButton } from '@/components/app-shell';
import { AuthLayout, AuthMessage } from '@/components/auth-layout';
import { EmptyState } from '@/components/empty-state';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { CredentialFields, EnrolmentKey, FactorFields, RecoveryCodeList } from './staff-sign-in';

type Challenge = { challenge: string; enrollmentSecret?: string; invited?: boolean };
const PRODUCT = 'Control Center';
const sectionIcons: Record<string, ReactNode> = {
  'Client operations': <Building2Icon aria-hidden="true" />, Helpdesk: <LifeBuoyIcon aria-hidden="true" />,
  'Audit log': <ScrollTextIcon aria-hidden="true" />, Team: <UsersIcon aria-hidden="true" />, Roles: <ShieldCheckIcon aria-hidden="true" />,
};

export default function ControlCenter() {
  const [session, setSession] = useState<Session | null>();
  const [challenge, setChallenge] = useState<Challenge>();
  const [codes, setCodes] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [workspace, setWorkspace] = useState('Client operations');
  const [invitation, setInvitation] = useState<string>();
  // Email typed at sign-in; only labels the authenticator entry in the enrolment QR code.
  const [account, setAccount] = useState('');
  const [proofOpen, setProofOpen] = useState(false);
  const proofFocusTarget = useRef<HTMLInputElement | null>(null);
  const available = visibleSections(session?.grants ?? []);
  const active = available.find(([name]) => name === workspace)?.[0] ?? available[0]?.[0];

  const billingAttempts = useRef(new Map<string, string>());
  const expire = useCallback(() => {
    billingAttempts.current.clear();
    setAccount('');
    setProofOpen(false);
    setSession(null);
  }, []);

  useEffect(() => {
    const fragment = window.location.hash;
    if (fragment) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      const token = new URLSearchParams(fragment.slice(1)).get('token');
      if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) queueMicrotask(() => setInvitation(token));
    }
    const controller = new AbortController();
    void call<Session>('staff/session', undefined, controller.signal).then(setSession).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setSession(null);
      if (!(failure instanceof ApiError && failure.status === 401)) setError('Control Center is unavailable.');
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!proofOpen) return;
    proofFocusTarget.current?.focus();
    proofFocusTarget.current = null;
  }, [proofOpen]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    // Never send an enrollment proof the user cannot see: reveal it instead.
    if (!challenge && !invitation && values.get('proof') && !proofOpen) {
      const proof = event.currentTarget.elements.namedItem('proof');
      if (proof instanceof HTMLInputElement) proofFocusTarget.current = proof;
      setProofOpen(true);
      return;
    }
    setError('');
    setBusy(true);
    try {
      if (!challenge) {
        if (invitation) {
          const accepted = await call<Challenge>('staff/users/invite/accept', { token: invitation,
            password: values.get('password'), name: values.get('name') || undefined });
          setChallenge({ ...accepted, invited: true });
          setInvitation(undefined);
          return;
        }
        const proof = values.get('proof');
        setAccount(String(values.get('email') ?? ''));
        setChallenge(await call<Challenge>('staff/session/challenge', {
          email: values.get('email'), password: values.get('password'), ...(proof ? { enrollmentProof: proof } : {}),
        }));
        return;
      }
      const result = await call<{ recoveryCodes?: string[] }>(
        challenge.enrollmentSecret ? 'staff/enrollment' : 'staff/session/verify',
        { challenge: challenge.challenge, code: values.get('code') },
      );
      setChallenge(undefined);
      setAccount('');
      setCodes(result.recoveryCodes);
      setSession(await call<Session>('staff/session'));
    } catch {
      setError(challenge ? 'Verification failed.' : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setError('');
    try {
      await call('staff/session/logout', {});
      expire();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expire();
      else setError('Sign-out failed. Try again.');
    }
  }

  if (codes) return <AuthLayout product={PRODUCT} title="Recovery codes" wide
    description="Save these codes securely. Each can be used once in place of an authenticator code.">
    {error && <AuthMessage>{error}</AuthMessage>}
    <RecoveryCodeList codes={codes} onDone={() => setCodes(undefined)} />
  </AuthLayout>;

  if (session) return <AppShell product={PRODUCT}
    navigation={available.length > 1 && <nav aria-label="Staff workspace"
      className="flex gap-1 overflow-x-auto px-3 py-2 lg:flex-col lg:overflow-visible lg:px-3 lg:py-4">
      {available.map(([name]) => <NavButton key={name} active={active === name} icon={sectionIcons[name]}
        onClick={() => setWorkspace(name)}>{name}</NavButton>)}
    </nav>}
    account={<>
      <span className="hidden items-center gap-2 text-sm text-muted-foreground sm:flex">
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <UserRoundIcon className="size-4" />
        </span>
        Signed in
      </span>
      <Button variant="outline" onClick={signOut}><LogOutIcon aria-hidden="true" />Sign out</Button>
    </>}>
    {error && <p role="alert" className="m-0 mb-6 rounded-lg border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive-foreground">{error}</p>}
    {active === 'Audit log' ? <AuditLog onExpired={expire} /> : active === 'Helpdesk'
      ? <Helpdesk session={session} onExpired={expire} /> : active === 'Team' || active === 'Roles'
        ? <Team key={active} session={session} rolesOnly={active === 'Roles'} onExpired={expire} /> : active === 'Client operations'
          ? <Dashboard session={session} onExpired={expire} billingAttempts={billingAttempts} />
          : <EmptyState title="No sections are available for your current permissions." />}
  </AppShell>;

  if (session === undefined) return <main className="m-0 grid min-h-dvh max-w-none place-items-center p-6">
    <p role="status" className="m-0 flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />Checking session…
    </p>
  </main>;

  return <AuthLayout product={PRODUCT}
    title={challenge ? 'Two-factor verification' : invitation ? 'Accept invitation' : 'Staff sign-in'}
    description={challenge ? (challenge.enrollmentSecret ? 'Add Nventra Control Center to your authenticator app, then enter the code it shows.'
      : 'Enter the code from your authenticator app to finish signing in.')
      : invitation ? 'Choose a password to activate your staff account.' : 'Sign in to manage clients, billing and support.'}>
    {error && <AuthMessage>{error}</AuthMessage>}
    <form method="post" key={challenge ? 'factor' : 'credentials'} onSubmit={signIn} className="m-0">
      <fieldset disabled={busy} className="m-0 grid min-w-0 gap-5 border-0 p-0">
        {challenge ? <>
          {challenge.enrollmentSecret && <EnrolmentKey secret={challenge.enrollmentSecret} account={account} />}
          <FactorFields enrolling={Boolean(challenge.enrollmentSecret)} />
        </> : <CredentialFields invitation={Boolean(invitation)} proofOpen={proofOpen} onProofOpenChange={setProofOpen} />}
        <div className="grid gap-2">
          <Button type="submit" size="lg" className="w-full">
            {busy && <Loader2Icon aria-hidden="true" className="animate-spin" />}{challenge ? 'Verify' : 'Continue'}
          </Button>
          {challenge && !challenge.invited && <Button variant="ghost" className="w-full"
            onClick={() => { setChallenge(undefined); setError(''); }}>Back</Button>}
        </div>
      </fieldset>
    </form>
  </AuthLayout>;
}
