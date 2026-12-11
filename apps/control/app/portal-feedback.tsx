'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { portalFailureMessage } from './portal-messages';

type NoticeKind = 'alert' | 'status';
type Notice = { kind: NoticeKind; text: string; nonce: number } | null;
type Feedback = { notice: Notice; fail: (failure: unknown, fallback?: string) => void; succeed: (text: string) => void; clear: () => void };

const FeedbackContext = createContext<Feedback>({ notice: null, fail() {}, succeed() {}, clear() {} });

// The nonce makes an identical consecutive message a new announcement.
export const nextNotice = (previous: Notice, kind: NoticeKind, text: string): Notice =>
  ({ kind, text, nonce: (previous?.nonce ?? 0) + 1 });

export const usePortalFeedback = () => useContext(FeedbackContext);

export function PortalFeedbackProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice>(null);
  const clear = useCallback(() => setNotice(null), []);
  const succeed = useCallback((text: string) => setNotice((previous) => nextNotice(previous, 'status', text)), []);
  const fail = useCallback((failure: unknown, fallback?: string) =>
    setNotice((previous) => nextNotice(previous, 'alert', portalFailureMessage(failure, fallback))), []);
  const value = useMemo(() => ({ notice, fail, succeed, clear }), [notice, fail, succeed, clear]);
  return <FeedbackContext value={value}>{children}</FeedbackContext>;
}

// Both live regions are mounted from the first render and only their text changes, so assistive
// technology announces each outcome. Only one notice is ever visible.
export function NoticeRegions({ notice }: { notice: Notice }) {
  const text = (kind: NoticeKind) => notice?.kind === kind ? <span key={notice.nonce}>{notice.text}</span> : null;
  return <>
    <div role="status" aria-live="polite"
      className="rounded-lg text-sm text-success-foreground not-empty:border not-empty:border-success/25 not-empty:bg-success/10 not-empty:px-4 not-empty:py-3">{text('status')}</div>
    <div role="alert" aria-live="assertive"
      className="rounded-lg bg-transparent p-0 text-sm text-destructive-foreground not-empty:border not-empty:border-destructive/25 not-empty:bg-card not-empty:px-4 not-empty:py-3">{text('alert')}</div>
  </>;
}

export function PortalNotice() {
  return <NoticeRegions notice={usePortalFeedback().notice} />;
}
