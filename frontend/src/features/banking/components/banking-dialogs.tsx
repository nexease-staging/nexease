"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, FileUp, ListChecks } from "lucide-react";
import NexDialog from "@/components/nex-dialog";
import SearchSelect from "@/components/search-select";
import { apiRequest } from "@/lib/api/client";
import { inr as rupees } from "./banking-format";
import type { AccountSummary, Category } from "./banking-hub";

const d = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

type ImportResult = {
  statement_id: string; lines: number; duplicates_skipped: number; opening_balance: string; closing_balance: string; start: string; end: string;
  reconcile?: { matched: number; receipts: number; payments: number; rules: number; review: number };
};

export function ImportStatementDialog({ accounts, accountId, onClose, onDone, onReview }: { accounts: AccountSummary[]; accountId: string; onClose: () => void; onDone: (statementId?: string) => void; onReview: () => void }) {
  const [account, setAccount] = useState(accountId || accounts[0]?.id || "");
  const [file, setFile] = useState<File | null>(null);
  const [auto, setAuto] = useState(true);
  const [opening, setOpening] = useState("");
  const [needOpening, setNeedOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) { setError("Choose the statement file."); return; }
    setBusy(true); setError("");
    const form = new FormData();
    form.append("file", file); form.append("bank_account_id", account); form.append("auto_reconcile", auto ? "true" : "false");
    if (opening) form.append("opening_balance", opening);
    try {
      const r = (await apiRequest<ImportResult>("/business/banking/import/", { method: "POST", body: form })).data;
      setResult(r); onDone(r.statement_id);
    } catch (err) {
      const text = err instanceof Error ? err.message : "Import failed.";
      if (/opening balance/i.test(text)) setNeedOpening(true);
      setError(text);
    } finally { setBusy(false); }
  }

  if (result) {
    const r = result.reconcile;
    const auto_done = r ? r.matched + r.receipts + r.payments + r.rules : 0;
    return (
      <NexDialog title="Statement imported" onClose={onClose}>
        <div className="nbk-result">
          <p className="nbk-result-head"><CheckCircle2 size={18} aria-hidden="true" />{result.lines} lines from {d(result.start)} to {d(result.end)}. Closing balance {rupees(result.closing_balance)}.</p>
          {result.duplicates_skipped ? <p className="nbk-note">{result.duplicates_skipped} {result.duplicates_skipped === 1 ? "line was" : "lines were"} already imported earlier and skipped.</p> : null}
          {r ? (
            <>
              <ul className="nbk-result-list">
                <li><b>{r.matched}</b> matched to entries already in NexEase</li>
                <li><b>{r.receipts}</b> customer receipts recorded against invoices</li>
                <li><b>{r.payments}</b> supplier payments recorded against bills</li>
                <li><b>{r.rules}</b> booked by rules (bank charges, interest and your rules)</li>
                <li data-tone={r.review ? "warn" : "ok"}><b>{r.review}</b> {r.review === 1 ? "needs" : "need"} your review</li>
              </ul>
              <p className="nbk-note">{auto_done} of {result.lines} lines were reconciled automatically.</p>
            </>
          ) : <p className="nbk-note">Automatic matching was turned off. Open the statement and click Match again when you are ready.</p>}
          <div className="nbk-dialog-actions">
            <button type="button" className="nx-button nx-secondary" onClick={onClose}>Close</button>
            {r?.review ? <button type="button" className="nx-button" onClick={onReview}><ListChecks size={16} aria-hidden="true" />Review {r.review} {r.review === 1 ? "line" : "lines"}</button> : null}
          </div>
        </div>
      </NexDialog>
    );
  }

  return (
    <NexDialog title="Import bank statement" busy={busy} onClose={onClose}>
      <form className="nbk-form" onSubmit={submit}>
        <label><span>Bank account</span>
          <SearchSelect aria-label="Bank account" className="nx-input" value={account} onChange={(e) => setAccount(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.number_last4 ? ` (ending ${a.number_last4})` : ""}</option>)}
          </SearchSelect>
        </label>
        <div className={`nbk-drop${file ? " has-file" : ""}`} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) setFile(f); }}>
          <FileUp size={22} aria-hidden="true" />
          {file ? <p><b>{file.name}</b> ({Math.ceil(file.size / 1024)} KB)</p> : <p>Drop the statement here, or choose the file</p>}
          <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={() => input.current?.click()}>{file ? "Choose another file" : "Choose file"}</button>
          <input ref={input} aria-label="Statement file" type="file" accept=".csv,.xlsx,.txt" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <small>CSV or Excel (.xlsx) as downloaded from net banking: HDFC, SBI, ICICI, Axis, Kotak and most others. Dates, balances and the period are read from the file.</small>
        </div>
        {needOpening ? <label><span>Opening balance on the statement (₹)</span><input aria-label="Opening balance" type="number" step="0.01" className="nx-input" value={opening} onChange={(e) => setOpening(e.target.value)} /></label> : null}
        <label className="nbk-check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /><span>Match and book lines automatically after import</span></label>
        {error ? <p role="alert" className="nbk-error">{error}</p> : null}
        <div className="nbk-dialog-actions"><button type="button" className="nx-button nx-secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className="nx-button" disabled={busy || !file || !account}>{busy ? "Importing and matching…" : "Import statement"}</button></div>
      </form>
    </NexDialog>
  );
}

export function MoneyEntryDialog({ accounts, categories, onClose, onDone }: { accounts: AccountSummary[]; categories: Category[]; onClose: () => void; onDone: () => void }) {
  const [direction, setDirection] = useState<"OUT" | "IN">("OUT");
  const [account, setAccount] = useState((accounts.find((a) => a.type === "BANK") ?? accounts[0])?.id ?? "");
  const [category, setCategory] = useState("exp_other");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const options = categories.filter((c) => c.direction === direction && !c.key.startsWith("cash_"));

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await apiRequest<{ number: string }>("/business/banking/entries/", { method: "POST", body: { bank_account_id: account, category, amount, date, description, reference } });
      setDone(r.message || "Recorded."); onDone(); setAmount(""); setDescription(""); setReference("");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not record."); }
    finally { setBusy(false); }
  }

  return (
    <NexDialog title="Record money in or out" busy={busy} onClose={onClose}>
      <form className="nbk-form" onSubmit={submit}>
        <div className="nbk-seg" role="group" aria-label="Direction">
          <button type="button" aria-pressed={direction === "OUT"} onClick={() => { setDirection("OUT"); setCategory("exp_other"); }}>Money out</button>
          <button type="button" aria-pressed={direction === "IN"} onClick={() => { setDirection("IN"); setCategory("other_income"); }}>Money in</button>
        </div>
        <p className="nbk-note">For customer receipts and supplier payments use Payments, so the invoice or bill is settled too. Use this for charges, expenses, interest, tax and owner&apos;s money.</p>
        <label><span>Account</span><SearchSelect aria-label="Account" className="nx-input" value={account} onChange={(e) => setAccount(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</SearchSelect></label>
        <label><span>Category</span><SearchSelect aria-label="Category" className="nx-input" value={category} onChange={(e) => setCategory(e.target.value)}>{options.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</SearchSelect></label>
        <div className="nbk-two-fields">
          <label><span>Amount (₹)</span><input aria-label="Amount" required type="number" min="0.01" step="0.01" className="nx-input" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label><span>Date</span><input aria-label="Date" required type="date" className="nx-input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        <label><span>Description</span><input aria-label="Description" maxLength={500} className="nx-input" value={description} placeholder="For example: Electricity bill October" onChange={(e) => setDescription(e.target.value)} /></label>
        <label><span>Reference (UTR, cheque or bill number)</span><input aria-label="Reference" maxLength={150} className="nx-input" value={reference} onChange={(e) => setReference(e.target.value)} /></label>
        {done ? <p role="status" className="nbk-ok-msg"><CheckCircle2 size={15} aria-hidden="true" />{done} Your books are updated.</p> : null}
        {error ? <p role="alert" className="nbk-error">{error}</p> : null}
        <div className="nbk-dialog-actions"><button type="button" className="nx-button nx-secondary" onClick={onClose}>{done ? "Done" : "Cancel"}</button><button type="submit" className="nx-button" disabled={busy || !amount || !account}>{busy ? "Saving…" : "Record"}</button></div>
      </form>
    </NexDialog>
  );
}

type Line = { line_number: string; date: string; description: string; reference: string; direction: "IN" | "OUT"; amount: string; status: string; matched?: { number: string; description: string } };
export function StatementLinesDialog({ statementId, onClose }: { statementId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["banking-statement", statementId], queryFn: async () => (await apiRequest<{ statement: { account: string; start: string; end: string; opening_balance: string; closing_balance: string; file: string }; lines: Line[] }>(`/business/banking/statements/${statementId}/lines/`)).data });
  const s = q.data?.statement;
  return (
    <NexDialog title={s ? `${s.account}: ${d(s.start)} to ${d(s.end)}` : "Statement"} onClose={onClose} size="xl">
      {q.error ? <p role="alert" className="nbk-error">{q.error.message}</p> : null}
      {s ? (
        <>
          <p className="nbk-note">Opening {rupees(s.opening_balance)}, closing {rupees(s.closing_balance)}{s.file ? `, from ${s.file}` : ""}.</p>
          <div className="nbk-scroll">
            <table className="nbk-table nbk-lines">
              <caption className="sr-only">Statement lines</caption>
              <thead><tr><th scope="col">Date</th><th scope="col">Narration</th><th scope="col">Money out</th><th scope="col">Money in</th><th scope="col">What happened</th></tr></thead>
              <tbody>
                {q.data!.lines.map((l) => (
                  <tr key={l.line_number}>
                    <td data-label="Date">{d(l.date)}</td>
                    <th scope="row">{l.description}{l.reference ? <small>{l.reference}</small> : null}</th>
                    <td data-label="Money out">{l.direction === "OUT" ? rupees(l.amount) : ""}</td>
                    <td data-label="Money in">{l.direction === "IN" ? rupees(l.amount) : ""}</td>
                    <td data-label="What happened"><span className="nbk-status" data-tone={l.status === "MATCHED" ? "ok" : l.status === "IGNORED" ? "muted" : "warn"}>{l.status === "MATCHED" ? (l.matched?.description || "Matched") : l.status === "IGNORED" ? "Ignored" : "To review"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : <p className="nbk-empty">Loading…</p>}
    </NexDialog>
  );
}
