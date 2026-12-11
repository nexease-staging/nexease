import type { Membership, Plan } from '@/features/saas/types';

export type OwnerOrg = { id: string; name: string; email: string; active: boolean; membership: Membership | null; users: number };
export type OwnerAuditRow = { actor: string; action: string; organization_id: string; reason: string; at: string };
export type OwnerPayment = { organization_id?: string; subscription_id?: string; invoice_id?: string; amount_paise?: number; refunded_paise?: number; paid_at?: number | string; period_start?: number; period_end?: number; receipt_url?: string };
export type OwnerConsole = {
  organizations: OwnerOrg[]; total: number; page: number; plans: Plan[]; billing?: OwnerPayment[];
  health: { payments: boolean; gateway_mode: string; ai: boolean }; audit: OwnerAuditRow[];
};
export type OwnerReport = {
  organization: string;
  users: { id: string; name: string; email: string; active: boolean; role: string }[];
  invoices: Record<string, unknown>[]; bills: Record<string, unknown>[]; activity: Record<string, unknown>[];
  journals: Record<string, unknown>[]; ai_usage: Record<string, unknown>[]; payroll: Record<string, unknown>[];
};
export type OwnerStats = {
  organizations: { total: number; new_7d: number; new_30d: number };
  users: number;
  subscriptions: { paying: number; trial: number; expired: number; suspended: number; inactive: number };
  plans: { code: string; name: string; paying: number; trial: number }[];
  mrr: number; revenue_30d: number; payments_30d: number;
  trials_ending: { organization_id: string; name: string; email: string; plan: string; end: string }[];
  signups: { date: string; count: number }[];
  recent: { organization_id: string; name: string; email: string; created_at: string; plan: string; status: string }[];
  partners: { pending: number; approved: number; total: number };
  last_owner_action: { actor: string; action: string; at: string } | null;
  gateway_mode: string;
};

/** Account actions the owner console API accepts, with plain-language labels. */
export const ACTIONS: Record<string, { label: string; detail: string; danger?: boolean; needs?: 'user' | 'trial' | 'subscription' }> = {
  grant_trial: { label: 'Grant or extend trial', detail: 'Starts a trial on the chosen plan for the chosen number of days. Paid subscriptions are never overwritten.', needs: 'trial' },
  suspend: { label: 'Suspend organization', detail: 'Blocks changes for every user of this organization until you restore it.', danger: true },
  restore: { label: 'Restore organization', detail: 'Lifts a suspension.' },
  reconcile: { label: 'Re-check a payment', detail: 'Reads the subscription from the payment gateway again and updates the plan.', needs: 'subscription' },
  workforce_on: { label: 'Turn Workforce on', detail: 'Shows Workforce and payroll for this organization.' },
  workforce_off: { label: 'Turn Workforce off', detail: 'Hides Workforce and payroll for this organization.' },
  expenses_on: { label: 'Turn Daily expenses on', detail: 'Shows the daily expense tracker for this organization.' },
  expenses_off: { label: 'Turn Daily expenses off', detail: 'Hides the daily expense tracker for this organization.' },
  disable_user: { label: 'Disable user', detail: 'Signs the user out everywhere and blocks sign-in.', danger: true, needs: 'user' },
  enable_user: { label: 'Enable user', detail: 'Allows the user to sign in again, if the plan has a free user seat.', needs: 'user' },
  revoke_sessions: { label: 'Sign user out everywhere', detail: 'Ends every session of this user. Their password is unchanged.', needs: 'user' },
  reset_password: { label: 'Send password reset', detail: 'Emails the user a password reset link. No password is shown or changed by you.', needs: 'user' },
};

export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const date = (v?: string | number) => {
  if (v === undefined || v === null || v === '') return '—';
  const d = typeof v === 'number' ? new Date(v * 1000) : new Date(v.endsWith('Z') || v.includes('+') ? v : v + 'Z');
  return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
export const dateTime = (v?: string) => {
  if (!v) return '—';
  const d = new Date(v.endsWith('Z') || v.includes('+') ? v : v + 'Z');
  return isNaN(d.getTime()) ? v : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
export function memberStatus(m: Membership | null): { label: string; tone: 'ok' | 'info' | 'warn' | 'bad' | 'muted' } {
  if (!m) return { label: 'No plan', tone: 'muted' };
  if (m.suspended) return { label: 'Suspended', tone: 'bad' };
  if (m.status === 'expired') return { label: 'Expired', tone: 'warn' };
  if (m.status === 'active' && m.subscription_id) return { label: 'Paying', tone: 'ok' };
  if (m.status === 'trial') return { label: 'Trial', tone: 'info' };
  return { label: m.status[0].toUpperCase() + m.status.slice(1), tone: 'muted' };
}
