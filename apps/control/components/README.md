# Control Center UI components

Shared building blocks for the Control Center redesign (PROJECT.md section 5c). Area A owns
this folder: consume these, don't fork them. Need something new? Add a request in 5c.

Stack: Tailwind v4 + shadcn/ui (style `base-nova`, on Base UI) + lucide icons, copied from
`apps/web/components/ui` at the same package versions. Tokens live in `app/globals.css`
(Nventra green `--primary: #205b44`, neutral greys, `--radius: 0.625rem`, light theme).

## Rules that keep the e2e suites green

- **Keep every accessible name.** Labels, headings, button text and region names are what
  `e2e/control/*.spec.ts` look up. Hints go *outside* labels (use `FormField`).
- **`Button` defaults to `type="button"`** (Base UI). A raw `<button>` in a form submits by
  default, so pass `type="submit"` when you swap one that submits.
- **Keep native `<select>` and checkboxes.** Use `NativeSelect`; tests use `combobox` roles and
  `selectOption`, and `PermissionEditor` markup is asserted by `e2e/control-team-components.test.cjs`.
- **One `role="alert"` / `role="status"` at a time** per screen. Patterns here add none.
- **Don't add inline `style` attributes or `<script>`.** Use classes.
- `e2e/control-table-access.test.cjs` reads the source of `team.tsx`, `audit-log.tsx`,
  `business-billing.tsx`, `outlet-plans.tsx` and `portal/sections.tsx` for a literal
  `className="table-scroll" role="region" tabIndex={0} aria-label=...`. If you switch one of
  those files to `TableRegion`, update that test to accept `<TableRegion label=...>` in the
  same PR.
- Legacy CSS (`app/styles.css`, `app/helpdesk.css`) stays loaded in a low cascade layer for
  screens not yet migrated. Element rules there skip anything with `data-slot`, so `ui/*`
  components are unaffected. Delete a legacy rule only when no screen uses it (Area F).

## Primitives (`components/ui/*`)

```tsx
import { Button } from '@/components/ui/button';           // variant: default|outline|secondary|ghost|destructive|destructive-solid|link; size: xs|sm|default|lg|icon*
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input'; // show/hide toggle, name unchanged
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect } from '@/components/ui/native-select';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';   // role="tab": only where tests don't expect buttons
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/sonner';              // <Toaster /> is already in app/layout.tsx
import { cn } from '@/lib/utils';
```

## Patterns (`components/*`)

```tsx
import { PageHeader } from '@/components/page-header';
<PageHeader title="Client operations" description="Businesses, outlets and plans."
  actions={<Button variant="outline">Upcoming renewals</Button>} />

import { SectionCard } from '@/components/section-card';
<SectionCard title="Plan history" headingLevel={3} actions={<Button size="sm">Add</Button>}>…</SectionCard>
// A labelled <section>; pass aria-label to keep an existing region name, e.g. "Invoices and payments".

import { FormField } from '@/components/form-field';
<FormField label="Password" hint="At least 12 characters" error={tooShort ? 'Too short' : undefined}>
  <PasswordInput name="password" autoComplete="new-password" required />
</FormField>

import { TableRegion, TableToolbar, TableSkeleton, TablePager } from '@/components/data-table';
<TableToolbar><NativeSelect aria-label="Status">…</NativeSelect></TableToolbar>
<TableRegion label="Invoices table"><Table>…</Table></TableRegion>
{loading && <TableSkeleton columns={5} />}
<TablePager onPrevious={cursor ? back : undefined} onNext={next ? forward : undefined} />

import { EmptyState } from '@/components/empty-state';
<EmptyState title="No tickets found." description="Try another status." action={<Button>Retry</Button>} />

import { StatusBadge } from '@/components/status-badge';
<StatusBadge tone="success">Active</StatusBadge>   // tone: success|warning|danger|info|neutral

import { ConfirmDialog } from '@/components/confirm-dialog';
<ConfirmDialog open={!!pending} onOpenChange={(open) => !open && setPending(undefined)}
  title="Suspend hosted access?" description="The customer loses hosted access immediately."
  confirmLabel="Confirm suspension" destructive busy={busy} onConfirm={suspend} />
```

## Tests

- `components/patterns.test.cjs` (run by `pnpm --filter @nventra/control test`) server-renders
  the patterns and checks their accessible contract. `test-render.cjs` lets plain Node load
  `.tsx` files and resolves the `@/` alias, so always import with `@/…` (as in `apps/web`).
- Interaction (focus return, Escape, busy dialog, password toggle) runs in a real browser:
  `e2e/control/ui-components.spec.ts` drives `app/ui-fixtures/page.fixture.tsx`. That page is
  routed only when `CONTROL_UI_FIXTURES=1` adds the `fixture.tsx` page extension
  (`next.config.mjs`, set by `e2e/control-qa.sh`), so production builds never contain it.
  Add a fixture there when you add an interactive shared component.
