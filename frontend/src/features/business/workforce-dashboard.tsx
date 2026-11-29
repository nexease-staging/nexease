"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, Building2, CalendarCheck, CheckCircle2, ClipboardList, FileText, HandCoins, IndianRupee, RefreshCw, Users, Wallet } from "lucide-react";
import { apiRequest } from "@/lib/api/client";
import { compact, num, rupees } from "@/features/dashboard/format";
import ApprovalsInbox from "./workforce-approvals";

export type Person = { employee_id: string; name: string; code: string; designation: string; salary_due: string; advance_due: string; net: string; months: string[] };
export type SiteRow = { site_id: string; site: string; client: string; customer_code: string; workers: number; this_month: string; unbilled: string; outstanding: string; drafts: number };
export type PayRunRow = { month: string; status: string; net_total: string; outstanding: string; employees: number };
export interface WorkforceSummary {
  month: string;
  as_of: string;
  team?: { salary_due: string; advance_due: string; active: number; people: Person[] };
  payruns?: PayRunRow[];
  today?: { deployed: number; present: number; marked: number; pending_timesheets: number };
  month_work?: { billable: string; wages: string; days: number };
  clients?: { outstanding: string; unbilled: string; sites: SiteRow[] };
}

export const getWorkforceSummary = async () => (await apiRequest<WorkforceSummary>("/business/workforce/summary/")).data;
const monthName = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
};

function Scale({ left, right, leftLabel, rightLabel, leftHref, rightHref, tone }: { left: number; right: number; leftLabel: string; rightLabel: string; leftHref: string; rightHref: string; tone: "team" | "clients" }) {
  const total = left + right;
  const share = total > 0 ? (left / total) * 100 : 50;
  return (
    <>
      <div className="nwf-sides">
        <Link href={leftHref} className="nwf-side">
          <span><ArrowUpRight size={14} aria-hidden="true" />{leftLabel}</span>
          <strong title={rupees(left)}>{compact(left)}</strong>
        </Link>
        <Link href={rightHref} className="nwf-side nwf-side-end">
          <span>{rightLabel}<ArrowDownLeft size={14} aria-hidden="true" /></span>
          <strong title={rupees(right)}>{compact(right)}</strong>
        </Link>
      </div>
      <div className="nwf-scale" data-tone={tone} role="img" aria-label={`${leftLabel} ${rupees(left)}, ${rightLabel} ${rupees(right)}`}>
        <span className="nwf-scale-a" style={{ width: `${share}%` }} />
        <span className="nwf-scale-b" style={{ width: `${100 - share}%` }} />
      </div>
    </>
  );
}

/** The two money questions a contractor asks: what do I owe my people, and what do my clients owe me. */
export function WorkforceMoneyBand({ data }: { data: WorkforceSummary }) {
  const salary = num(data.team?.salary_due);
  const advances = num(data.team?.advance_due);
  const owed = num(data.clients?.outstanding);
  const unbilled = num(data.clients?.unbilled);
  const teamNet = salary - advances;
  return (
    <section className="nwf-band" aria-label="Money position">
      {data.team ? (
        <div className="nwf-band-block">
          <h2><Users size={15} aria-hidden="true" />Your team</h2>
          <Scale tone="team" left={salary} right={advances} leftLabel="You owe in salary" rightLabel="They owe in advances" leftHref="/workforce/payruns" rightHref="/workforce/advances" />
          <p className="nwf-band-note">
            {salary === 0 && advances === 0 ? "All salaries are paid and no advances are pending."
              : teamNet > 0 ? <>After advances are recovered you still owe your team <strong title={rupees(teamNet)}>{compact(teamNet)}</strong>.</>
                : teamNet < 0 ? <>Salaries are paid. Your team owes <strong title={rupees(-teamNet)}>{compact(-teamNet)}</strong> in advances, recovered from coming pay runs.</>
                  : "Salary due and advances cancel out."}
          </p>
        </div>
      ) : null}
      {data.clients ? (
        <div className="nwf-band-block">
          <h2><Building2 size={15} aria-hidden="true" />Your clients</h2>
          <Scale tone="clients" left={owed} right={unbilled} leftLabel="Clients owe you" rightLabel="Work not yet billed" leftHref="/accounts-receivable" rightHref="/workforce/billing" />
          <p className="nwf-band-note">
            {unbilled > 0 ? <><strong title={rupees(unbilled)}>{compact(unbilled)}</strong> of approved work is waiting to be invoiced. Bill it from Client billing.</>
              : owed > 0 ? "All approved work is invoiced. Follow up on unpaid invoices." : "Everything is billed and collected."}
          </p>
        </div>
      ) : null}
    </section>
  );
}

const STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "draft" }, approved: { label: "Approved, not fully paid", tone: "approved" }, paid: { label: "Paid", tone: "paid" },
};

export function PeopleBalances({ people, limit }: { people: Person[]; limit?: number }) {
  const rows = limit ? people.slice(0, limit) : people;
  if (!rows.length) return <p className="nwf-empty">No employees yet. Add your team under Employees.</p>;
  return (
    <table className="nwf-table">
      <caption className="sr-only">Salary and advance balance for each person</caption>
      <thead><tr><th scope="col">Person</th><th scope="col">Salary due</th><th scope="col">Advance due</th><th scope="col">Balance</th></tr></thead>
      <tbody>
        {rows.map((p) => {
          const n = num(p.net);
          return (
            <tr key={p.employee_id}>
              <th scope="row"><strong>{p.name}</strong><small>{p.designation || p.code}</small></th>
              <td data-label="Salary due" title={p.months.length ? `For ${p.months.map(monthName).join(", ")}` : undefined}>{num(p.salary_due) ? rupees(p.salary_due) : "–"}</td>
              <td data-label="Advance due">{num(p.advance_due) ? rupees(p.advance_due) : "–"}</td>
              <td data-label="Balance"><span className="nwf-chip" data-tone={n > 0 ? "owe" : n < 0 ? "owed" : "even"}>{n > 0 ? `You owe ${rupees(n)}` : n < 0 ? `Owes you ${rupees(-n)}` : "Settled"}</span></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function SiteBalances({ sites }: { sites: SiteRow[] }) {
  if (!sites.length) return <p className="nwf-empty">No client sites yet. Add one under Client sites.</p>;
  return (
    <table className="nwf-table">
      <caption className="sr-only">Billing position for each client site</caption>
      <thead><tr><th scope="col">Site</th><th scope="col">This month</th><th scope="col">Not billed</th><th scope="col">Client owes</th></tr></thead>
      <tbody>
        {sites.map((s) => (
          <tr key={s.site_id}>
            <th scope="row"><strong>{s.site}</strong><small>{s.client || s.customer_code || "No client linked"} <span aria-hidden="true">|</span> {s.workers} {s.workers === 1 ? "worker" : "workers"}</small></th>
            <td data-label="This month">{rupees(s.this_month)}</td>
            <td data-label="Not billed">{num(s.unbilled) ? <Link href="/workforce/billing" className="nwf-strong-link">{rupees(s.unbilled)}</Link> : "–"}</td>
            <td data-label="Client owes">{num(s.outstanding) ? rupees(s.outstanding) : "–"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function WorkforceDashboard() {
  const q = useQuery({ queryKey: ["workforce-summary"], queryFn: getWorkforceSummary });
  const d = q.data;
  const today = d?.today;
  const work = d?.month_work;
  const billable = num(work?.billable);
  const wages = num(work?.wages);
  const max = Math.max(billable, wages, 1);
  const left = today ? today.deployed - today.present : 0;

  return (
    <div className="nwf">
      <header className="nwf-top">
        <div>
          <h1>Workforce</h1>
          <p>Attendance, salary, advances and client billing in one place.{d ? <> Figures as of {new Date(d.as_of + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}.</> : null}</p>
        </div>
        <div className="nwf-actions">
          <button type="button" className="nwf-icon" aria-label="Refresh" disabled={q.isFetching} onClick={() => void q.refetch()}><RefreshCw size={15} className={q.isFetching ? "animate-spin" : ""} aria-hidden="true" /></button>
          <Link className="nx-button nx-secondary" href="/workforce/payruns"><Wallet size={16} aria-hidden="true" />Run payroll</Link>
          <Link className="nx-button" href="/workforce/attendance"><ClipboardList size={16} aria-hidden="true" />Mark attendance</Link>
        </div>
      </header>

      {q.error ? (
        <section role="alert" className="nwf-error"><strong>Workforce figures could not load.</strong> {q.error.message} <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={() => void q.refetch()}>Try again</button></section>
      ) : null}
      {q.isLoading ? <div className="nwf-skeleton" role="status" aria-label="Loading workforce"><span /><span /><span /></div> : null}

      {d ? (
        <>
          <WorkforceMoneyBand data={d} />

          {today ? (
            <section className="nwf-today" aria-label="Today">
              <div className="nwf-today-main">
                <CalendarCheck size={18} aria-hidden="true" />
                <div>
                  <strong>{today.deployed === 0 ? "No one is assigned to a site today" : today.present === today.deployed ? `All ${today.deployed} assigned workers are marked present today` : `${today.present} of ${today.deployed} assigned workers marked present today`}</strong>
                  {today.deployed > 0 ? <span className="nwf-progress" aria-hidden="true"><span style={{ width: `${(today.present / today.deployed) * 100}%` }} /></span> : null}
                </div>
              </div>
              {left > 0 ? <Link className="nx-button nx-btn-sm" href="/workforce/attendance">Mark {left} more</Link> : null}
              {today.pending_timesheets ? <Link className="nwf-pill" href="/workforce/timesheets">{today.pending_timesheets} timesheets to approve</Link> : null}
            </section>
          ) : null}

          <div className="nwf-grid">
            {work ? (
              <section className="nwf-card" aria-labelledby="nwf-month">
                <header><div><h2 id="nwf-month">{monthName(d.month)} so far</h2><p>Approved work you can bill, against wages earned for the same days.</p></div></header>
                <div className="nwf-bars">
                  <div><span>Work value at billing rates</span><b title={rupees(billable)}>{compact(billable)}</b><i style={{ width: `${(billable / max) * 100}%` }} data-tone="value" /></div>
                  <div><span>Wages earned (before PF/ESI)</span><b title={rupees(wages)}>{compact(wages)}</b><i style={{ width: `${(wages / max) * 100}%` }} data-tone="cost" /></div>
                </div>
                <p className="nwf-note">{billable - wages >= 0 ? <>Difference <strong>{compact(billable - wages)}</strong> across {work.days} worker-days. Employer PF and ESI come out of this.</> : <>Wages are <strong>{compact(wages - billable)}</strong> more than billable work. Check billing rates and in-house staff costs.</>}</p>
              </section>
            ) : null}

            {d.payruns ? (
              <section className="nwf-card" aria-labelledby="nwf-runs">
                <header><div><h2 id="nwf-runs">Pay runs</h2><p>Recent months and what is still unpaid.</p></div><Link href="/workforce/payruns" className="nwf-link">Open</Link></header>
                {d.payruns.length ? (
                  <ul className="nwf-runs">
                    {d.payruns.slice(0, 4).map((r) => (
                      <li key={r.month}>
                        <span><strong>{monthName(r.month)}</strong><small>{r.employees} people <span aria-hidden="true">|</span> net {rupees(r.net_total)}</small></span>
                        <span className="nwf-status" data-tone={STATUS[r.status]?.tone}>{num(r.outstanding) && r.status === "approved" ? `${rupees(r.outstanding)} to pay` : STATUS[r.status]?.label ?? r.status}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="nwf-empty">No pay runs yet. Run payroll at month end.</p>}
              </section>
            ) : null}

            <ApprovalsInbox />

            {d.team ? (
              <section className="nwf-card nwf-span-2" aria-labelledby="nwf-people">
                <header><div><h2 id="nwf-people">Balance with each person</h2><p>Unpaid salary against advances still to recover.</p></div><Link href="/workforce/accounts" className="nwf-link">All balances</Link></header>
                <PeopleBalances people={d.team.people} limit={8} />
              </section>
            ) : null}

            <section className="nwf-card" aria-labelledby="nwf-flow">
              <header><div><h2 id="nwf-flow">Monthly routine</h2><p>The order most contractors follow.</p></div></header>
              <ol className="nwf-flow">
                {[["/workforce/attendance", "Mark attendance every day", CheckCircle2], ["/workforce/advances", "Record advances when you give them", HandCoins], ["/workforce/payruns", "Run payroll at month end", IndianRupee], ["/workforce/billing", "Bill each client site", FileText]].map(([href, label, Icon], i) => {
                  const I = Icon as typeof CheckCircle2;
                  return <li key={href as string}><Link href={href as string}><span>{i + 1}</span><I size={15} aria-hidden="true" />{label as string}</Link></li>;
                })}
              </ol>
            </section>
            {d.clients ? (
              <section className="nwf-card nwf-span-3" aria-labelledby="nwf-sites">
                <header><div><h2 id="nwf-sites">Client sites</h2><p>Work done, what is not billed yet, and what clients still owe.</p></div><Link href="/workforce/billing" className="nwf-link">Bill clients</Link></header>
                <SiteBalances sites={d.clients.sites} />
              </section>
            ) : null}

          </div>
        </>
      ) : null}
    </div>
  );
}

/** Full balances for the Workforce accounts page. */
export function WorkforceBalancesPanel() {
  const q = useQuery({ queryKey: ["workforce-summary"], queryFn: getWorkforceSummary });
  if (q.error) return <p role="alert" className="nxl-error">{q.error.message}</p>;
  if (!q.data) return <div className="nwf-skeleton" role="status" aria-label="Loading balances"><span /></div>;
  return (
    <div className="nwf nwf-embedded">
      <WorkforceMoneyBand data={q.data} />
      <div className="nwf-grid">
        {q.data.team ? <section className="nwf-card nwf-span-3" aria-labelledby="nwf-all-people"><header><div><h2 id="nwf-all-people">Balance with each person</h2><p>Salary due from approved pay runs, and advances not yet recovered.</p></div></header><PeopleBalances people={q.data.team.people} /></section> : null}
        {q.data.clients ? <section className="nwf-card nwf-span-3" aria-labelledby="nwf-all-sites"><header><div><h2 id="nwf-all-sites">Client sites</h2><p>Client owes is from issued invoices after receipts. Not billed is approved work without an invoice.</p></div></header><SiteBalances sites={q.data.clients.sites} /></section> : null}
      </div>
    </div>
  );
}
