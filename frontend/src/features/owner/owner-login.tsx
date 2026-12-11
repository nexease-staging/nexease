"use client";
import { useState } from 'react';
import Link from 'next/link';
import { KeyRound, LockKeyhole, ShieldCheck, Smartphone } from 'lucide-react';
import PasswordInput from '@/components/password-input';
import { apiRequest, clearCSRFToken } from '@/lib/api/client';

/** Owner sign-in: email, password and a fresh 6-digit authenticator code. */
export default function OwnerLogin({ onSignedIn }: { onSignedIn: (email: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const r = await apiRequest<{ authenticated: boolean; email: string }>('/saas/owner/session/', { method: 'POST', body: { email, password, code } });
      clearCSRFToken();
      setPassword(''); setCode('');
      onSignedIn(r.data.email || email);
    } catch (err) {
      setCode('');
      setError((err as Error).message || 'Sign-in failed. Check your details and try again.');
    } finally { setBusy(false); }
  }

  return <main className="nxo-login">
    <section className="nxo-login-side" aria-hidden="false">
      <Link href="/" className="nxo-brand nxo-brand--light"><img src="/nexease-brand-icon.png" alt="" width={36} height={36}/>NexEase</Link>
      <div>
        <p className="nxo-kicker">Platform owner</p>
        <h1>Run NexEase from one place</h1>
        <p className="nxo-login-lede">See organizations, subscriptions, revenue and partners, and help customers, with every change recorded.</p>
        <ul className="nxo-login-points">
          <li><ShieldCheck size={18} aria-hidden="true"/>Password and authenticator code on every sign-in</li>
          <li><KeyRound size={18} aria-hidden="true"/>A fresh code confirms each account change</li>
          <li><LockKeyhole size={18} aria-hidden="true"/>Customer data opens only with a support reason, and it is logged</li>
        </ul>
      </div>
      <p className="nxo-login-foot">Customer admins sign in at <Link href="/login">the NexEase login</Link>, not here.</p>
    </section>

    <section className="nxo-login-main">
      <form className="nxo-login-card" onSubmit={submit} noValidate={false}>
        <div className="nxo-login-icon"><LockKeyhole size={22} aria-hidden="true"/></div>
        <h2>Owner sign-in</h2>
        <p className="nxo-muted">For the NexEase platform owner only.</p>
        {error && <p className="nxo-alert nxo-alert--bad" role="alert">{error}</p>}
        <label className="nxo-field">Email
          <input className="nx-input" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} autoFocus/>
        </label>
        <label className="nxo-field">Password
          <PasswordInput className="nx-input" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}/>
        </label>
        <label className="nxo-field">Authenticator code
          <span className="nxo-code-wrap">
            <Smartphone size={18} aria-hidden="true"/>
            <input className="nx-input nxo-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required placeholder="000000"
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} aria-describedby="owner-code-help"/>
          </span>
        </label>
        <small id="owner-code-help" className="nxo-muted nxo-field-help">The 6-digit code from your authenticator app. Each code works once.</small>
        <button className="nx-button nxo-login-btn" disabled={busy || code.length !== 6}>{busy ? 'Signing in…' : 'Sign in securely'}</button>
        <details className="nxo-help">
          <summary>Lost your authenticator or password?</summary>
          <p>In the backend shell (Render → nexease-backend-singapore → Shell), run <code>python manage.py setup_owner --recover</code>. It asks for a new password and shows a new authenticator key to add to your app. Old sessions and the old key stop working.</p>
        </details>
      </form>
    </section>
  </main>;
}
