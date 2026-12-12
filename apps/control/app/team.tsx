'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { canManageControlStaff } from '@nventra/types/dist/permissions';
import { call, ApiError, pagePath, useRequestScope, type Page, type Session } from './api';
import { PlusIcon, RefreshCwIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { TableSkeleton } from '@/components/data-table';
import { canSelectRole } from './team-permissions';
import { RolesTable, StaffTable } from './team-tables';
import { TeamEditor } from './team-editor';
import { blank, type Confirmation, type Draft, type Role, type Staff } from './team-types';

async function all<T>(path: string, signal: AbortSignal) {
  const items: T[] = [];
  let cursor: Page<T>['nextCursor'] = null;
  do {
    const page: Page<T> = await call<Page<T>>(pagePath(path + '?limit=50', cursor), undefined, signal);
    items.push(...page.items); cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}

export function Team({ session, rolesOnly = false, onExpired }: { session: Session; rolesOnly?: boolean; onExpired: () => void }) {
  const [roles, setRoles] = useState<Role[]>([]), [staff, setStaff] = useState<Staff[]>([]);
  const [draft, setDraft] = useState<Draft>(), [confirm, setConfirm] = useState<Confirmation>();
  // Keeps the dialog text while it animates closed.
  const [shown, setShown] = useState<Confirmation>();
  if (confirm && confirm !== shown) setShown(confirm);
  const [busy, setBusy] = useState(true), [error, setError] = useState(''), [result, setResult] = useState('');
  const requests = useRequestScope();
  const container = useRef<HTMLElement>(null);
  // A confirmation starts clean: drop an error left by an earlier attempt.
  const ask = (next: Confirmation) => { setError(''); setConfirm(next); };
  // Deactivate, Reactivate and Delete replace or remove the button that opened the dialog, so focus
  // cannot return there. After such a success the dialog hands focus to the table region once.
  const focusTableOnClose = useRef(false);
  const dialogFinalFocus = () => {
    if (!focusTableOnClose.current) return true;
    focusTableOnClose.current = false;
    return container.current?.querySelector<HTMLElement>('[role="region"][tabindex="0"]') ?? true;
  };
  const manage = session.grants.includes(rolesOnly ? 'cc.role.manage' : 'cc.staff.manage');
  function fail(failure: unknown) {
    if (failure instanceof ApiError && failure.status === 401) return onExpired();
    setError(failure instanceof ApiError && failure.status === 409 ? 'This conflicts with an existing record. Roles with members cannot be deleted.' :
      failure instanceof ApiError && failure.status === 403 ? 'Permission denied. Sign in again for recent verification if needed.' :
      'Request could not be confirmed. Reload and check the current state before retrying.');
  }
  async function refresh(signal: AbortSignal) {
    const [nextRoles, people] = await Promise.all([all<Role>('staff/roles', signal), rolesOnly ? Promise.resolve([]) : all<Staff>('staff/users', signal)]);
    if (!signal.aborted) { setRoles(nextRoles); setStaff(people); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => refresh(controller.signal)).catch((failure) => { if (!controller.signal.aborted) fail(failure); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
    // The parent remounts this view when its session or workspace changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const roleAllowed = (role: Role) => canSelectRole(role, session.grants, session.isSystemAdmin === true);
  const personAllowed = (person: Staff) => canManageControlStaff({ staffId: session.staffId, grants: session.grants },
    { staffId: person.id, grants: person.grants }, person.grants);
  async function write(path: string, body: object, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST') {
    const signal = requests.current;
    if (!signal || signal.aborted || busy) return;
    setBusy(true); setError(''); setResult('');
    try {
      const answer = await call<{ inviteLink?: string; delivery?: string }>(path, body, signal, method);
      if (signal.aborted) return;
      focusTableOnClose.current = confirm?.removesOpener === true;
      setDraft(undefined); setConfirm(undefined);
      setResult(answer.inviteLink ?? (answer.delivery === 'unconfirmed' ? 'Mail delivery is unconfirmed. Check with the recipient.' : 'Saved.'));
      await refresh(signal);
    } catch (failure) { if (!signal.aborted) fail(failure); }
    finally { if (!signal.aborted) setBusy(false); }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    if (rolesOnly) return void write('staff/roles' + (draft.id ? '/' + draft.id : ''), {
      ...(!draft.id && { key: draft.key }), name: draft.name, description: draft.description, grants: draft.grants,
    }, draft.id ? 'PATCH' : 'POST');
    const role = roles.find((r) => r.id === draft.roleId);
    if (!role) return;
    const body = { roleId: role.id, extraGrants: draft.grants.filter((g) => !role.grants.includes(g)),
      removedGrants: role.grants.filter((g) => !draft.grants.includes(g)) };
    void write(draft.id ? 'staff/users/' + draft.id + '/role' : 'staff/users/invite',
      { ...body, ...(!draft.id && { email: draft.email }) }, draft.id ? 'PUT' : 'POST');
  }
  const refreshNow = () => { const signal = requests.current; if (signal) { setBusy(true); void refresh(signal).catch(fail).finally(() => setBusy(false)); } };
  const rows = rolesOnly ? roles : staff;
  const noun = rolesOnly ? 'Roles' : 'Team';
  return <section ref={container} aria-label={noun}>
    <PageHeader title={noun} description={rolesOnly ? 'Define access once. Changes apply live to every member.' : 'Invite colleagues and manage individual access.'}
      actions={<>
        <Button variant="outline" disabled={busy} onClick={refreshNow}><RefreshCwIcon aria-hidden="true" data-icon="inline-start" />Refresh</Button>
        {manage && <Button disabled={busy} onClick={() => { setDraft(blank); setResult(''); }}><PlusIcon aria-hidden="true" data-icon="inline-start" />{rolesOnly ? 'Create role' : 'Invite staff'}</Button>}
      </>} />
    <div className="grid gap-4">
      {error && !confirm && <p role="alert" className="m-0 flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-sm text-destructive-foreground">
        <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{error}</p>}
      {result && <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-success/25 bg-success/10 px-3 py-2.5 text-sm text-success-foreground">
        <p className="m-0 min-w-0 break-all">{result}</p>
        <Button size="xs" variant="outline" onClick={() => setResult('')}><XIcon aria-hidden="true" data-icon="inline-start" />Dismiss result</Button></div>}
      {busy && <p role="status" className="m-0 text-sm text-muted-foreground">Loading…</p>}
      {draft && <TeamEditor key={draft.id ?? 'new'} draft={draft} roles={roles} rolesOnly={rolesOnly} busy={busy} ceiling={session.grants} roleAllowed={roleAllowed}
        onChange={setDraft} onSubmit={save} onCancel={() => setDraft(undefined)} />}
      {rows.length ? (rolesOnly
        ? <RolesTable roles={roles} manage={manage} busy={busy} roleAllowed={roleAllowed}
          onEdit={(role) => setDraft({ ...blank, ...role })}
          onDelete={(role) => ask({ label: 'Delete ' + role.name, path: 'staff/roles/' + role.id, method: 'DELETE', removesOpener: true })} />
        : <StaffTable staff={staff} roles={roles} manage={manage} busy={busy} personAllowed={personAllowed}
          onEdit={(person) => setDraft({ ...blank, ...person, roleId: person.roleId ?? '', name: person.name ?? '' })}
          onAction={(person, label, action, removesOpener) => ask({ label: label + ' for ' + person.email, path: 'staff/users/' + person.id + '/' + action, removesOpener })} />)
        : busy ? <TableSkeleton columns={rolesOnly ? 4 : 7} />
          : <EmptyState title="No records yet." description={manage ? (rolesOnly ? 'Create a role to start granting access.' : 'Invite a colleague to give them access.') : undefined} />}
    </div>
    <ConfirmDialog open={!!confirm} onOpenChange={(open) => { if (!open) setConfirm(undefined); }} title={(shown?.label ?? '') + '?'}
      description="This changes the selected account or role immediately." confirmLabel={'Confirm ' + (shown?.label ?? '')} destructive busy={busy} finalFocus={dialogFinalFocus}
      onConfirm={() => confirm && void write(confirm.path, {}, confirm.method)}>
      {error && <p role="alert" className="m-0 text-sm text-destructive-foreground">{error}</p>}
    </ConfirmDialog>
  </section>;
}
