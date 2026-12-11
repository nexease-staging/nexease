"use client";

import { useState } from "react";
import { useAuth } from "@/features/auth/auth-context";

/** Shown across the app while a visitor explores the shared demo business. */
export default function DemoBanner() {
  const { authentication, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!authentication?.authentication.demo) return null;

  async function leave(to: string) {
    setBusy(true);
    try {
      await signOut();
    } catch {
      // The demo session is short-lived; leaving still works if sign-out could not be confirmed.
    }
    window.location.assign(to);
  }

  return (
    <div className="nx-demo-banner" role="status">
      <p><b>You are exploring a demo business.</b> The figures are examples and nothing you change is saved.</p>
      <div>
        <button type="button" className="nx-demo-start" onClick={() => leave("/signup")} disabled={busy}>Create your free workspace</button>
        <button type="button" className="nx-demo-exit" onClick={() => leave("/")} disabled={busy}>Exit demo</button>
      </div>
    </div>
  );
}
