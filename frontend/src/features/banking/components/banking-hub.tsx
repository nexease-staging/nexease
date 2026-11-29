"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, CheckCircle2, CircleAlert, FileSpreadsheet, Landmark, ListChecks, Plus, RefreshCw, Upload, Wallet, Wand2 } from "lucide-react";
import { apiRequest } from "@/lib/api/client";
import { useAuth } from "@/features/auth/auth-context";
import { hasPermission } from "@/lib/authorization/permissions";
import { compact, num } from "@/features/dashboard/format";
import { inr as rupees } from "./banking-format";
import BankAccountFormDialog from "./bank-account-form-dialog";
import BankTransferFormDialog from "./bank-transfer-form-dialog";
import BankingRegisters from "./banking-registers";
import { ImportStatementDialog, MoneyEntryDialog, StatementLinesDialog } from "./banking-dialogs";
import ReviewQueue from "./banking-review";
import BankRules from "./banking-rules";

export type Category = { key: string; label: string; direction: "IN" | "OUT" };
export type AccountSummary = {
  id: string; name: string; type: "BANK" | "CASH"; bank: string; number_last4: string; book_balance: string; to_review: number; unreconciled_entries: number;
  statement: null | { id: string; number: string; end_date: string; closing_balance: string; book_balance_then: string; difference: string; status: string;
    waiting_net: string; ignored_net: string; not_in_bank_net: string; not_in_bank_count: number; unexplained: string };
};
export type StatementRow = { id: string; number: string; account: string; account_id: string; start: string; end: string; status: string; lines: number; matched: number; file: string; closing_balance: string };
export type BankingSummary = { accounts: AccountSummary[]; total_balance: string; to_review: number; month: { in: string; out: string }; statements: StatementRow[]; categories: Category[] };

export const getBankingSummary = async () => (await apiRequest<BankingSummary>("/business/banking/summary/")).data;
export const bankingKeys = ["banking-summary", "banking-review"] as const;
export const day = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

type Tab = "review" | "statements" | "transactions" | "transfers" | "accounts" | "rules";

function AccountCard({ a, onImport, onReview }: { a: AccountSummary; onImport: () => void; onReview: () => void }) {
  const st = a.statement;
  const diff = st ? num(st.difference) : 0;
  const settled = st && Math.abs(diff) < 0.005 && a.to_review === 0;
  return (
    <article className="nbk-acct" data-state={a.type === "CASH" ? "cash" : !st ? "none" : settled ? "ok" : "open"}>
      <header>
        <span className="nbk-acct-icon">{a.type === "CASH" ? <Wallet size={16} aria-hidden="true" /> : <Landmark size={16} aria-hidden="true" />}</span>
        <div><h3>{a.name}</h3><p>{a.type === "CASH" ? "Cash" : [a.bank, a.number_last4 ? `ending ${a.number_last4}` : ""].filter(Boolean).join(", ")}</p></div>
      </header>
      <p className="nbk-acct-bal" title={rupees(a.book_balance)}>{rupees(a.book_balance)}<small>in your books</small></p>
      {a.type === "CASH" ? <p className="nbk-acct-state">Cash is counted, not reconciled. Record money in and out as it happens.</p>
        : !st ? <p className="nbk-acct-state">No statement imported yet. Import one to check your books against the bank.</p>
          : settled ? <p className="nbk-acct-state" data-tone="ok"><CheckCircle2 size={14} aria-hidden="true" />Matches the bank statement up to {day(st.end_date)}</p>
            : <p className="nbk-acct-state" data-tone="warn"><CircleAlert size={14} aria-hidden="true" />{Math.abs(diff) >= 0.005 ? `${rupees(Math.abs(diff))} ${diff > 0 ? "more in bank" : "less in bank"} than in books on ${day(st.end_date)}` : "Balances agree"}{a.to_review ? `. ${a.to_review} ${a.to_review === 1 ? "line" : "lines"} to review.` : "."}</p>}
      {a.type === "BANK" ? (
        <div className="nbk-acct-actions">
          <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={onImport}><Upload size={14} aria-hidden="true" />Import statement</button>
          {a.to_review ? <button type="button" className="nx-button nx-btn-sm" onClick={onReview}><ListChecks size={14} aria-hidden="true" />Review {a.to_review}</button> : null}
        </div>
      ) : null}
    </article>
  );
}

/** Bank reconciliation statement for one account: why the bank and the books differ. */
export function ReconciliationCard({ a }: { a: AccountSummary }) {
  const st = a.statement!;
  const rows: [string, string, string?][] = [
    ["Balance as per bank statement", st.closing_balance],
    ["Less: bank lines not yet in your books (to review)", String(-num(st.waiting_net))],
    ["Less: bank lines you chose to ignore", String(-num(st.ignored_net))],
    ["Add: book entries not yet on the bank statement", st.not_in_bank_net, st.not_in_bank_count ? `${st.not_in_bank_count} ${st.not_in_bank_count === 1 ? "entry" : "entries"}` : undefined],
    ["Unexplained difference", String(-num(st.unexplained))],
  ];
  return (
    <section className="nbk-card" aria-labelledby={`brs-${a.id}`}>
      <header><div><h2 id={`brs-${a.id}`}>Reconciliation for {a.name}</h2><p>As on {day(st.end_date)}, the last statement date.</p></div></header>
      <table className="nbk-brs">
        <tbody>
          {rows.map(([label, value, hint]) => (Math.abs(num(value)) >= 0.005 || label.startsWith("Balance") ? (
            <tr key={label} data-warn={label.startsWith("Unexplained")}><th scope="row">{label}{hint ? <small>{hint}</small> : null}</th><td>{rupees(value)}</td></tr>
          ) : null))}
          <tr className="nbk-brs-total"><th scope="row">Balance as per your books</th><td>{rupees(st.book_balance_then)}</td></tr>
        </tbody>
      </table>
      {Math.abs(num(st.unexplained)) >= 0.005 ? <p className="nbk-note" data-tone="warn">An unexplained difference usually means an entry was recorded twice, with the wrong amount, or on the wrong account. Check the Transactions tab for that period.</p>
        : <p className="nbk-note">Every rupee of difference is explained by the items above.</p>}
    </section>
  );
}

export default function BankingHub() {
  const qc = useQueryClient();
  const { authentication } = useAuth();
  const perms = authentication?.role.permissions ?? [];
  const can = (code: string) => hasPermission(perms, code);
  const summary = useQuery({ queryKey: ["banking-summary"], queryFn: getBankingSummary });
  const [tab, setTab] = useState<Tab>("review");
  const [importFor, setImportFor] = useState<string | null>(null);
  const [entryOpen, setEntryOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [statementId, setStatementId] = useState<string | null>(null);
  const [reviewAccount, setReviewAccount] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const d = summary.data;
  const banks = useMemo(() => (d?.accounts ?? []).filter((a) => a.type === "BANK"), [d]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["banking-summary"] }); void qc.invalidateQueries({ queryKey: ["banking-review"] }); void qc.invalidateQueries({ queryKey: ["bank-accounts"] }); void qc.invalidateQueries({ queryKey: ["bank-transactions"] }); };

  async function rerun(id: string) {
    setBusy(id); setNote("");
    try {
      const r = (await apiRequest<{ matched: number; receipts: number; payments: number; rules: number; review: number }>(`/business/banking/statements/${id}/reconcile/`, { method: "POST" })).data;
      const done = r.matched + r.receipts + r.payments + r.rules;
      setNote(done ? `${done} more ${done === 1 ? "line was" : "lines were"} reconciled automatically. ${r.review} left to review.` : `Nothing new could be matched automatically. ${r.review} left to review.`);
      refresh();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not run reconciliation."); }
    finally { setBusy(""); }
  }

  const tabs: [Tab, string, number?][] = [["review", "To review", d?.to_review], ["statements", "Statements"], ["transactions", "Transactions"], ["transfers", "Transfers"], ["accounts", "Accounts"], ["rules", "Rules"]];

  return (
    <div className="nbk">
      <header className="nbk-top">
        <div>
          <h1>Banking</h1>
          <p>Import your bank statement and NexEase matches receipts, supplier payments, charges and interest for you. Only what it cannot be sure about is left for you to review.</p>
        </div>
        <div className="nbk-actions">
          <button type="button" className="nbk-icon" aria-label="Refresh" onClick={refresh}><RefreshCw size={15} className={summary.isFetching ? "animate-spin" : ""} aria-hidden="true" /></button>
          {can("bank_accounts.create") ? <button type="button" className="nx-button nx-secondary" onClick={() => setAccountOpen(true)}><Plus size={16} aria-hidden="true" />Account</button> : null}
          {can("bank_transfers.create") ? <button type="button" className="nx-button nx-secondary" onClick={() => setTransferOpen(true)}><ArrowRightLeft size={16} aria-hidden="true" />Transfer</button> : null}
          {can("bank_transactions.create") ? <button type="button" className="nx-button nx-secondary" onClick={() => setEntryOpen(true)}><Wallet size={16} aria-hidden="true" />Money in / out</button> : null}
          {can("bank_statements.create") ? <button type="button" className="nx-button" onClick={() => setImportFor(banks[0]?.id ?? "")}><Upload size={16} aria-hidden="true" />Import statement</button> : null}
        </div>
      </header>

      {summary.error ? <p role="alert" className="nbk-alert">{summary.error.message} <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={() => void summary.refetch()}>Try again</button></p> : null}
      {summary.isLoading ? <div className="nbk-skeleton" role="status" aria-label="Loading banking"><span /><span /></div> : null}

      {d ? (
        <>
          <dl className="nbk-totals">
            <div><dt>Total in bank and cash</dt><dd title={rupees(d.total_balance)}>{rupees(d.total_balance)}</dd></div>
            <div><dt><ArrowDownLeft size={13} aria-hidden="true" />Money in this month</dt><dd title={rupees(d.month.in)}>{compact(d.month.in)}</dd></div>
            <div><dt><ArrowUpRight size={13} aria-hidden="true" />Money out this month</dt><dd title={rupees(d.month.out)}>{compact(d.month.out)}</dd></div>
            <div data-tone={d.to_review ? "warn" : "ok"}><dt>Bank lines to review</dt><dd>{d.to_review || "None"}</dd></div>
          </dl>

          <div className="nbk-accounts">
            {d.accounts.map((a) => <AccountCard key={a.id} a={a} onImport={() => setImportFor(a.id)} onReview={() => { setReviewAccount(a.id); setTab("review"); }} />)}
            {!d.accounts.length ? <p className="nbk-empty">Add your bank account first, then import its statement.</p> : null}
          </div>

          <nav className="nbk-tabs" aria-label="Banking sections">
            {tabs.map(([key, label, count]) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{label}{count ? <span>{count}</span> : null}</button>
            ))}
          </nav>

          {tab === "review" ? (
            <div className="nbk-two">
              <ReviewQueue accountId={reviewAccount} accounts={banks} onAccount={setReviewAccount} categories={d.categories} onChanged={refresh} onImport={() => setImportFor(reviewAccount || banks[0]?.id || "")} />
              <aside className="nbk-side">
                {banks.filter((a) => a.statement && (!reviewAccount || a.id === reviewAccount)).map((a) => <ReconciliationCard key={a.id} a={a} />)}
                <section className="nbk-card"><header><div><h2>How automatic matching works</h2></div></header>
                  <ol className="nbk-how">
                    <li><b>Already in NexEase</b> Entries you recorded earlier are matched by amount, reference and date.</li>
                    <li><b>Invoices and bills</b> When the narration names the invoice, bill or party and the amount equals what is due, the receipt or payment is recorded for you.</li>
                    <li><b>Rules</b> Bank charges and interest are booked automatically, plus any rule you save while reviewing.</li>
                    <li><b>Everything else</b> waits here with suggestions. One click books it.</li>
                  </ol>
                </section>
              </aside>
            </div>
          ) : null}

          {tab === "statements" ? (
            <section className="nbk-card">
              <header><div><h2>Imported statements</h2><p>Each import is checked line by line. Open one to see what happened to every line.</p></div></header>
              {note ? <p role="status" className="nbk-note">{note}</p> : null}
              {d.statements.length ? (
                <table className="nbk-table">
                  <caption className="sr-only">Bank statements</caption>
                  <thead><tr><th scope="col">Statement</th><th scope="col">Period</th><th scope="col">Progress</th><th scope="col">Closing balance</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {d.statements.map((s) => (
                      <tr key={s.id}>
                        <th scope="row"><button type="button" className="nbk-linkish" onClick={() => setStatementId(s.id)}>{s.account}</button><small><FileSpreadsheet size={12} aria-hidden="true" /> {s.file || s.number}</small></th>
                        <td data-label="Period">{day(s.start)} to {day(s.end)}</td>
                        <td data-label="Progress"><span className="nbk-progress" aria-hidden="true"><span style={{ width: `${(s.matched / Math.max(s.lines, 1)) * 100}%` }} /></span><small>{s.matched} of {s.lines} lines done</small></td>
                        <td data-label="Closing balance">{rupees(s.closing_balance)}</td>
                        <td className="nbk-row-actions">
                          {s.matched >= s.lines ? <span className="nbk-ok"><CheckCircle2 size={14} aria-hidden="true" />Reconciled</span> : can("bank_statements.reconcile") ? <button type="button" className="nx-button nx-secondary nx-btn-sm" disabled={busy === s.id} onClick={() => void rerun(s.id)}><Wand2 size={14} aria-hidden="true" />{busy === s.id ? "Matching…" : "Match again"}</button> : <span className="nbk-pending"><CircleAlert size={14} aria-hidden="true" />{s.lines - s.matched} to review</span>}
                          <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={() => setStatementId(s.id)}>Open</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="nbk-empty">No statements yet. Download the statement from your net banking as CSV or Excel and import it.</p>}
            </section>
          ) : null}

          {tab === "transactions" ? <BankingRegisters forcedTab="transactions" hideChrome /> : null}
          {tab === "transfers" ? <BankingRegisters forcedTab="transfers" hideChrome /> : null}
          {tab === "accounts" ? <BankingRegisters forcedTab="accounts" hideChrome /> : null}
          {tab === "rules" ? <BankRules categories={d.categories} /> : null}
        </>
      ) : null}

      {importFor !== null && d ? <ImportStatementDialog accounts={banks} accountId={importFor} onClose={() => setImportFor(null)} onDone={(sid) => { refresh(); if (sid) setStatementId(null); }} onReview={() => { setImportFor(null); setTab("review"); }} /> : null}
      {entryOpen && d ? <MoneyEntryDialog accounts={d.accounts} categories={d.categories} onClose={() => setEntryOpen(false)} onDone={refresh} /> : null}
      {statementId ? <StatementLinesDialog statementId={statementId} onClose={() => setStatementId(null)} /> : null}
      <BankTransferFormDialog open={transferOpen} onClose={() => { setTransferOpen(false); refresh(); }} />
      <BankAccountFormDialog open={accountOpen} account={null} onClose={() => { setAccountOpen(false); refresh(); }} />
    </div>
  );
}
