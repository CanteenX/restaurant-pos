import { LockIcon } from 'lucide-react';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nventra/ui/components/table';
import { TableRegion } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import type { Role, Staff } from './team-types';

const rolesColumns = ['Role', 'Description', 'Members', 'Actions'];
const staffColumns = ['Name', 'Email', 'Role', '2FA', 'Last sign-in', 'Status', 'Actions'];
const muted = 'text-muted-foreground';

function Head({ columns }: { columns: string[] }) {
  return <TableHeader><TableRow>{columns.map((label) => <TableHead key={label} scope="col" className="whitespace-nowrap">{label}</TableHead>)}</TableRow></TableHeader>;
}

export function RolesTable({ roles, manage, busy, roleAllowed, onEdit, onDelete }: {
  roles: Role[]; manage: boolean; busy: boolean; roleAllowed: (role: Role) => boolean;
  onEdit: (role: Role) => void; onDelete: (role: Role) => void;
}) {
  return <TableRegion label="Roles table"><Table><Head columns={rolesColumns} /><TableBody>
    {roles.map((role) => <TableRow key={role.id} className="align-top">
      <TableCell className="font-medium"><span className="inline-flex items-center gap-1.5">
        {role.isSystem && <LockIcon aria-hidden="true" className={'size-3.5 ' + muted} />}{role.name}{role.isSystem && <span className={'font-normal ' + muted}> · Locked</span>}</span></TableCell>
      <TableCell className={'min-w-[14rem] max-w-[28rem] whitespace-normal ' + muted}>{role.description}</TableCell>
      <TableCell>{role._count.members}</TableCell>
      <TableCell>{manage && !role.isSystem && <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" disabled={busy || !roleAllowed(role)} onClick={() => onEdit(role)}>Edit {role.name}</Button>
        <Button size="sm" variant="destructive" disabled={busy || !roleAllowed(role) || role._count.members > 0}
          title={role._count.members > 0 ? 'Roles with members cannot be deleted' : undefined} onClick={() => onDelete(role)}>Delete {role.name}</Button>
      </div>}</TableCell>
    </TableRow>)}
  </TableBody></Table></TableRegion>;
}

// removesOpener: the action replaces or removes the button that opened its dialog.
export type StaffAction = readonly [label: string, action: string, removesOpener: boolean];
export const staffActions = (person: Staff): StaffAction[] => [['Reset 2FA', 'reset-factor', false], ['Sign out everywhere', 'revoke-sessions', false],
  [person.enabled ? 'Deactivate' : 'Reactivate', person.enabled ? 'deactivate' : 'reactivate', true]];

export function StaffTable({ staff, roles, manage, busy, personAllowed, onEdit, onAction }: {
  staff: Staff[]; roles: Role[]; manage: boolean; busy: boolean; personAllowed: (person: Staff) => boolean;
  onEdit: (person: Staff) => void; onAction: (person: Staff, label: string, action: string, removesOpener: boolean) => void;
}) {
  return <TableRegion label="Team table"><Table><Head columns={staffColumns} /><TableBody>
    {staff.map((person) => <TableRow key={person.id} className="align-top">
      <TableCell className="font-medium">{person.name
        ? <span className="block xl:max-w-40 xl:truncate" title={person.name}>{person.name}</span>
        : <span className={'font-normal ' + muted}>Not provided</span>}</TableCell>
      <TableCell><span className="block max-w-44 truncate sm:max-w-64 xl:max-w-32" title={person.email}>{person.email}</span></TableCell>
      <TableCell>{roles.find((r) => r.id === person.roleId)?.name || <span className={muted}>Unassigned</span>}</TableCell>
      <TableCell><StatusBadge tone={person.twoFactorEnabled ? 'success' : 'warning'}>{person.twoFactorEnabled ? 'Enrolled' : 'Not enrolled'}</StatusBadge></TableCell>
      <TableCell>{person.lastSignInAt ? new Date(person.lastSignInAt).toLocaleString() : <span className={muted}>Not recorded</span>}</TableCell>
      <TableCell><StatusBadge tone={person.enabled ? 'success' : 'neutral'}>{person.enabled ? 'Active' : 'Deactivated'}</StatusBadge></TableCell>
      <TableCell>{manage && <fieldset disabled={busy || !personAllowed(person)} className="flex min-w-0 flex-wrap gap-1.5 xl:min-w-max xl:flex-nowrap">
        <Button size="sm" variant="outline" onClick={() => onEdit(person)}>Edit access</Button>
        {staffActions(person).map(([label, action, removesOpener]) => <Button key={action} size="sm" variant="outline" onClick={() => onAction(person, label, action, removesOpener)}>{label}</Button>)}
      </fieldset>}</TableCell>
    </TableRow>)}
  </TableBody></Table></TableRegion>;
}
