"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator, CheckCircle2, Download, Eye, FileArchive, FileText, IndianRupee, Share2, ShieldCheck, Wallet } from "lucide-react";
import NexDialog from "@/components/nex-dialog";
import SearchSelect from "@/components/search-select";
import { apiBinaryRequest, apiRequest } from "@/lib/api/client";
import { rupees } from "@/features/dashboard/format";
import { PayslipPreview, PayslipDistribution } from "./payslip-tools";
import { exportWorkbook } from "./workspace";

type PayRow = { employee_id: string; paid?: string; outstanding?: string; advance_outstanding?: string; employee: Record<string, string>; inputs: Record<string, string>; result: Record<string, string> };
type Run = { id: string; revision: number; key: string; data: { status: string; rows: PayRow[]; net_total: string; outstanding_total?: string } };
type PayTarget = { all: true } | { all: false; row: PayRow };

const MODES = ["Bank transfer", "Cash", "UPI", "Debit card", "Credit card"];
const n = (v?: string) => Number(v ?? 0) || 0;
const STEPS = [
  { key: "draft", label: "Calculate", hint: "From attendance, leave and advances" },
  { key: "approved", label: "Approve", hint: "Locks the month and posts to books" },
  { key: "paid", label: "Pay", hint: "Record salary payments" },
];
const RESULT_LABELS: Record<string, string> = { base: "Earned wages", overtime: "Overtime", additions: "Allowances and bonus", gross: "Gross pay", pf: "Employee PF", esi: "Employee ESI", deductions: "Total deductions", net: "Net pay", employer_pf: "Employer PF", employer_esi: "Employer ESI", employer_cost: "Cost to company" };

export default function PayrollPanel() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [mode, setMode] = useState("automatic");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [details, setDetails] = useState<PayRow | null>(null);
  const [pay, setPay] = useState<PayTarget | null>(null);
  const [paymentMode, setPaymentMode] = useState("Bank transfer");
  const [paymentDate, setPaymentDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [paymentAmount, setPaymentAmount] = useState("");
  const [reference, setReference] = useState("");

  const runs = useQuery({ queryKey: ["payroll-runs"], queryFn: async () => (await apiRequest<{ records: Run[] }>("/business/payroll/")).data });
  const run = runs.data?.records.find((r) => r.key === month);
  const status = run?.data.status;
  const rows = run?.data.rows ?? [];
  const sum = (k: string) => rows.reduce((t, r) => t + n(r.result[k]), 0);
  const paidTotal = rows.reduce((t, r) => t + n(r.paid), 0);
  const due = n(run?.data.outstanding_total);
  const step = !run ? -1 : status === "draft" ? 0 : status === "approved" ? 1 : 2;

  async function action(name: string, extra: Record<string, string> = {}) {
    setBusy(true); setError("");
    try {
      await apiRequest("/business/payroll/", { method: "POST", body: { month, action: name, mode, revision: run?.revision, payment_reference: reference, payment_mode: paymentMode, payment_date: paymentDate, ...extra } });
      await qc.invalidateQueries({ queryKey: ["payroll-runs"] });
      void qc.invalidateQueries({ queryKey: ["workforce-balances"] });
      void qc.invalidateQueries({ queryKey: ["workforce-summary"] });
      void qc.invalidateQueries({ queryKey: ["employee-payables"] });
      setPay(null); setDetails(null); setReference(""); setPaymentAmount("");
    } catch (e) { setError(e instanceof Error ? e.message : "Operation failed."); }
    finally { setBusy(false); }
  }

  async function shareSlip(row: PayRow) {
    if (!run) return;
    try {
      const result = await apiBinaryRequest(`/business/workforce/payslips/${run.id}/?employee_id=${row.employee_id}`);
      const file = new File([result.blob], `Payslip-${month}.pdf`, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: `Payslip ${month}` });
      else { await exportWorkbook(`/business/workforce/payslips/${run.id}/?employee_id=${row.employee_id}`, `Payslip-${row.employee.code}-${month}.pdf`); setError("PDF downloaded. Attach it to your employee's message or email."); }
    } catch (e) { if ((e as Error).name !== "AbortError") setError((e as Error).message); }
  }

  const openPay = (target: PayTarget) => { setPay(target); setError(""); setReference(""); setPaymentAmount(target.all ? "" : target.row.outstanding ?? ""); };

  return (
    <section className="nwp" aria-label="Payroll">
      <div className="nwp-bar">
        <label className="nwp-field"><span>Payroll month</span><input type="month" className="nx-input" value={month} onChange={(e) => { setMonth(e.target.value); setDetails(null); setError(""); }} /></label>
        <label className="nwp-field"><span>Take inputs from</span>
          <SearchSelect aria-label="Payroll input mode" className="nx-input" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="automatic">Daily attendance (automatic)</option>
            <option value="manual">Monthly pay inputs (manual)</option>
          </SearchSelect>
        </label>
        <div className="nwp-main-actions">
          {!run || status === "draft" ? <button type="button" disabled={busy} className={status === "draft" ? "nx-button nx-secondary" : "nx-button"} onClick={() => action("calculate")}><Calculator size={16} aria-hidden="true" />{run ? "Recalculate draft" : "Calculate payroll"}</button> : null}
          {status === "draft" ? <button type="button" disabled={busy} className="nx-button" onClick={() => action("approve")}><ShieldCheck size={16} aria-hidden="true" />Approve payroll</button> : null}
          {status === "approved" && due > 0 ? <button type="button" disabled={busy} className="nx-button" onClick={() => openPay({ all: true })}><Wallet size={16} aria-hidden="true" />Pay all due ({rupees(due)})</button> : null}
          {run ? <button type="button" className="nx-button nx-secondary" aria-label="Download payroll Excel" title="Download payroll Excel" onClick={() => exportWorkbook(`/business/payroll/${run.id}/export/`, `Payroll-${month}.xlsx`).catch((e) => setError(e.message))}><Download size={16} aria-hidden="true" />Excel</button> : null}
          {run && status !== "draft" ? <button type="button" className="nx-button nx-secondary" aria-label="Download all payslips" title="Download all payslips as ZIP" onClick={() => exportWorkbook(`/business/workforce/payslips/${run.id}/`, `Payslips-${month}.zip`).catch((e) => setError(e.message))}><FileArchive size={16} aria-hidden="true" />All payslips</button> : null}
        </div>
      </div>

      <ol className="nwp-steps" aria-label="Payroll progress">
        {STEPS.map((s, i) => (
          <li key={s.key} data-state={step > i || (step === 2 && i === 2) ? "done" : step === i ? "current" : "todo"}>
            <span className="nwp-dot">{step > i || (step === 2 && i === 2) ? <CheckCircle2 size={16} aria-hidden="true" /> : i + 1}</span>
            <span><strong>{s.label}</strong><small>{s.hint}</small></span>
          </li>
        ))}
      </ol>

      {error || runs.error ? <p role="alert" className="nwp-error">{error || runs.error?.message}</p> : null}

      {run ? (
        <>
          <dl className="nwp-totals">
            <div><dt>People</dt><dd>{rows.length}</dd></div>
            <div><dt>Gross pay</dt><dd>{rupees(sum("gross"))}</dd></div>
            <div><dt>Deductions</dt><dd>{rupees(sum("deductions"))}</dd></div>
            <div><dt>Net pay</dt><dd>{rupees(run.data.net_total)}</dd></div>
            <div><dt>Employer PF + ESI</dt><dd>{rupees(sum("employer_pf") + sum("employer_esi"))}</dd></div>
            {status !== "draft" ? <div data-tone={due > 0 ? "due" : "done"}><dt>{due > 0 ? "Still to pay" : "Paid"}</dt><dd>{rupees(due > 0 ? due : paidTotal)}</dd></div> : null}
          </dl>
          {status === "draft" ? <p className="nwp-hint">This is a draft. Check paid days, deductions and advance recovery for each person, then approve. Recalculate after changing attendance or pay inputs.</p> : null}

          <div className="nwp-table-wrap">
            <table className="nwp-table">
              <caption className="sr-only">Payroll for {month}</caption>
              <thead><tr><th scope="col">Employee</th><th scope="col">Paid days</th><th scope="col">Gross</th><th scope="col">Deductions</th><th scope="col">Net pay</th>{status !== "draft" ? <><th scope="col">Paid</th><th scope="col">Due</th></> : null}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const recovery = n(r.inputs.advance_recovery);
                  return (
                    <tr key={r.employee_id}>
                      <th scope="row"><strong>{r.employee.name}</strong><small>{r.employee.designation || r.employee.code} <span aria-hidden="true">|</span> {r.employee.basis === "monthly" ? `${rupees(r.employee.rate)}/month` : `${rupees(r.employee.rate)}/${r.employee.basis === "daily" ? "day" : r.employee.basis === "hourly" ? "hour" : "unit"}`}</small></th>
                      <td data-label="Paid days">{n(r.inputs.paid_days)} of {n(r.inputs.period_days)}</td>
                      <td data-label="Gross">{rupees(r.result.gross)}</td>
                      <td data-label="Deductions">{rupees(r.result.deductions)}{recovery ? <small>incl. {rupees(recovery)} advance</small> : null}</td>
                      <td data-label="Net pay"><b>{rupees(r.result.net)}</b></td>
                      {status !== "draft" ? <><td data-label="Paid">{rupees(r.paid)}</td><td data-label="Due">{n(r.outstanding) ? <b className="nwp-due">{rupees(r.outstanding)}</b> : <span className="nwp-ok">Paid</span>}</td></> : null}
                      <td className="nwp-row-actions">
                        <button type="button" className="nwp-icon" aria-label={`Details for ${r.employee.name}`} title="Details" onClick={() => (status === "draft" ? setDetails(r) : setPreview(r.employee_id))}><Eye size={15} aria-hidden="true" /></button>
                        {status !== "draft" ? <>
                          <button type="button" className="nwp-icon" aria-label={`Payslip PDF for ${r.employee.name}`} title="Payslip PDF" onClick={() => exportWorkbook(`/business/workforce/payslips/${run.id}/?employee_id=${r.employee_id}`, `Payslip-${r.employee.code}-${month}.pdf`).catch((e) => setError(e.message))}><FileText size={15} aria-hidden="true" /></button>
                          <button type="button" className="nwp-icon" aria-label={`Share payslip with ${r.employee.name}`} title="Share payslip" onClick={() => void shareSlip(r)}><Share2 size={15} aria-hidden="true" /></button>
                        </> : null}
                        {status === "approved" && n(r.outstanding) ? <button type="button" className="nwp-icon" aria-label={`Pay ${r.employee.name}`} title="Record payment" onClick={() => openPay({ all: false, row: r })}><IndianRupee size={15} aria-hidden="true" /></button> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : runs.isLoading ? <p className="nwp-empty">Loading payroll…</p> : (
        <div className="nwp-empty"><strong>No payroll for this month yet.</strong><span>Click Calculate payroll. NexEase reads approved attendance, paid leave and advances, and prepares a draft for you to check.</span></div>
      )}

      {run && status !== "draft" ? <PayslipDistribution key={run.id} runId={run.id} month={month} /> : null}
      {preview && run ? <PayslipPreview runId={run.id} employeeId={preview} onClose={() => setPreview(null)} /> : null}

      {details ? (
        <NexDialog title={`${details.employee.name}, ${month}`} onClose={() => setDetails(null)}>
          <dl className="nwp-detail">
            {Object.entries(RESULT_LABELS).filter(([k]) => details.result[k] !== undefined).map(([k, label]) => <div key={k} data-strong={k === "net" || k === "gross"}><dt>{label}</dt><dd>{rupees(details.result[k])}</dd></div>)}
          </dl>
          <p className="nwp-hint">Approve the payroll to see and print the payslip.</p>
        </NexDialog>
      ) : null}

      {pay ? (
        <NexDialog title={pay.all ? `Pay all salaries for ${month}` : `Pay ${pay.row.employee.name}`} busy={busy} onClose={() => setPay(null)}>
          <form className="nwp-pay" onSubmit={(e) => { e.preventDefault(); void action(pay.all ? "paid" : "payment", pay.all ? {} : { employee_id: pay.row.employee_id, amount: paymentAmount }); }}>
            <p className="nwp-pay-sum">{pay.all ? <>Records payment of <b>{rupees(due)}</b> to {rows.filter((r) => n(r.outstanding)).length} people with the same date and reference.</> : <>Salary due: <b>{rupees(pay.row.outstanding)}</b>. Enter a smaller amount for a part payment.</>}</p>
            {!pay.all ? <label><span>Amount paid (₹)</span><input aria-label="Payment amount" required type="number" min="0.01" step="0.01" max={pay.row.outstanding} className="nx-input" value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} /></label> : null}
            <label><span>Payment date</span><input aria-label="Payment date" required type="date" className="nx-input" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></label>
            <label><span>Paid by</span><SearchSelect aria-label="Payment mode" className="nx-input" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>{MODES.map((m) => <option key={m}>{m}</option>)}</SearchSelect></label>
            <label><span>Reference (UTR, cheque or bulk upload number)</span><input aria-label="Payment reference" required maxLength={200} className="nx-input" value={reference} onChange={(e) => setReference(e.target.value)} /></label>
            {error ? <p role="alert" className="nwp-error">{error}</p> : null}
            <div className="nwp-pay-actions"><button type="button" className="nx-button nx-secondary" disabled={busy} onClick={() => setPay(null)}>Cancel</button><button type="submit" className="nx-button" disabled={busy || !reference || (!pay.all && !paymentAmount)}>{busy ? "Saving…" : "Record payment"}</button></div>
          </form>
        </NexDialog>
      ) : null}
    </section>
  );
}
