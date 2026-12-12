'use client';

// Presentational pieces of the staff sign-in flow. page.tsx owns all state and
// API calls; field names, labels and autocomplete here are the e2e contract.
import { useId, useState } from 'react';
import { ChevronDownIcon, KeyRoundIcon } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { FormField } from '@/components/form-field';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlInput as Input } from '@nventra/ui/components/input';
import { ControlPasswordInput as PasswordInput } from '@nventra/ui/components/password-input';
import { otpauthUri } from '@/lib/otpauth';
import { cn } from '@/lib/utils';

const QR_SIZE = 144;

export function CredentialFields({ invitation, proofOpen = false, onProofOpenChange = () => undefined }: {
  invitation: boolean; proofOpen?: boolean; onProofOpenChange?: (open: boolean) => void;
}) {
  return <>
    {invitation
      ? <FormField label="Your name" hint="Shown to colleagues in the Control Center. Optional.">
        <Input name="name" maxLength={120} autoComplete="name" />
      </FormField>
      : <FormField label="Email">
        <Input name="email" type="email" autoComplete="username" placeholder="you@company.com" required />
      </FormField>}
    <FormField label="Password" hint={invitation ? 'At least 12 characters.' : undefined}>
      <PasswordInput name="password" minLength={invitation ? 12 : undefined}
        autoComplete={invitation ? 'new-password' : 'current-password'} required />
    </FormField>
    {!invitation && <FirstTimeSetup open={proofOpen} onOpenChange={onProofOpenChange} />}
  </>;
}

// The enrollment proof is only used once, when the first owner account is set
// up, so it sits behind a disclosure. The field stays mounted while hidden, so
// its value is still submitted. A hidden value would make every sign-in of an
// enrolled account fail (and spend its rate limit), so the disclosure opens as
// soon as the field gets a value: typing, a password manager's input event, or
// browser autofill (animationstart, see globals.css). page.tsx also opens it
// instead of submitting if a value is still hidden. Collapsing a filled field
// leaves a visible "Proof entered" cue next to the toggle.
export function FirstTimeSetup({ open = false, onOpenChange = () => undefined }: {
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const [filled, setFilled] = useState(false);
  const panel = useId();
  const noticeValue = (input: HTMLInputElement) => {
    setFilled(input.value !== '');
    if (input.value) onOpenChange(true);
  };
  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" data-slot="disclosure" aria-expanded={open} aria-controls={panel} onClick={() => onOpenChange(!open)}
        className="flex w-fit items-center gap-1.5 rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/40">
        <KeyRoundIcon aria-hidden="true" className="size-4" />
        First-time setup?
        <ChevronDownIcon aria-hidden="true" className={cn('size-4 transition-transform', open && 'rotate-180')} />
      </button>
      {filled && !open && <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning-foreground">Proof entered</span>}
    </div>
    <div id={panel} hidden={!open} className="rounded-lg border border-border bg-muted/50 p-3">
      <FormField label="Enrollment proof"
        hint="Only for setting up the first owner account. Paste the one-time proof from your operator.">
        <Input name="proof" type="password" autoComplete="off" data-autofill-watch=""
          onInput={(event) => noticeValue(event.currentTarget)} onChange={(event) => noticeValue(event.currentTarget)}
          onAnimationStart={(event) => { if (event.animationName === 'nv-autofill') onOpenChange(true); }} />
      </FormField>
    </div>
  </div>;
}

export function EnrolmentKey({ secret, account }: { secret: string; account: string }) {
  return <div className="grid items-center gap-4 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-[auto_minmax(0,1fr)]">
    <div className="justify-self-center rounded-md border border-border bg-white p-2">
      <QRCodeSVG value={otpauthUri(secret, account)} size={QR_SIZE} marginSize={0} level="M"
        title="QR code for your authenticator app" />
    </div>
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="m-0 font-medium">Scan with your authenticator app</p>
      <p className="m-0 text-muted-foreground">Or enter this key manually:</p>
      <code data-testid="authenticator-key"
        className="block rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs break-all text-foreground">{secret}</code>
    </div>
  </div>;
}

export function FactorFields({ enrolling }: { enrolling: boolean }) {
  return <FormField label="Verification code" hint={enrolling
    ? 'Enter the 6-digit code your authenticator app shows after adding the key.'
    : 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'}>
    <Input name="code" autoComplete="one-time-code" maxLength={14} required
      className="font-mono tracking-widest" spellCheck={false} />
  </FormField>;
}

export function RecoveryCodeList({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return <div className="grid gap-5">
    <ul className="m-0 grid list-none grid-cols-1 gap-2 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-2">
      {codes.map((code) => <li key={code}>
        <code className="block rounded-md bg-background px-2.5 py-1.5 text-center font-mono text-sm">{code}</code>
      </li>)}
    </ul>
    <Button size="lg" className="w-full" onClick={onDone}>Done</Button>
  </div>;
}
