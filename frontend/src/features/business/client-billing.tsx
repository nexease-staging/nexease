"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FilePlus2 } from "lucide-react";
import NexDialog from "@/components/nex-dialog";
import { apiRequest } from "@/lib/api/client";
import { num, rupees } from "@/features/dashboard/format";
import { TaxSelection } from "./invoice-settings";
import { getWorkforceSummary, type SiteRow } from "./workforce-dashboard";

const iso = (d: Date) => d.toLocaleDateString("en-CA");
const plusDays = (day: string, n: number) => { const d = new Date(day + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };
/** Early in a month you usually bill the month that just ended. */
const defaultMonth = () => { const d = new Date(); if (d.getDate() <= 10) d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function ClientBilling() {
  const qc = useQueryClient();
  const summary = useQuery({ queryKey: ["workforce-summary"], queryFn: getWorkforceSummary });
  const [site, setSite] = useState<SiteRow | null>(null);
  const [month, setMonth] = useState(defaultMonth());
  const [date, setDate] = useState(iso(new Date()));
  const [due, setDue] = useState(plusDays(iso(new Date()), 15));
  const [supply, setSupply] = useState("taxable");
  const [pos, setPos] = useState("");
  const [sac, setSac] = useState("998519");
  const [tax, setTax] = useState("18");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ number: string; existing: boolean; site: string } | null>(null);
  const sites = summary.data?.clients?.sites ?? [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!site) return;
    setBusy(true); setError("");
    try {
      const x = await apiRequest<{ invoice_number: string; existing: boolean }>("/business/labour-invoice/", { method: "POST", body: { site_id: site.site_id, month, invoice_date: date, due_date: due, tax_rate: tax, hsn_code: sac, billing_details: { supply_type: supply, place_of_supply: pos } } });
      setDone({ number: x.data.invoice_number, existing: x.data.existing, site: site.site });
      setSite(null);
      await qc.invalidateQueries({ queryKey: ["workforce-summary"] });
      void qc.invalidateQueries({ queryKey: ["workforce-balances"] });
      void qc.invalidateQueries({ queryKey: ["invoices"] });
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create the invoice."); }
    finally { setBusy(false); }
  }

  return (
    <section className="nwf-card nwb" aria-labelledby="nwb-title">
      <header><div><h2 id="nwb-title">Bill approved site work</h2><p>Each site is billed once a month from its approved attendance at the site&rsquo;s billing rate. The client, rates and days are filled in for you.</p></div></header>
      {done ? (
        <p role="status" className="nwb-done"><CheckCircle2 size={16} aria-hidden="true" />{done.existing ? `${done.site} already has invoice ${done.number} for that month.` : `Draft invoice ${done.number} created for ${done.site}.`} <Link href="/invoices" className="nwf-strong-link">Open invoices to check and issue it</Link></p>
      ) : null}
      {summary.error ? <p role="alert" className="nwp-error">{summary.error.message}</p> : null}
      {sites.length ? (
        <table className="nwf-table">
          <caption className="sr-only">Sites and work not yet billed</caption>
          <thead><tr><th scope="col">Site and client</th><th scope="col">Workers</th><th scope="col">Not billed</th><th scope="col">Client owes</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.site_id}>
                <th scope="row"><strong>{s.site}</strong><small>{s.client || s.customer_code || "Link a client to this site first"}{s.drafts ? <> <span aria-hidden="true">|</span> {s.drafts} draft {s.drafts === 1 ? "invoice" : "invoices"} to issue</> : null}</small></th>
                <td data-label="Workers">{s.workers}</td>
                <td data-label="Not billed">{num(s.unbilled) ? <b>{rupees(s.unbilled)}</b> : "–"}</td>
                <td data-label="Client owes">{num(s.outstanding) ? rupees(s.outstanding) : "–"}</td>
                <td className="nwb-act"><button type="button" className="nx-button nx-btn-sm" disabled={!num(s.unbilled) || !s.customer_code} onClick={() => { setSite(s); setError(""); setDone(null); }}><FilePlus2 size={14} aria-hidden="true" />Create invoice</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : summary.isLoading ? <p className="nwf-empty">Loading sites…</p> : <p className="nwf-empty">No client sites yet. Add a site and link it to a customer under Client sites.</p>}

      {site ? (
        <NexDialog title={`Invoice for ${site.site}`} busy={busy} onClose={() => setSite(null)}>
          <form onSubmit={submit} className="nwp-pay">
            <p className="nwp-pay-sum">Client: <b>{site.client || site.customer_code}</b>. All approved work for the chosen month goes on one invoice line at the site&rsquo;s billing rates, plus overtime at the client OT rate.</p>
            <label><span>Work month</span><input required type="month" className="nx-input" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
            <div className="nwb-two">
              <label><span>Invoice date</span><input required type="date" className="nx-input" value={date} onChange={(e) => { setDate(e.target.value); if (e.target.value) setDue(plusDays(e.target.value, 15)); }} /></label>
              <label><span>Due date</span><input type="date" className="nx-input" value={due} min={date} onChange={(e) => setDue(e.target.value)} /></label>
            </div>
            <TaxSelection value={supply} onChange={setSupply} />
            <div className="nwb-two">
              <label><span>GST rate %</span><input required type="number" min="0" max="100" step="0.01" className="nx-input" value={tax} onChange={(e) => setTax(e.target.value)} /></label>
              <label><span>SAC code</span><input className="nx-input" value={sac} maxLength={6} onChange={(e) => setSac(e.target.value)} /></label>
            </div>
            <label><span>Place of supply state code (blank uses the client&rsquo;s state)</span><input className="nx-input" value={pos} maxLength={2} onChange={(e) => setPos(e.target.value)} /></label>
            {error ? <p role="alert" className="nwp-error">{error}</p> : null}
            <div className="nwp-pay-actions"><button type="button" className="nx-button nx-secondary" disabled={busy} onClick={() => setSite(null)}>Cancel</button><button type="submit" className="nx-button" disabled={busy}>{busy ? "Creating…" : "Create draft invoice"}</button></div>
          </form>
        </NexDialog>
      ) : null}
    </section>
  );
}
