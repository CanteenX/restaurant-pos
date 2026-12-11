import { controlPermissionSatisfied, type ControlPermissionKey } from '@nventra/types/dist/permissions';

export const sections = [['Client operations', 'cc.business.read'], ['Helpdesk', 'cc.ticket.read'],
  ['Audit log', 'cc.audit.read'], ['Team', 'cc.staff.read'], ['Roles', 'cc.role.manage']] as const;
export const visibleSections = (grants: readonly string[]) => sections.filter(([, key]) => controlPermissionSatisfied(grants, key));
export const canSelectRole = (role: { isSystem: boolean; grants: string[] }, grants: string[], isSystemAdmin = false) =>
  (!role.isSystem || isSystemAdmin) && role.grants.every((key) => grants.includes(key));
const groups: [string, [ControlPermissionKey, string][]][] = [
  ['Team', [['cc.staff.read', 'View staff'], ['cc.staff.manage', 'Manage staff'], ['cc.role.manage', 'Manage roles']]],
  ['Businesses', [['cc.business.read', 'View businesses'], ['cc.business.manage', 'Manage businesses']]],
  ['Plans', [['cc.plan.read', 'View plans'], ['cc.plan.manage', 'Manage plans']]],
  ['Billing', [['cc.billing.read', 'Read invoices'], ['cc.billing.manage', 'Manage invoices and payments']]],
  ['Hosted services', [['cc.hosted.read', 'View hosted access'], ['cc.hosted.manage', 'Manage hosted access']]],
  ['Customer portal', [['cc.portal.read', 'View portal contacts'], ['cc.portal.create', 'Create portal contacts'], ['cc.portal.manage', 'Manage portal contacts']]],
  ['Helpdesk', [['cc.ticket.read', 'Read tickets'], ['cc.ticket.manage', 'Manage tickets'], ['cc.ticket.reply', 'Reply to tickets']]],
  ['Audit', [['cc.audit.read', 'View audit log']]],
];
// No "@/" imports here: e2e/control-team-components.test.cjs loads this file with a plain transpiler.
export function PermissionEditor({ grants, ceiling, onChange, locked = false }: {
  grants: string[]; ceiling: string[]; onChange: (grants: string[]) => void; locked?: boolean;
}) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{groups.map(([name, permissions]) => <fieldset key={name}
    className="m-0 grid min-w-0 content-start gap-2 rounded-lg border border-border bg-background p-3 [&>legend]:px-1 [&>legend]:text-sm [&>legend]:font-semibold">
    <legend>{name}</legend>
    {permissions.map(([key, label]) => <label key={key}
      className="flex min-h-8 items-center gap-2.5 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:text-muted-foreground">
      <input type="checkbox" className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={grants.includes(key)}
      disabled={locked || !ceiling.includes(key)} onChange={(event) => onChange(event.target.checked ? [...grants, key] : grants.filter((g) => g !== key))} />{label}</label>)}
  </fieldset>)}</div>;
}
export function SectionPreview({ grants }: { grants: string[] }) {
  const visible = visibleSections(grants);
  return <section aria-label="Visible sections" className="grid gap-2 rounded-lg bg-muted/50 p-3">
    <h3 className="m-0 text-sm font-semibold">Visible sections</h3>
    {visible.length ? <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">{visible.map(([name]) => <li key={name}
      className="inline-flex h-6 items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 text-xs font-medium text-primary">{name}</li>)}</ul>
      : <p className="m-0 text-sm text-muted-foreground">No sections</p>}
    <small className="text-xs text-muted-foreground">Individual permissions also control actions within each section.</small></section>;
}
