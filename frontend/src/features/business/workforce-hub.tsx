"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, FileSpreadsheet } from "lucide-react";
import { PopulateInputs } from "./operations-panels";
import BusinessWorkspace, { exportWorkbook, getConfig } from "./workspace";
import PayrollPanel from "./payroll-panel";
import AttendanceBoard from "./attendance-board";
import ClientBilling from "./client-billing";
import { BulkAssignments, BooksTools } from "./pro-panels";
import LabourReport from "./labour-report";
import WorkforceDashboard, { WorkforceBalancesPanel } from "./workforce-dashboard";

const pages: Record<string, { title: string; kinds: string[]; description: string }> = {
  employees: { title: "Employees", kinds: ["employees"], description: "Your people, employment details and pay rates." },
  sites: { title: "Client sites", kinds: ["sites"], description: "The sites and customers your team serves." },
  assignments: { title: "Assignments", kinds: ["assignments"], description: "Who works where, on which shift, at what billing rate." },
  timesheets: { title: "Timesheets", kinds: ["timesheets"], description: "Review work and approve billable time." },
  leave: { title: "Leave & approvals", kinds: ["leave_requests"], description: "Approve or reject leave in one tap." },
  advances: { title: "Employee advances", kinds: ["advances"], description: "Advances paid, recovered and still outstanding." },
  inputs: { title: "Monthly pay inputs", kinds: ["attendance"], description: "Paid days, overtime, allowances, statutory wages and deductions." },
};

function Header({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="nxl-header">
      <div className="min-w-0">
        <h1>{title}</h1>
        {children ? <p className="nx-muted">{children}</p> : null}
      </div>
    </header>
  );
}

export default function WorkforceHub({ section = "dashboard" }: { section?: string }) {
  const config = useQuery({ queryKey: ["business-config"], queryFn: getConfig });
  const [error, setError] = useState("");

  if (pages[section]) {
    const page = pages[section];
    return (
      <div className="space-y-4">
        {section === "inputs" ? <PopulateInputs /> : null}
        {section === "assignments" ? <BulkAssignments /> : null}
        <BusinessWorkspace key={section} {...page} />
      </div>
    );
  }
  if (section === "attendance") return <div className="nxl-screen"><Header title="Daily attendance">Tick who came to work, adjust hours or overtime, and approve. Payroll and client billing read this automatically.</Header><AttendanceBoard /></div>;
  if (section === "payruns" || section === "payslips") {
    return (
      <div className="nxl-screen">
        <Header title={section === "payslips" ? "Payslips & distribution" : "Pay runs"}>
          {section === "payslips" ? "Choose an approved month. Download individual PDFs, share a payslip, or download all slips as a ZIP." : "Calculate, review, approve and record salary payments."}
        </Header>
        <PayrollPanel />
      </div>
    );
  }
  if (section === "billing") return <div className="nxl-screen"><Header title="Client service billing">Turn approved timesheets into client invoices.</Header><div className="space-y-4"><ClientBilling /><LabourReport /></div></div>;
  if (section === "accounts") return <div className="nxl-screen"><Header title="Workforce accounts">Salary and advance balances, and books sync.</Header><div className="space-y-4"><WorkforceBalancesPanel /><BooksTools /></div></div>;
  if (section === "settings") {
    return (
      <div className="space-y-4">
        <BusinessWorkspace kinds={["policy", "workforce_preferences"]} title="Workforce settings" description="Effective-dated PF/ESI rates and caps, and attendance and recovery defaults." />
        <section className="nxl-panel p-4">
          <h2 className="text-base font-semibold">Where other settings live</h2>
          <div className="mt-3 grid gap-2 md:grid-cols-2">
            {[["/workforce/employees", "Pay basis, overtime, PF/ESI membership and bank details"], ["/workforce/inputs", "Allowances, bonus, arrears, TDS, PT, LWF and recovery"], ["/workforce/assignments", "Shifts, assignment dates and billing rates"], ["/workforce/leave", "Leave approvals and paid/unpaid leave"], ["/settings/numbering", "Employee, site and invoice numbering"], ["/settings/roles", "Role permissions and approval access"], ["/workforce/accounts", "Accounting controls and reconciliation"], ["/settings/invoices", "Payslip company identity and invoice formats"]].map(([href, label]) => (
              <Link className="nxw-link" href={href} key={href}>{label}<ArrowRight size={15} aria-hidden="true" /></Link>
            ))}
          </div>
        </section>
      </div>
    );
  }
  if (section === "reports") {
    return (
      <div className="nxl-screen">
        <Header title="Workforce reports">Complete registers, including records beyond the on-screen 1,000-row limit. Exports follow your role permissions.</Header>
        {error ? <p role="alert" className="nxl-error">{error}</p> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {Object.entries(config.data?.schemas ?? {}).filter(([, s]) => ["payroll", "labour"].includes(s.permission)).map(([k, s]) => (
            <section className="nxl-panel flex items-center justify-between gap-3 p-4" key={k}>
              <h2 className="flex items-center gap-2 text-sm font-semibold"><FileSpreadsheet size={16} aria-hidden="true" />{s.label}</h2>
              <div className="flex gap-1.5">
                {["xlsx", "csv", "pdf"].map((format) => (
                  <button className="nx-button nx-secondary nx-btn-sm" key={format} aria-label={`${s.label} ${format.toUpperCase()}`} onClick={() => exportWorkbook(`/business/workforce/reports/${k}/?format=${format}`, `${k}.${format}`).catch((e: Error) => setError(e.message))}>{format.toUpperCase()}</button>
                ))}
              </div>
            </section>
          ))}
        </div>
        <div className="mt-4"><LabourReport /></div>
        <Link className="nx-button mt-4 inline-flex" href="/workforce/payruns">Payroll and payment exports<ArrowRight size={16} aria-hidden="true" /></Link>
      </div>
    );
  }
  if (section !== "dashboard") return <p>Workforce page not found.</p>;

  return <WorkforceDashboard />;
}
