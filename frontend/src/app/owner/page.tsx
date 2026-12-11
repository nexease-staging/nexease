"use client";
import { useEffect, useState } from 'react';
import OwnerLogin from '@/features/owner/owner-login';
import OwnerConsole from '@/features/owner/owner-console';
import { apiRequest } from '@/lib/api/client';

export default function OwnerPage() {
  const [state, setState] = useState<{ checked: boolean; email: string; authenticated: boolean }>({ checked: false, email: '', authenticated: false });
  useEffect(() => {
    let live = true;
    apiRequest<{ authenticated: boolean; email?: string }>('/saas/owner/session/')
      .then(r => { if (live) setState({ checked: true, authenticated: r.data.authenticated, email: r.data.email ?? '' }); })
      .catch(() => { if (live) setState({ checked: true, authenticated: false, email: '' }); });
    return () => { live = false; };
  }, []);
  if (!state.checked) return <main className="nxo-loading" aria-busy="true">Checking owner session…</main>;
  if (!state.authenticated) return <OwnerLogin onSignedIn={email => setState({ checked: true, authenticated: true, email })}/>;
  return <OwnerConsole ownerEmail={state.email} onSignedOut={() => setState({ checked: true, authenticated: false, email: '' })}/>;
}
