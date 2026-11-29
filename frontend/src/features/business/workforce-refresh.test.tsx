import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@/lib/api/client";
import WorkforceDashboard, { type WorkforceSummary } from "./workforce-dashboard";
import AttendanceBoard from "./attendance-board";
import PayrollPanel from "./payroll-panel";
import ClientBilling from "./client-billing";

vi.mock("@/lib/api/client", () => ({ apiRequest: vi.fn(), apiBinaryRequest: vi.fn() }));
vi.mock("./workforce-approvals", () => ({ default: () => <section aria-label="Approvals" /> }));
vi.mock("./payslip-tools", () => ({ PayslipPreview: () => null, PayslipDistribution: () => null }));
vi.mock("./invoice-settings", () => ({ TaxSelection: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <select aria-label="GST treatment" value={value} onChange={(e) => onChange(e.target.value)}><option value="taxable">taxable</option></select> }));
vi.mock("@/components/search-select", () => ({ default: ({ "aria-label": label, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) => <select aria-label={label} {...rest}>{children}</select> }));
vi.mock("@/components/nex-dialog", () => ({ default: ({ title, children }: { title: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div> }));

const summary: WorkforceSummary = {
  month: "2026-11", as_of: "2026-11-29",
  team: { salary_due: "16303", advance_due: "5000", active: 2, people: [
    { employee_id: "e1", name: "Ramesh Jadhav", code: "EMP-1", designation: "Security guard", salary_due: "16303", advance_due: "0", net: "16303", months: ["2026-11"] },
    { employee_id: "e2", name: "Imran Shaikh", code: "EMP-2", designation: "Security guard", salary_due: "0", advance_due: "5000", net: "-5000.00", months: [] },
  ] },
  payruns: [{ month: "2026-11", status: "approved", net_total: "16303", outstanding: "16303", employees: 2 }],
  today: { deployed: 4, present: 1, marked: 1, pending_timesheets: 2 },
  month_work: { billable: "90700", wages: "84350", days: 117 },
  clients: { outstanding: "40832", unbilled: "47000", sites: [{ site_id: "s1", site: "Deccan Auto, Bhosari plant", client: "Deccan Auto Components", customer_code: "C-102", workers: 2, this_month: "47000", unbilled: "47000", outstanding: "22540", drafts: 0 }] },
};

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

type Call = { path: string; body?: Record<string, unknown> };
let calls: Call[] = [];
let runStatus: "none" | "draft" | "approved" = "draft";
const payRow = (id: string, name: string, net: string, outstanding: string) => ({ employee_id: id, paid: "0", outstanding, employee: { name, code: id, designation: "Guard", basis: "daily", rate: "750" }, inputs: { paid_days: "24", period_days: "30", advance_recovery: id === "e2" ? "3830" : "0" }, result: { gross: "18000", deductions: "1937", net, employer_pf: "1800", employer_esi: "585" } });

beforeEach(() => {
  calls = [];
  runStatus = "draft";
  vi.mocked(apiRequest).mockImplementation(((path: string, options?: { method?: string; body?: Record<string, unknown> }) => {
    calls.push({ path, body: options?.body });
    if (path === "/business/workforce/summary/") return Promise.resolve({ data: summary });
    if (path.startsWith("/business/daily-work/") && !options?.method) return Promise.resolve({ data: { rows: [
      { site_id: "s1", assignment_id: "a1", employee: "Ramesh Jadhav", site: "Pacific Heights", shift: "DAY", hours: "8", overtime_hours: "0", billable_units: "1", recorded: false, yesterday: true },
      { site_id: "s2", assignment_id: "a2", employee: "Imran Shaikh", site: "Deccan Auto", shift: "NIGHT", hours: "8", overtime_hours: "0", billable_units: "1", recorded: true, yesterday: true },
    ] } });
    if (path === "/business/payroll/" && !options?.method) {
      const month = new Date().toISOString().slice(0, 7);
      if (runStatus === "none") return Promise.resolve({ data: { records: [] } });
      return Promise.resolve({ data: { records: [{ id: "r1", revision: 2, key: month, data: { status: runStatus, net_total: "27793", outstanding_total: runStatus === "approved" ? "27793" : "0.00", rows: [payRow("e1", "Ramesh Jadhav", "16303", runStatus === "approved" ? "16303" : "0"), payRow("e2", "Imran Shaikh", "11490", runStatus === "approved" ? "11490" : "0")] } }] } });
    }
    return Promise.resolve({ data: { created: 1, invoice_number: "INV-00003", existing: false } });
  }) as typeof apiRequest);
});

describe("WorkforceDashboard", () => {
  it("shows who owes whom in plain words", async () => {
    wrap(<WorkforceDashboard />);
    const band = await screen.findByRole("region", { name: "Money position" });
    expect(within(band).getByRole("link", { name: /You owe in salary/ })).toHaveAttribute("href", "/workforce/payruns");
    expect(within(band).getByRole("link", { name: /They owe in advances/ })).toHaveAttribute("href", "/workforce/advances");
    expect(band.textContent).toContain("you still owe your team ₹11.3K");
    expect(band.textContent).toContain("₹47K of approved work is waiting to be invoiced");
    expect(screen.getByText("You owe ₹16,303")).toBeInTheDocument();
    expect(screen.getByText("Owes you ₹5,000")).toBeInTheDocument();
    expect(screen.getByText("1 of 4 assigned workers marked present today")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Mark 3 more" })).toHaveAttribute("href", "/workforce/attendance");
    expect(screen.getByText("₹16,303 to pay")).toBeInTheDocument();
    expect(screen.getByText("Deccan Auto Components", { exact: false })).toBeInTheDocument();
  });
});

describe("AttendanceBoard", () => {
  it("marks everyone still open as present and approves them", async () => {
    wrap(<AttendanceBoard />);
    await screen.findByText("Ramesh Jadhav");
    expect(screen.getByText("Recorded")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Everyone present/ }));
    fireEvent.change(screen.getByLabelText("Ramesh Jadhav overtime_hours"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve attendance (1)" }));
    await waitFor(() => expect(calls.find((c) => c.body?.rows)).toBeTruthy());
    const rows = calls.find((c) => c.body?.rows)!.body!.rows as Array<Record<string, string>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assignment_id: "a1", overtime_hours: "2" });
    expect(await screen.findByText(/Attendance approved for 1 worker/)).toBeInTheDocument();
  });
});

describe("PayrollPanel", () => {
  it("guides from calculate to approve", async () => {
    runStatus = "none";
    wrap(<PayrollPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Calculate payroll/ }));
    await waitFor(() => expect(calls.some((c) => c.body?.action === "calculate")).toBe(true));
  });

  it("shows a draft with totals and advance recovery, then approves", async () => {
    wrap(<PayrollPanel />);
    expect(await screen.findByText("Net pay", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByText("incl. ₹3,830 advance")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Due" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Approve payroll/ }));
    await waitFor(() => expect(calls.some((c) => c.body?.action === "approve")).toBe(true));
  });

  it("pays everyone due in one entry", async () => {
    runStatus = "approved";
    wrap(<PayrollPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Pay all due/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Payment reference"), { target: { value: "SBI BULK 1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(calls.find((c) => c.body?.action === "paid")?.body).toMatchObject({ payment_reference: "SBI BULK 1", payment_mode: "Bank transfer" }));
  });
});

describe("ClientBilling", () => {
  it("creates a site invoice with sensible defaults", async () => {
    wrap(<ClientBilling />);
    fireEvent.click(await screen.findByRole("button", { name: /Create invoice/ }));
    const dialog = screen.getByRole("dialog", { name: "Invoice for Deccan Auto, Bhosari plant" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create draft invoice" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/business/labour-invoice/")).toBeTruthy());
    expect(calls.find((c) => c.path === "/business/labour-invoice/")!.body).toMatchObject({ site_id: "s1", tax_rate: "18", hsn_code: "998519", billing_details: { supply_type: "taxable", place_of_supply: "" } });
    expect(await screen.findByText(/Draft invoice INV-00003 created/)).toBeInTheDocument();
  });
});
