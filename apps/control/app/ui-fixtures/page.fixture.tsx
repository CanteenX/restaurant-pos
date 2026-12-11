'use client';

// Browser test fixture for the shared components (e2e/control/ui-components.spec.ts).
// Only routed when CONTROL_UI_FIXTURES=1 adds the "fixture.tsx" page extension
// (next.config.mjs); never part of a normal build.
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { FormField } from '@/components/form-field';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlPasswordInput as PasswordInput } from '@nventra/ui/components/password-input';

const SIMULATED_WRITE_MS = 1500;

export default function UiFixtures() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  function confirm() {
    setBusy(true);
    setTimeout(() => { setBusy(false); setOpen(false); setResult('Confirmed'); }, SIMULATED_WRITE_MS);
  }
  return <main className="mx-auto grid max-w-md gap-6 p-8">
    <h1 className="text-xl font-semibold">UI fixtures</h1>
    <FormField label="Fixture password"><PasswordInput name="fixture-password" /></FormField>
    <Button variant="destructive" onClick={() => setOpen(true)}>Delete demo role</Button>
    <p data-testid="fixture-result">{result}</p>
    <ConfirmDialog open={open} onOpenChange={setOpen} title="Delete demo role?" destructive busy={busy}
      description="This changes the selected account or role immediately." confirmLabel="Confirm delete" onConfirm={confirm} />
  </main>;
}
