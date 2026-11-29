"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import SearchSelect from "@/components/search-select";
import { apiRequest } from "@/lib/api/client";
import type { Category } from "./banking-hub";

type Rule = { id: string; revision: number; data: { name?: string; keywords: string; direction: "in" | "out" | "any"; category: string; active?: boolean; times_applied?: string } };

const BUILT_IN = [
  ["Bank charges", "CHG, CHARGES, COMMISSION, SMS ALERT, MIN BAL, AMC, ANNUAL FEE…", "Money out"],
  ["Interest received", "INT PD, CREDIT INTEREST, SB INT, INTEREST…", "Money in"],
];

export default function BankRules({ categories }: { categories: Category[] }) {
  const q = useQuery({ queryKey: ["bank-rules"], queryFn: async () => (await apiRequest<{ records: Rule[] }>("/business/records/bank_rules/")).data.records });
  const [keywords, setKeywords] = useState("");
  const [category, setCategory] = useState("exp_other");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = (key: string) => categories.find((c) => c.key === key)?.label ?? key;

  async function add(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    const cat = categories.find((c) => c.key === category);
    try {
      await apiRequest("/business/records/bank_rules/", { method: "POST", body: { data: { name: `${cat?.label}: ${keywords.toUpperCase()}`, keywords: keywords.toUpperCase(), direction: cat?.direction === "IN" ? "in" : "out", category, active: true } } });
      setKeywords(""); await q.refetch();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the rule."); }
    finally { setBusy(false); }
  }

  async function toggle(r: Rule) {
    await apiRequest(`/business/records/bank_rules/${r.id}/`, { method: "PATCH", body: { revision: r.revision, data: { ...r.data, active: !(r.data.active ?? true) } } }).catch((e) => setError(e.message));
    void q.refetch();
  }

  return (
    <section className="nbk-card" aria-labelledby="nbk-rules">
      <header><div><h2 id="nbk-rules">Bank rules</h2><p>When a statement line&apos;s narration contains the words, it is booked automatically on import. Your rules run before the built-in ones. Untick Active to stop a rule. Tip: tick &ldquo;Always book lines containing&rdquo; while reviewing to create a rule in one step.</p></div></header>
      <form className="nbk-rule-form" onSubmit={add}>
        <label><span>Narration contains</span><input aria-label="Narration contains" required className="nx-input" placeholder="For example: MSEDCL, AIRTEL" value={keywords} onChange={(e) => setKeywords(e.target.value)} /></label>
        <label><span>Book as</span><SearchSelect aria-label="Book as" className="nx-input" value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map((c) => <option key={c.key} value={c.key}>{c.label} ({c.direction === "IN" ? "money in" : "money out"})</option>)}</SearchSelect></label>
        <button type="submit" className="nx-button" disabled={busy || !keywords.trim()}><Plus size={15} aria-hidden="true" />Add rule</button>
      </form>
      {error ? <p role="alert" className="nbk-error">{error}</p> : null}
      <table className="nbk-table">
        <caption className="sr-only">Bank rules</caption>
        <thead><tr><th scope="col">Narration contains</th><th scope="col">Book as</th><th scope="col">Used</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {(q.data ?? []).map((r) => (
            <tr key={r.id} data-off={r.data.active === false}>
              <th scope="row"><strong>{r.data.keywords}</strong><small>{r.data.direction === "in" ? "Money in" : r.data.direction === "out" ? "Money out" : "Any"}</small></th>
              <td data-label="Book as">{label(r.data.category)}</td>
              <td data-label="Used">{Number(r.data.times_applied ?? 0)} times</td>
              <td className="nbk-row-actions">
                <label className="nbk-check"><input type="checkbox" checked={r.data.active !== false} onChange={() => void toggle(r)} /><span>Active</span></label>
              </td>
            </tr>
          ))}
          {BUILT_IN.map(([name, words, dir]) => (
            <tr key={name} className="nbk-builtin">
              <th scope="row"><strong>{words}</strong><small>{dir}, built in</small></th>
              <td data-label="Book as">{name}</td><td data-label="Used">Always on</td><td />
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
