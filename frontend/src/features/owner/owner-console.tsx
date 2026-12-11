"use client";
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity, AlertTriangle, BadgeIndianRupee, Building2, ChevronLeft, ChevronRight, CreditCard, ExternalLink, FileSearch,
  Handshake, LayoutDashboard, LogOut, RefreshCw, Search, ShieldCheck, Sparkles, Tags, Users, X,
} from 'lucide-react';
import PasswordInput from '@/components/password-input';
import { apiRequest } from '@/lib/api/client';
import type { Plan } from '@/features/saas/types';
import { featureLabels } from '@/features/saas/types';
import {
  ACTIONS, date, dateTime, inr, memberStatus,
  type OwnerConsole as ConsoleData, type OwnerOrg, type OwnerPayment, type OwnerReport, type OwnerStats,
} from './types';

type Tab = 'overview' | 'organizations' | 'plans' | 'payments' | 'partners' | 'audit';
const TABS: { id: Tab; label: string; icon: typeof Activity }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'organizations', label: 'Organizations', icon: Building2 },
  { id: 'plans', label: 'Plans and pricing', icon: Tags },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'partners', label: 'Partners', icon: Handshake },
  { id: 'audit', label: 'Audit log', icon: ShieldCheck },
];

function Badge({ tone, children }: { tone: string; children: React.ReactNode }) { return <span className={`nxo-badge nxo-badge--${tone}`}>{children}</span>; }

function DataTable({ rows }: { rows: Record<string, unknown>[] }) {
  if (!rows.length) return <p className="nxo-empty">No records.</p>;
  const keys = Object.keys(rows[0]);
  return <div className="nxo-table-wrap"><table className="nxo-table"><thead><tr>{keys.map(k => <th key={k}>{k.replaceAll('_', ' ')}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{keys.map(k => <td key={k}>{String(r[k] ?? '')}</td>)}</tr>)}</tbody></table></div>;
}

/** Reason, password and fresh code: asked once for each change, as the API requires. */
function Confirm({ title, detail, danger, busy, onCancel, onConfirm }: { title: string; detail: string; danger?: boolean; busy: boolean; onCancel: () => void; onConfirm: (v: { reason: string; password: string; code: string }) => void }) {
  const [reason, setReason] = useState(''); const [password, setPassword] = useState(''); const [code, setCode] = useState('');
  const ready = reason.trim().length >= 5 && password && code.length === 6;
  return <div className={`nxo-confirm${danger ? ' nxo-confirm--danger' : ''}`} role="group" aria-label={`Confirm: ${title}`}>
    <h4>{danger && <AlertTriangle size={16} aria-hidden="true"/>}{title}</h4>
    <p className="nxo-muted">{detail}</p>
    <label className="nxo-field">Reason or support reference<input className="nx-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="For example: customer asked on WhatsApp, 11 Dec"/></label>
    <div className="nxo-two">
      <label className="nxo-field">Owner password<PasswordInput className="nx-input" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}/></label>
      <label className="nxo-field">Fresh authenticator code<input className="nx-input nxo-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}/></label>
    </div>
    <small className="nxo-muted">Each code works once. If you just used one, wait for the next code.</small>
    <div className="nxo-actions">
      <button type="button" className="nxo-btn nxo-btn--ghost" onClick={onCancel} disabled={busy}>Cancel</button>
      <button type="button" className={`nxo-btn ${danger ? 'nxo-btn--danger' : 'nxo-btn--primary'}`} disabled={!ready || busy} onClick={() => onConfirm({ reason: reason.trim(), password, code })}>{busy ? 'Applying…' : 'Confirm and apply'}</button>
    </div>
  </div>;
}

function Bars({ data }: { data: { date: string; count: number }[] }) {
  const max = Math.max(1, ...data.map(d => d.count)); const w = 100 / data.length;
  return <svg className="nxo-bars" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`Sign-ups per day for the last 30 days, ${data.reduce((a, d) => a + d.count, 0)} in total`}>
    {data.map((d, i) => <rect key={d.date} x={i * w + w * .15} width={w * .7} y={40 - (d.count / max) * 38} height={Math.max(.6, (d.count / max) * 38)} rx=".6"><title>{`${date(d.date)}: ${d.count}`}</title></rect>)}
  </svg>;
}

export default function OwnerConsole({ ownerEmail, onSignedOut }: { ownerEmail: string; onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<ConsoleData>();
  const [stats, setStats] = useState<OwnerStats>();
  const [query, setQuery] = useState(''); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<OwnerOrg>();
  const [report, setReport] = useState<OwnerReport>(); const [reportReason, setReportReason] = useState('');
  const [pending, setPending] = useState<{ action: string; extra?: Record<string, unknown>; title: string; detail: string; danger?: boolean }>();
  const [trialPlan, setTrialPlan] = useState('pro'); const [trialDays, setTrialDays] = useState(14);
  const [userId, setUserId] = useState(''); const [subscriptionId, setSubscriptionId] = useState('');
  const [editing, setEditing] = useState<Plan>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string }>();

  const fail = useCallback((e: unknown) => {
    const err = e as Error & { status?: number };
    if (err.status === 401) { onSignedOut(); return; }
    setNotice({ tone: 'bad', text: err.message || 'Something went wrong. Try again.' });
  }, [onSignedOut]);

  const loadConsole = useCallback(async () => {
    const r = await apiRequest<ConsoleData>(`/saas/owner/console/?q=${encodeURIComponent(search)}&page=${page}`); setData(r.data);
  }, [search, page]);
  const loadStats = useCallback(async () => { const r = await apiRequest<OwnerStats>('/saas/owner/stats/'); setStats(r.data); }, []);

  useEffect(() => { let live = true; void Promise.resolve().then(() => { if (live) void loadConsole().catch(fail); }); return () => { live = false; }; }, [loadConsole, fail]);
  useEffect(() => { let live = true; void Promise.resolve().then(() => { if (live) void loadStats().catch(fail); }); return () => { live = false; }; }, [loadStats, fail]);

  async function refresh() { setBusy(true); try { await Promise.all([loadConsole(), loadStats()]); setNotice(undefined); } catch (e) { fail(e); } finally { setBusy(false); } }

  async function signOut() {
    try { await apiRequest('/saas/owner/session/', { method: 'POST', body: { action: 'logout' } }); } catch { /* the session ends either way */ }
    onSignedOut();
  }

  function openOrg(org: OwnerOrg | { id: string; name: string; email: string }) {
    const full = data?.organizations.find(o => o.id === org.id) ?? { active: true, membership: null, users: 0, ...org } as OwnerOrg;
    setSelected(full); setTrialPlan(full.membership?.plan && full.membership.plan !== 'free' ? full.membership.plan : 'pro'); setReport(undefined); setReportReason(''); setPending(undefined); setUserId(''); setSubscriptionId(full.membership?.subscription_id || '');
  }

  async function openReport() {
    if (!selected) return; setBusy(true); setNotice(undefined);
    try { const r = await apiRequest<OwnerReport>('/saas/owner/report/', { method: 'POST', body: { organization_id: selected.id, reason: reportReason } }); setReport(r.data); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }

  function ask(action: string, extra?: Record<string, unknown>, title?: string, detail?: string) {
    const a = ACTIONS[action];
    setPending({ action, extra, title: title ?? a?.label ?? action, detail: detail ?? a?.detail ?? '', danger: a?.danger });
  }

  async function apply(v: { reason: string; password: string; code: string }) {
    if (!pending) return; setBusy(true); setNotice(undefined);
    try {
      const r = await apiRequest<{ message: string }>('/saas/owner/console/', {
        method: 'POST',
        body: { action: pending.action, organization_id: selected?.id ?? '', plan: trialPlan, days: trialDays, user_id: userId, subscription_id: subscriptionId, ...v, ...pending.extra },
      });
      setNotice({ tone: 'ok', text: `${pending.title}: done. ${r.data.message}` });
      setPending(undefined); if (pending.action === 'plan_save') setEditing(undefined);
      await Promise.all([loadConsole(), loadStats()]);
      if (selected) {
        const fresh = await apiRequest<ConsoleData>(`/saas/owner/console/?q=${encodeURIComponent(selected.email)}&page=1`);
        const o = fresh.data.organizations.find(x => x.id === selected.id); if (o) setSelected(o);
      }
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  const payments = useMemo(() => (data?.billing ?? []) as OwnerPayment[], [data]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 25));
  const mode = data?.health.gateway_mode || stats?.gateway_mode || '';

  return <div className="nxo">
    <header className="nxo-top">
      <Link href="/" className="nxo-brand"><img src="/nexease-brand-icon.png" alt="" width={32} height={32}/>NexEase <span>Owner</span></Link>
      <div className="nxo-top-right">
        <button className="nxo-icon-btn" onClick={() => void refresh()} disabled={busy} aria-label="Refresh"><RefreshCw size={17} aria-hidden="true"/></button>
        <span className="nxo-owner"><ShieldCheck size={16} aria-hidden="true"/>{ownerEmail || 'Owner'}</span>
        <button className="nxo-btn nxo-btn--ghost" onClick={() => void signOut()}><LogOut size={16} aria-hidden="true"/>Sign out</button>
      </div>
    </header>

    <nav className="nxo-tabs" aria-label="Owner console sections">
      {TABS.map(t => <button key={t.id} className="nxo-tab" aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
        <t.icon size={17} aria-hidden="true"/>{t.label}{t.id === 'partners' && !!stats?.partners.pending && <span className="nxo-count">{stats.partners.pending}</span>}
      </button>)}
    </nav>

    {notice && <p className={`nxo-alert nxo-alert--${notice.tone}`} role={notice.tone === 'bad' ? 'alert' : 'status'}>{notice.text}<button aria-label="Dismiss" onClick={() => setNotice(undefined)}><X size={15}/></button></p>}

    <main className="nxo-main">
      {tab === 'overview' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Overview</h1><p>NexEase across all organizations, right now.</p></div>
          <div className="nxo-health">
            <Badge tone={data?.health.payments ? 'ok' : 'warn'}>Payments: {data?.health.payments ? (mode === 'live' ? 'Live' : 'Test mode') : 'Off'}</Badge>
            <Badge tone={data?.health.ai ? 'ok' : 'muted'}><Sparkles size={13} aria-hidden="true"/>AI: {data?.health.ai ? 'On' : 'Off'}</Badge>
          </div></div>
        <div className="nxo-kpis">
          <div className="nxo-kpi"><span><Building2 size={16} aria-hidden="true"/>Organizations</span><b>{stats?.organizations.total ?? '—'}</b><small>{stats ? `+${stats.organizations.new_30d} in 30 days, +${stats.organizations.new_7d} in 7` : ''}</small></div>
          <div className="nxo-kpi"><span><BadgeIndianRupee size={16} aria-hidden="true"/>Paying</span><b>{stats?.subscriptions.paying ?? '—'}</b><small>{stats ? `${stats.subscriptions.trial} on trial` : ''}</small></div>
          <div className="nxo-kpi"><span><Activity size={16} aria-hidden="true"/>Monthly recurring</span><b>{stats ? inr(stats.mrr) : '—'}</b><small>Yearly plans counted as a twelfth</small></div>
          <div className="nxo-kpi"><span><CreditCard size={16} aria-hidden="true"/>Collected, 30 days</span><b>{stats ? inr(stats.revenue_30d) : '—'}</b><small>{stats ? `${stats.payments_30d} payments, after refunds${mode && mode !== 'live' ? ' · test mode' : ''}` : ''}</small></div>
          <div className="nxo-kpi"><span><Users size={16} aria-hidden="true"/>Users</span><b>{stats?.users ?? '—'}</b><small>{stats ? `${stats.subscriptions.expired} expired, ${stats.subscriptions.suspended} suspended` : ''}</small></div>
        </div>
        <div className="nxo-grid2">
          <div className="nxo-card"><h3>Sign-ups, last 30 days</h3>{stats ? <><Bars data={stats.signups}/><div className="nxo-axis"><span>{date(stats.signups[0]?.date)}</span><span>Today</span></div></> : <p className="nxo-empty">Loading…</p>}</div>
          <div className="nxo-card"><h3>Plan mix</h3>
            {stats?.plans.map(p => { const total = Math.max(1, ...stats.plans.map(x => x.paying + x.trial)); return <div key={p.code} className="nxo-mix">
              <span>{p.name}</span><div className="nxo-mix-bar"><i style={{ width: `${(p.paying / total) * 100}%` }}/><i className="nxo-mix-trial" style={{ width: `${(p.trial / total) * 100}%` }}/></div><small>{p.paying} paying · {p.trial} trial</small></div>; })}
            <p className="nxo-legend"><i/>Paying <i className="nxo-mix-trial"/>Trial</p></div>
        </div>
        <div className="nxo-grid2">
          <div className="nxo-card"><h3>Trials ending in 7 days</h3>
            {!stats?.trials_ending.length ? <p className="nxo-empty">No trials end this week.</p> : <ul className="nxo-list">{stats.trials_ending.map(t => <li key={t.organization_id}>
              <div><b>{t.name}</b><small>{t.email} · {t.plan} · ends {date(t.end)}</small></div>
              <button className="nxo-btn nxo-btn--small" onClick={() => { setTab('organizations'); openOrg({ id: t.organization_id, name: t.name, email: t.email }); }}>Open</button></li>)}</ul>}</div>
          <div className="nxo-card"><h3>Newest organizations</h3>
            {!stats?.recent.length ? <p className="nxo-empty">No organizations yet.</p> : <ul className="nxo-list">{stats.recent.map(o => <li key={o.organization_id}>
              <div><b>{o.name}</b><small>{o.email} · joined {date(o.created_at)}</small></div>
              <Badge tone={o.status === 'paying' ? 'ok' : o.status === 'trial' ? 'info' : o.status === 'suspended' ? 'bad' : o.status === 'expired' ? 'warn' : 'muted'}>{o.plan ? `${o.plan} · ${o.status}` : 'No plan'}</Badge></li>)}</ul>}</div>
        </div>
        {stats?.last_owner_action && <p className="nxo-muted">Last owner action: {stats.last_owner_action.action.replace(/:(completed|attempt)$/, '').replaceAll('_', ' ')} by {stats.last_owner_action.actor}, {dateTime(stats.last_owner_action.at)}.</p>}
      </section>}

      {tab === 'organizations' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Organizations</h1><p>{data?.total ?? 0} {search ? 'matching your search' : 'in total'}. Open one to help the customer or change their account.</p></div></div>
        <form className="nxo-search" onSubmit={e => { e.preventDefault(); setPage(1); setSearch(query.trim()); }}>
          <Search size={17} aria-hidden="true"/><input className="nx-input" placeholder="Search by organization name or email" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search organizations"/>
          <button className="nxo-btn nxo-btn--primary">Search</button>
          {search && <button type="button" className="nxo-btn nxo-btn--ghost" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Clear</button>}
        </form>
        <div className="nxo-card nxo-card--flush"><div className="nxo-table-wrap"><table className="nxo-table nxo-orgs">
          <thead><tr><th>Organization</th><th>Plan</th><th>Status</th><th>Renews or ends</th><th className="r">Users</th><th/></tr></thead>
          <tbody>{data?.organizations.map(o => { const s = memberStatus(o.membership); return <tr key={o.id} aria-selected={selected?.id === o.id} onClick={() => openOrg(o)}>
            <td><b>{o.name}</b><small>{o.email}</small></td><td>{o.membership?.plan ?? '—'}{o.membership?.cycle === 'yearly' ? ' · yearly' : ''}</td>
            <td><Badge tone={s.tone}>{s.label}</Badge></td><td>{o.membership ? date(o.membership.end) : '—'}</td><td className="r">{o.users}</td>
            <td className="r"><button className="nxo-btn nxo-btn--small" onClick={e => { e.stopPropagation(); openOrg(o); }}>Open</button></td></tr>; })}
            {data && !data.organizations.length && <tr><td colSpan={6} className="nxo-empty">No organizations match.</td></tr>}</tbody></table></div>
          <div className="nxo-pager"><button className="nxo-icon-btn" disabled={page === 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={17}/></button><span>Page {page} of {pages}</span><button className="nxo-icon-btn" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={17}/></button></div></div>
      </section>}

      {tab === 'plans' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Plans and pricing</h1><p>Changes apply to new subscriptions and trials. Paid subscriptions keep the price and limits they bought. Saving a price unpublishes checkout until you publish again.</p></div></div>
        <div className="nxo-plans">{data?.plans.map(p => <div key={p.code} className="nxo-card nxo-plan">
          <div className="nxo-plan-head"><h3>{p.name}</h3>{p.price > 0 ? <><Badge tone={p.published ? 'ok' : 'muted'}>{p.published ? 'Monthly live' : 'Monthly draft'}</Badge>{!!p.annual_price && <Badge tone={p.annual_published ? 'ok' : 'muted'}>{p.annual_published ? 'Yearly live' : 'Yearly draft'}</Badge>}</> : <Badge tone="info">No checkout needed</Badge>}</div>
          <p className="nxo-price">{inr(p.price)}<small> / month</small></p>{!!p.annual_price && <p className="nxo-muted">{inr(p.annual_price)} / year</p>}
          <dl className="nxo-limits">{Object.entries(p.limits).map(([k, v]) => <div key={k}><dt>{featureLabels[k] ?? k}</dt><dd>{v ? v.toLocaleString('en-IN') : '—'}</dd></div>)}</dl>
          <button className="nxo-btn" onClick={() => { setEditing({ ...p, limits: { ...p.limits } }); setPending(undefined); }}>Edit price and limits</button>
        </div>)}</div>
        {editing && <div className="nxo-card nxo-stack">
          <div className="nxo-head"><h3>Edit {editing.name}</h3><button className="nxo-icon-btn" onClick={() => { setEditing(undefined); setPending(undefined); }} aria-label="Close"><X size={17}/></button></div>
          <label className="nxo-field nxo-narrow">Monthly price, final amount including GST (₹)<input className="nx-input" type="number" min={1} value={editing.price} onChange={e => setEditing({ ...editing, price: Number(e.target.value) })}/></label>
          <div className="nxo-limit-grid">{Object.entries(editing.limits).map(([k, v]) => <label key={k} className="nxo-field">{featureLabels[k] ?? k}<input className="nx-input" type="number" min={0} value={v} onChange={e => setEditing({ ...editing, limits: { ...editing.limits, [k]: Number(e.target.value) } })}/></label>)}</div>
          {pending ? <Confirm {...pending} busy={busy} onCancel={() => setPending(undefined)} onConfirm={v => void apply(v)}/> : <div className="nxo-actions">
            <button className="nxo-btn nxo-btn--primary" onClick={() => ask('plan_save', { plan: editing.code, price: editing.price, limits: editing.limits }, `Save ${editing.name} pricing`, `Saves ₹${editing.price} a month and these limits as a draft. Checkout for this plan is unpublished until you publish it again.`)}>Save draft</button>
            <button className="nxo-btn" disabled={!data?.health.payments} onClick={() => ask('plan_publish', { plan: editing.code }, `Publish ${editing.name} monthly checkout`, 'Creates the monthly plan at the payment gateway so customers can buy it.')}>Publish monthly</button>
            {!!editing.annual_price && <button className="nxo-btn" disabled={!data?.health.payments} onClick={() => ask('plan_publish', { plan: editing.code, cycle: 'yearly' }, `Publish ${editing.name} yearly checkout`, `Creates the yearly plan (${inr(editing.annual_price ?? 0)}) at the payment gateway.`)}>Publish yearly</button>}
            {!data?.health.payments && <small className="nxo-muted">Publishing needs the payment gateway to be set up.</small>}
          </div>}
        </div>}
      </section>}

      {tab === 'payments' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Subscription payments</h1><p>Latest 100 verified payments{mode ? ` in ${mode === 'live' ? 'live' : 'test'} mode` : ''}. This is NexEase subscription income, separate from customers’ own sales.</p></div></div>
        <div className="nxo-card nxo-card--flush"><div className="nxo-table-wrap"><table className="nxo-table">
          <thead><tr><th>Paid on</th><th>Organization</th><th className="r">Amount</th><th className="r">Refunded</th><th>Period</th><th>Receipt</th></tr></thead>
          <tbody>{payments.map((p, i) => { const org = data?.organizations.find(o => o.id === p.organization_id); return <tr key={i}>
            <td>{date(p.paid_at)}</td><td>{org ? <b>{org.name}</b> : <code>{(p.organization_id ?? '').slice(-8) || '—'}</code>}<small>{p.subscription_id}</small></td>
            <td className="r">{inr((p.amount_paise ?? 0) / 100)}</td><td className="r">{p.refunded_paise ? inr(p.refunded_paise / 100) : '—'}</td>
            <td>{p.period_start ? `${date(p.period_start)} – ${date(p.period_end)}` : '—'}</td>
            <td>{p.receipt_url ? <a href={p.receipt_url} target="_blank" rel="noreferrer" className="nxo-link">Open<ExternalLink size={13} aria-hidden="true"/></a> : '—'}</td></tr>; })}
            {!payments.length && <tr><td colSpan={6} className="nxo-empty">No verified payments yet.</td></tr>}</tbody></table></div></div>
      </section>}

      {tab === 'partners' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Partners</h1><p>CA and accountant referral partners.</p></div></div>
        <div className="nxo-kpis nxo-kpis--3">
          <div className="nxo-kpi"><span>Waiting for approval</span><b>{stats?.partners.pending ?? '—'}</b></div>
          <div className="nxo-kpi"><span>Approved</span><b>{stats?.partners.approved ?? '—'}</b></div>
          <div className="nxo-kpi"><span>All applications</span><b>{stats?.partners.total ?? '—'}</b></div>
        </div>
        <div className="nxo-grid2">
          <Link href="/owner/partners" className="nxo-card nxo-tile"><Handshake size={22} aria-hidden="true"/><div><h3>Partner applications</h3><p className="nxo-muted">Check identity and email, then approve or reject.</p></div><ChevronRight size={18} aria-hidden="true"/></Link>
          <Link href="/owner/partner-payouts" className="nxo-card nxo-tile"><BadgeIndianRupee size={22} aria-hidden="true"/><div><h3>Partner payouts</h3><p className="nxo-muted">See commission due and record payouts.</p></div><ChevronRight size={18} aria-hidden="true"/></Link>
        </div>
      </section>}

      {tab === 'audit' && <section className="nxo-stack">
        <div className="nxo-head"><div><h1>Audit log</h1><p>The latest 50 owner sign-ins, customer-data views and account changes.</p></div></div>
        <div className="nxo-card nxo-card--flush"><div className="nxo-table-wrap"><table className="nxo-table">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Organization</th><th>Reason</th></tr></thead>
          <tbody>{data?.audit.map((a, i) => <tr key={i}><td>{dateTime(a.at)}</td><td>{a.actor}</td>
            <td><Badge tone={a.action.includes('failed') ? 'bad' : a.action.endsWith(':completed') ? 'ok' : 'muted'}>{a.action.replaceAll('_', ' ').replace(':', ' · ')}</Badge></td>
            <td>{a.organization_id ? (data.organizations.find(o => o.id === a.organization_id)?.name ?? <code>{a.organization_id.slice(-8)}</code>) : '—'}</td><td>{a.reason || '—'}</td></tr>)}
            {data && !data.audit.length && <tr><td colSpan={5} className="nxo-empty">Nothing recorded yet.</td></tr>}</tbody></table></div></div>
      </section>}
    </main>

    {selected && <div className="nxo-drawer-back" onClick={() => setSelected(undefined)}>
      <aside className="nxo-drawer" role="dialog" aria-modal="true" aria-label={`${selected.name}: account`} onClick={e => e.stopPropagation()}>
        <div className="nxo-drawer-head"><div><h2>{selected.name}</h2><p className="nxo-muted">{selected.email}</p></div><button className="nxo-icon-btn" onClick={() => setSelected(undefined)} aria-label="Close"><X size={18}/></button></div>
        <dl className="nxo-facts">
          <div><dt>Status</dt><dd><Badge tone={memberStatus(selected.membership).tone}>{memberStatus(selected.membership).label}</Badge></dd></div>
          <div><dt>Plan</dt><dd>{selected.membership ? `${selected.membership.plan}${selected.membership.cycle === 'yearly' ? ' · yearly' : ''}` : '—'}</dd></div>
          <div><dt>Ends or renews</dt><dd>{selected.membership ? date(selected.membership.end) : '—'}</dd></div>
          <div><dt>Users</dt><dd>{selected.users}</dd></div>
        </dl>

        {pending ? <Confirm {...pending} busy={busy} onCancel={() => setPending(undefined)} onConfirm={v => void apply(v)}/> : <>
          <section className="nxo-group"><h3>Subscription</h3>
            <div className="nxo-two"><label className="nxo-field">Trial plan<select className="nx-input" value={trialPlan} onChange={e => setTrialPlan(e.target.value)}>{data?.plans.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}</select></label>
              <label className="nxo-field">Days<input className="nx-input" type="number" min={1} max={90} value={trialDays} onChange={e => setTrialDays(Number(e.target.value))}/></label></div>
            <div className="nxo-actions nxo-actions--wrap">
              <button className="nxo-btn nxo-btn--primary" onClick={() => ask('grant_trial', undefined, `Give ${trialDays}-day ${data?.plans.find(p => p.code === trialPlan)?.name ?? trialPlan} trial`)}>Grant trial</button>
              {selected.membership?.suspended ? <button className="nxo-btn" onClick={() => ask('restore')}>Restore</button> : <button className="nxo-btn nxo-btn--danger-ghost" onClick={() => ask('suspend')}>Suspend</button>}
            </div>
            <div className="nxo-inline"><input className="nx-input" placeholder="Subscription ID, e.g. sub_…" value={subscriptionId} onChange={e => setSubscriptionId(e.target.value)} aria-label="Subscription ID"/><button className="nxo-btn" disabled={!subscriptionId} onClick={() => ask('reconcile')}>Re-check payment</button></div>
          </section>
          <section className="nxo-group"><h3>Modules</h3><div className="nxo-actions nxo-actions--wrap">
            <button className="nxo-btn" onClick={() => ask('workforce_on')}>Workforce on</button><button className="nxo-btn" onClick={() => ask('workforce_off')}>Workforce off</button>
            <button className="nxo-btn" onClick={() => ask('expenses_on')}>Expenses on</button><button className="nxo-btn" onClick={() => ask('expenses_off')}>Expenses off</button></div></section>
          <section className="nxo-group"><h3>Support report and users</h3>
            <p className="nxo-muted">Opens the customer’s users and latest records. Your reason is saved in the audit log.</p>
            <div className="nxo-inline"><input className="nx-input" placeholder="Support reason, e.g. ticket #12" value={reportReason} onChange={e => setReportReason(e.target.value)} aria-label="Support reason"/><button className="nxo-btn" disabled={busy || reportReason.trim().length < 5} onClick={() => void openReport()}><FileSearch size={16} aria-hidden="true"/>Open report</button></div>
            {report && <>
              <div className="nxo-users">{report.users.map(u => <label key={u.id} className="nxo-user"><input type="radio" name="owner-user" checked={userId === u.id} onChange={() => setUserId(u.id)}/>
                <span><b>{u.name || u.email}</b><small>{u.email} · {u.role || 'user'}</small></span><Badge tone={u.active ? 'ok' : 'muted'}>{u.active ? 'Active' : 'Disabled'}</Badge></label>)}</div>
              <div className="nxo-actions nxo-actions--wrap">
                <button className="nxo-btn" disabled={!userId} onClick={() => ask('reset_password')}>Send password reset</button>
                <button className="nxo-btn" disabled={!userId} onClick={() => ask('revoke_sessions')}>Sign out everywhere</button>
                <button className="nxo-btn" disabled={!userId} onClick={() => ask('enable_user')}>Enable</button>
                <button className="nxo-btn nxo-btn--danger-ghost" disabled={!userId} onClick={() => ask('disable_user')}>Disable</button></div>
              {(['invoices', 'bills', 'journals', 'payroll', 'ai_usage', 'activity'] as const).map(k => <details key={k} className="nxo-details"><summary>{k.replaceAll('_', ' ')} <small>({(report[k] as unknown[]).length})</small></summary><DataTable rows={report[k] as Record<string, unknown>[]}/></details>)}
            </>}
          </section>
        </>}
      </aside>
    </div>}
  </div>;
}
