import type { StatusTone } from '@/components/status-badge';

type InvoiceState = { balancePaise: number; overdue: boolean; paidPaise: number };

// The words are asserted by e2e specs and must not change; the tone is presentation only.
export function invoiceStatus({ balancePaise, overdue, paidPaise }: InvoiceState): { label: string; tone: StatusTone } {
  if (balancePaise === 0) return { label: 'Paid', tone: 'success' };
  if (overdue) return { label: 'Overdue', tone: 'danger' };
  if (paidPaise) return { label: 'Partially paid', tone: 'info' };
  return { label: 'Open', tone: 'neutral' };
}

const accountTones: Record<'pending' | 'active' | 'revoked', StatusTone> = { pending: 'warning', active: 'success', revoked: 'neutral' };
export const accountTone = (status: keyof typeof accountTones): StatusTone => accountTones[status] ?? 'neutral';

export const hostedTone = (status: 'active' | 'suspended'): StatusTone => status === 'active' ? 'success' : 'danger';

const termTones = { assign: 'success', renew: 'info', cancel: 'neutral' } as const;
export const termTone = (operation: keyof typeof termTones): StatusTone => termTones[operation] ?? 'neutral';

const ticketStatusTones: Record<string, StatusTone> = { open: 'info', pending: 'warning', resolved: 'success', closed: 'neutral' };
export const ticketStatusTone = (status: string): StatusTone => ticketStatusTones[status] ?? 'neutral';

const ticketPriorityTones: Record<string, StatusTone> = { urgent: 'danger', high: 'warning' };
export const ticketPriorityTone = (priority: string): StatusTone => ticketPriorityTones[priority] ?? 'neutral';
