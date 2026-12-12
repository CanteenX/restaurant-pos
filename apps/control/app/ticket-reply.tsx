'use client';

import { useRef, useState, type FormEvent } from 'react';
import { call } from './api';
import { FormField } from '@/components/form-field';
import { ControlButton as Button } from '@nventra/ui/components/button';
import { ControlTextarea as Textarea } from '@nventra/ui/components/textarea';
import { LoaderCircle } from 'lucide-react';

export type ReplyTarget = { address: string; verified: boolean };
const templates = [
  { label: 'Use acknowledgment template', text: 'Thanks for contacting Nventra Support. We are looking into your request.' },
  { label: 'Use request-details template', text: 'Could you share what you expected to happen, what happened instead, and which outlet was affected?' },
];

export function TicketReply({ path, target, busy, sending, change, refresh, queued }: {
  path: string;
  target: ReplyTarget;
  busy: boolean;
  sending: boolean;
  change: (action: (signal: AbortSignal) => Promise<void>) => Promise<void>;
  refresh: (signal: AbortSignal) => Promise<void>;
  queued: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [draft, setDraft] = useState('');
  const attempt = useRef<{ text: string; requestKey: string }>(undefined);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = new FormData(form).get('reply');
    if (busy || typeof text !== 'string' || !text.trim() || (!target.verified && !confirmed)) return;
    const request = attempt.current?.text === text ? attempt.current : { text, requestKey: crypto.randomUUID() };
    attempt.current = request;
    void change(async (signal) => {
      await call(path + '/messages', { ...request, ...(!target.verified && { acknowledgeUnverified: true }) });
      if (signal.aborted) return;
      await refresh(signal);
      if (signal.aborted) return;
      attempt.current = undefined;
      setDraft('');
      setConfirmed(false);
      queued();
    });
  }

  return <form onSubmit={submit}>
    <fieldset disabled={busy} aria-busy={sending} className="grid min-w-0 gap-3">
      <legend className="mb-2 font-semibold">Email reply</legend>
      <p className="m-0 text-sm [overflow-wrap:anywhere]">To <strong>{target.address}</strong></p>
      {!target.verified && <label className="flex items-start gap-2 text-sm">
        <input type="checkbox"
          className="mt-0.5 size-4 min-h-0 shrink-0 p-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" checked={confirmed} onChange={(event) => setConfirmed(event.currentTarget.checked)} required />
        I checked this unverified recipient.
      </label>}
      <div className="flex flex-wrap gap-2">{templates.map(({ label, text }) =>
        <Button key={label} variant="outline" size="sm" className="h-auto whitespace-normal"
          onClick={() => setDraft(text)}>{label}</Button>)}</div>
      <FormField label="Email reply"><Textarea
        name="reply" maxLength={4000} required rows={4}
        value={draft} onChange={(event) => setDraft(event.currentTarget.value)} /></FormField>
      <Button className="justify-self-start" type="submit" disabled={!target.verified && !confirmed}>
        {sending && <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}Queue reply
      </Button>
    </fieldset>
  </form>;
}
