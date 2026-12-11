"use client";

import { useState } from "react";
import { MonitorPlay } from "lucide-react";
import { apiRequest } from "@/lib/api/client";

/** Opens the shared, view-only demo business with example data. */
export async function openDemo() {
  await apiRequest("/auth/demo/", { method: "POST", body: {} });
  // A full load, so the app starts with the new demo session instead of the cached signed-out state.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/dashboard");
}

export function DemoButton({ variant = "solid" }: { variant?: "solid" | "light" | "nav" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start() {
    setBusy(true);
    setError("");
    try {
      await openDemo();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The demo could not open. Please try again.");
      setBusy(false);
    }
  }

  if (variant === "nav") {
    return (
      <button type="button" className="nxw-nav-demo" onClick={start} disabled={busy} title={error || undefined}>
        {busy ? "Opening…" : "Live demo"}
      </button>
    );
  }
  return (
    <span className="nxw-demo-wrap">
      <button type="button" className="nxw-dl nxw-demo" data-tone={variant} onClick={start} disabled={busy} aria-describedby={error ? "nxw-demo-error" : undefined}>
        <MonitorPlay size={20} aria-hidden="true" />
        <span><b>{busy ? "Opening the demo…" : "Explore demo account"}</b><small>Example business, every module, no sign-up</small></span>
      </button>
      {error ? <span id="nxw-demo-error" role="alert" className="nxw-demo-error">{error}</span> : null}
    </span>
  );
}
