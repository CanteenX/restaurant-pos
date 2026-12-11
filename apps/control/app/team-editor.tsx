import { useEffect, useRef, type FormEvent } from 'react';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { NativeSelect } from '@nventra/ui/components/native-select';
import { FormField } from '@/components/form-field';
import { SectionCard } from '@/components/section-card';
import { PermissionEditor, SectionPreview } from './team-permissions';
import type { Draft, Role } from './team-types';

// The role editor (rolesOnly) and the staff access editor (invite or edit). Pure view:
// team.tsx owns the draft, the guards (roleAllowed, ceiling) and the save call.
export function TeamEditor({ draft, roles, rolesOnly, busy, ceiling, roleAllowed, onChange, onSubmit, onCancel }: {
  draft: Draft; roles: Role[]; rolesOnly: boolean; busy: boolean; ceiling: string[];
  roleAllowed: (role: Role) => boolean; onChange: (draft: Draft) => void;
  onSubmit: (event: FormEvent) => void; onCancel: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  // The editor opens above the table: move keyboard and screen reader focus into it.
  // team.tsx remounts it (key) when a different record is opened.
  useEffect(() => {
    const form = formRef.current;
    form?.focus();
  }, []);
  useEffect(() => {
    const form = formRef.current;
    if (!busy && form && document.activeElement === form) {
      form.querySelector<HTMLElement>('input:not([type=checkbox]), select')?.focus();
    }
  }, [busy]);
  const lockedGrants = !rolesOnly && roles.some((r) => r.id === draft.roleId && r.isSystem);
  return <form ref={formRef} tabIndex={-1} onSubmit={onSubmit} aria-label={rolesOnly ? 'Role editor' : 'Staff access editor'}>
    <SectionCard title={rolesOnly ? 'Role details' : 'Staff access'} className="border-primary/30 shadow-sm">
      <fieldset disabled={busy} className="grid min-w-0 gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {rolesOnly ? <>
            {!draft.id && <FormField label="Role key" hint="Lowercase letters, numbers and hyphens, for example sales-team.">
              <Input value={draft.key} required pattern="[a-z][a-z0-9\-]{1,47}" onChange={(e) => onChange({ ...draft, key: e.target.value })} /></FormField>}
            <FormField label="Role name"><Input value={draft.name} required maxLength={80} onChange={(e) => onChange({ ...draft, name: e.target.value })} /></FormField>
            <FormField label="Description" className="sm:col-span-2"><Input value={draft.description} maxLength={300}
              onChange={(e) => onChange({ ...draft, description: e.target.value })} /></FormField>
          </> : <>
            {!draft.id && <FormField label="Staff email"><Input type="email" required value={draft.email}
              onChange={(e) => onChange({ ...draft, email: e.target.value })} /></FormField>}
            <FormField label="Role" hint="Permissions start from the role. Tick or untick below to adjust this person only.">
              <NativeSelect aria-label="Role" required value={draft.roleId} onChange={(e) => {
                const role = roles.find((r) => r.id === e.target.value);
                onChange({ ...draft, roleId: e.target.value, grants: role?.grants ?? [] });
              }}>
                <option value="">Choose a role</option>
                {roles.map((r) => <option key={r.id} value={r.id} disabled={!roleAllowed(r)}>{r.name}</option>)}
              </NativeSelect>
            </FormField>
          </>}
        </div>
        <PermissionEditor grants={draft.grants} ceiling={ceiling} locked={lockedGrants} onChange={(grants) => onChange({ ...draft, grants })} />
        <SectionPreview grants={draft.grants} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{rolesOnly ? 'Save role' : draft.id ? 'Save access' : 'Send invitation'}</Button>
          <Button type="button" variant="outline" onClick={onCancel}>Cancel editing</Button>
        </div>
      </fieldset>
    </SectionCard>
  </form>;
}
