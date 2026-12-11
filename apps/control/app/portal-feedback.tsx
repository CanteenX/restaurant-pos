'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { portalFailureMessage } from './portal-messages';

type Notice = { kind: 'alert' | 'status'; text: string } | null;
type Feedback = { notice: Notice; fail: (failure: unknown, fallback?: string) => void; succeed: (text: string) => void; clear: () => void };

const FeedbackContext = createContext<Feedback>({ notice: null, fail() {}, succeed() {}, clear() {} });

export const usePortalFeedback = () => useContext(FeedbackContext);

export function PortalFeedbackProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice>(null);
  const clear = useCallback(() => setNotice(null), []);
  const succeed = useCallback((text: string) => setNotice({ kind: 'status', text }), []);
  const fail = useCallback((failure: unknown, fallback?: string) =>
    setNotice({ kind: 'alert', text: portalFailureMessage(failure, fallback) }), []);
  const value = useMemo(() => ({ notice, fail, succeed, clear }), [notice, fail, succeed, clear]);
  return <FeedbackContext value={value}>{children}</FeedbackContext>;
}

// The single live region of the customer portal: every outcome is announced here, once.
export function PortalNotice() {
  const { notice } = usePortalFeedback();
  return notice && <p role={notice.kind}>{notice.text}</p>;
}
