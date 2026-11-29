"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, CheckCircle2, EyeOff, FileText, Link2, ReceiptText, Upload } from "lucide-react";
import SearchSelect from "@/components/search-select";
import { apiRequest } from "@/lib/api/client";
import { inr as rupees } from "./banking-format";
import type { AccountSummary, Category } from "./banking-hub";

export type ReviewLine = {
  statement_id: string; line_number: string; bank_account_id: string; date: string; description: string; reference: string; direction: "IN" | "OUT"; amount: string;
  documents: { kind: "invoice" | "bill"; id: string; number: string; party: string; balance: string; score: number; reasons: string[]; part: boolean }[];
  entries: { id: string; number: string; date: string; description: string }[];
  category: string; keyword: string;
};

const d = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });

function LineCard({ line, categories, onDone }: { line: ReviewLine; categories: Category[]; onDone: (message: string) => void }) {
  const [category, setCategory] = useState(line.category);
  const [remember, setRemember] = useState(false);
  const [keyword, setKeyword] = useState(line.keyword);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = categories.filter((c) => c.direction === line.direction);
  const isIn = line.direction === "IN";

  async function act(body: Record<string, unknown>) {
    setBusy(true); setError("");
    try {
      const r = await apiRequest<{ message: string }>("/business/banking/line-action/", { method: "POST", body: { statement_id: line.statement_id, line_number: line.line_number, ...body } });
      onDone(r.data.message);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save."); setBusy(false); }
  }

  return (
    <li className="nbk-line" aria-busy={busy}>
      <div className="nbk-line-head">
        <span className="nbk-dir" data-dir={line.direction}>{isIn ? <ArrowDownLeft size={15} aria-hidden="true" /> : <ArrowUpRight size={15} aria-hidden="true" />}</span>
        <div className="nbk-line-text"><strong>{line.description}</strong><small>{d(line.date)}{line.reference ? <> <span aria-hidden="true">|</span> {line.reference}</> : null}</small></div>
        <b className="nbk-line-amt" data-dir={line.direction}>{isIn ? "+" : "−"}{rupees(line.amount)}</b>
      </div>

      {line.documents.length || line.entries.length ? (
        <div className="nbk-suggest">
          <span className="nbk-suggest-label">Suggested</span>
          {line.documents.map((doc) => (
            <button key={doc.id} type="button" className="nbk-pick" disabled={busy} onClick={() => void act({ action: "document", document_kind: doc.kind, document_id: doc.id })}>
              {doc.kind === "invoice" ? <FileText size={15} aria-hidden="true" /> : <ReceiptText size={15} aria-hidden="true" />}
              <span><b>{isIn ? "Record receipt" : "Record payment"} for {doc.number}</b><small>{doc.party} <span aria-hidden="true">|</span> {doc.part ? `part payment, ${rupees(doc.balance)} due` : `${rupees(doc.balance)} due`}</small><small className="nbk-why">{doc.reasons.join(", ")}</small></span>
            </button>
          ))}
          {line.entries.map((t) => (
            <button key={t.id} type="button" className="nbk-pick" disabled={busy} onClick={() => void act({ action: "match", transaction_id: t.id })}>
              <Link2 size={15} aria-hidden="true" />
              <span><b>Match entry {t.number}</b><small>{t.description || "Bank entry"} <span aria-hidden="true">|</span> {d(t.date)}</small></span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="nbk-book">
        <label><span>Book as</span>
          <SearchSelect aria-label={`Category for ${line.description}`} className="nx-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            {options.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </SearchSelect>
        </label>
        <button type="button" className="nx-button nx-btn-sm" disabled={busy} onClick={() => void act({ action: "categorise", category, remember, keyword })}><CheckCircle2 size={14} aria-hidden="true" />Book</button>
        <button type="button" className="nbk-ignore" disabled={busy} onClick={() => void act({ action: "ignore" })} title="Does not affect your books"><EyeOff size={14} aria-hidden="true" />Ignore</button>
      </div>
      <div className="nbk-remember">
        <label className="nbk-check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Always book lines containing</span></label>
        <input aria-label="Rule keyword" className="nx-input nbk-kw" value={keyword} disabled={!remember} onChange={(e) => setKeyword(e.target.value.toUpperCase())} />
        <span className="nbk-muted">this way</span>
      </div>
      {error ? <p role="alert" className="nbk-error">{error}</p> : null}
    </li>
  );
}

export default function ReviewQueue({ accountId, accounts, onAccount, categories, onChanged, onImport }: { accountId: string; accounts: AccountSummary[]; onAccount: (id: string) => void; categories: Category[]; onChanged: () => void; onImport: () => void }) {
  const q = useQuery({ queryKey: ["banking-review", accountId], queryFn: async () => (await apiRequest<{ lines: ReviewLine[]; total: number }>(`/business/banking/review/${accountId ? `?bank_account_id=${accountId}` : ""}`)).data });
  const [message, setMessage] = useState("");
  const lines = q.data?.lines ?? [];
  const inTotal = lines.filter((l) => l.direction === "IN").reduce((t, l) => t + Number(l.amount), 0);
  const outTotal = lines.filter((l) => l.direction === "OUT").reduce((t, l) => t + Number(l.amount), 0);

  return (
    <section className="nbk-card nbk-review" aria-labelledby="nbk-review-title">
      <header>
        <div><h2 id="nbk-review-title">Bank lines to review</h2><p>{lines.length ? `${q.data?.total} ${q.data?.total === 1 ? "line" : "lines"}: ${rupees(inTotal)} in, ${rupees(outTotal)} out. Pick a suggestion, or choose what it was and click Book.` : "Lines that could not be matched automatically appear here."}</p></div>
        {accounts.length > 1 ? (
          <SearchSelect aria-label="Account to review" className="nx-input nbk-filter" value={accountId} onChange={(e) => onAccount(e.target.value)}>
            <option value="">All bank accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </SearchSelect>
        ) : null}
      </header>
      {message ? <p role="status" className="nbk-ok-msg"><CheckCircle2 size={15} aria-hidden="true" />{message}</p> : null}
      {q.error ? <p role="alert" className="nbk-error">{q.error.message}</p> : null}
      {lines.length ? (
        <ul className="nbk-lines-list">{lines.map((l) => <LineCard key={`${l.statement_id}-${l.line_number}`} line={l} categories={categories} onDone={(m) => { setMessage(m); void q.refetch(); onChanged(); }} />)}</ul>
      ) : q.isLoading ? <p className="nbk-empty">Loading…</p> : (
        <div className="nbk-allclear"><CheckCircle2 size={28} aria-hidden="true" /><strong>Nothing to review</strong><span>Every imported bank line is matched or booked. Import the next statement when it is available.</span>
          <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={onImport}><Upload size={14} aria-hidden="true" />Import statement</button></div>
      )}
    </section>
  );
}
