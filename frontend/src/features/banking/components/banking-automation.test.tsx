import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@/lib/api/client";
import ReviewQueue, { type ReviewLine } from "./banking-review";
import { ImportStatementDialog } from "./banking-dialogs";
import BankingHub, { type AccountSummary, type BankingSummary, type Category } from "./banking-hub";
import { inr } from "./banking-format";

vi.mock("@/lib/api/client", () => ({ apiRequest: vi.fn(), apiBinaryRequest: vi.fn() }));
vi.mock("@/features/auth/auth-context", () => ({ useAuth: () => ({ user: { permissions: ["*"] } }) }));
vi.mock("@/lib/authorization/permissions", () => ({ hasPermission: () => true }));
vi.mock("./banking-registers", () => ({ default: ({ forcedTab }: { forcedTab: string }) => <section aria-label={`Register ${forcedTab}`} /> }));
vi.mock("./bank-account-form-dialog", () => ({ default: () => null }));
vi.mock("./bank-transfer-form-dialog", () => ({ default: () => null }));
vi.mock("@/components/search-select", () => ({ default: ({ "aria-label": label, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) => <select aria-label={label} {...rest}>{children}</select> }));
vi.mock("@/components/nex-dialog", () => ({ default: ({ title, children }: { title: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div> }));

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const categories: Category[] = [
  { key: "exp_fuel", label: "Fuel and vehicle", direction: "OUT" },
  { key: "cash_withdrawal", label: "Cash withdrawal", direction: "OUT" },
  { key: "other_income", label: "Other income", direction: "IN" },
];
const hdfc: AccountSummary = {
  id: "b1", name: "HDFC current account", type: "BANK", bank: "HDFC Bank", number_last4: "5678", book_balance: "224264.40", to_review: 2, unreconciled_entries: 1,
  statement: { id: "s1", number: "BST-1", end_date: "2026-11-28", closing_balance: "224264.40", book_balance_then: "174264.40", difference: "50000.00", status: "PARTIALLY_RECONCILED",
    waiting_net: "46800.00", ignored_net: "0.00", not_in_bank_net: "-45000.00", not_in_bank_count: 1, unexplained: "48200.00" },
};
const lines: ReviewLine[] = [
  { statement_id: "s1", line_number: "5", bank_account_id: "b1", date: "2026-11-15", description: "NEFT CR-MEHTA INTERIORS-PART PAYMENT", reference: "N319", direction: "IN", amount: "50000.00",
    documents: [{ kind: "invoice", id: "i2", number: "INV-00102", party: "Mehta Interiors", balance: "118000.00", score: 80, reasons: ["Mehta Interiors named"], part: true }], entries: [], category: "other_income", keyword: "MEHTA INTERIORS" },
  { statement_id: "s1", line_number: "6", bank_account_id: "b1", date: "2026-11-20", description: "POS INDIAN OIL PETROL KOTHRUD", reference: "", direction: "OUT", amount: "3200.00",
    documents: [], entries: [], category: "exp_fuel", keyword: "INDIAN OIL" },
];

let calls: { path: string; body?: unknown }[] = [];
beforeEach(() => {
  calls = [];
  vi.mocked(apiRequest).mockImplementation(((path: string, options?: { method?: string; body?: unknown }) => {
    calls.push({ path, body: options?.body });
    if (path.startsWith("/business/banking/review/")) return Promise.resolve({ data: { lines, total: 2 } });
    if (path === "/business/banking/line-action/") return Promise.resolve({ data: { message: "Booked. 1 more line booked by the new rule." } });
    if (path === "/business/banking/summary/") return Promise.resolve({ data: { accounts: [hdfc], total_balance: "242264.40", to_review: 2, month: { in: "190000", out: "166000" }, categories,
      statements: [{ id: "s1", number: "BST-1", account: "HDFC current account", account_id: "b1", start: "2026-11-01", end: "2026-11-28", status: "PARTIALLY_RECONCILED", lines: 13, matched: 11, file: "hdfc.csv", closing_balance: "224264.40" }] } satisfies BankingSummary });
    return Promise.resolve({ data: {} });
  }) as typeof apiRequest);
});

describe("banking format", () => {
  it("shows Indian grouping and keeps paise only when present", () => {
    expect(inr("224264.40")).toBe("₹2,24,264.40");
    expect(inr("50000.00")).toBe("₹50,000");
  });
});

describe("review queue", () => {
  it("records a suggested receipt against the invoice", async () => {
    wrap(<ReviewQueue accountId="" accounts={[hdfc]} onAccount={() => {}} categories={categories} onChanged={() => {}} onImport={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Record receipt for INV-00102/ }));
    await waitFor(() => expect(calls.find((c) => c.path === "/business/banking/line-action/")?.body).toEqual({ statement_id: "s1", line_number: "5", action: "document", document_kind: "invoice", document_id: "i2" }));
  });

  it("books a line and remembers the keyword as a rule", async () => {
    wrap(<ReviewQueue accountId="" accounts={[hdfc]} onAccount={() => {}} categories={categories} onChanged={() => {}} onImport={() => {}} />);
    const category = await screen.findByLabelText("Category for POS INDIAN OIL PETROL KOTHRUD");
    expect((category as HTMLSelectElement).value).toBe("exp_fuel");
    const card = category.closest("li")!;
    fireEvent.click(card.querySelector("input[type=checkbox]")!);
    fireEvent.click(Array.from(card.querySelectorAll("button")).find((b) => b.textContent === "Book")!);
    await waitFor(() => expect(calls.find((c) => c.path === "/business/banking/line-action/")?.body).toEqual({ statement_id: "s1", line_number: "6", action: "categorise", category: "exp_fuel", remember: true, keyword: "INDIAN OIL" }));
  });
});

describe("import statement", () => {
  it("uploads the file and shows what was reconciled automatically", async () => {
    vi.mocked(apiRequest).mockResolvedValueOnce({ data: { statement_id: "s1", lines: 13, start: "2026-11-01", end: "2026-11-28", opening_balance: "250000.00", closing_balance: "224264.40", duplicates_skipped: 0,
      reconcile: { matched: 2, receipts: 2, payments: 2, rules: 3, review: 4, errors: 0, lines: 13 } } } as never);
    const onReview = vi.fn();
    wrap(<ImportStatementDialog accounts={[hdfc]} accountId="b1" onClose={() => {}} onDone={() => {}} onReview={onReview} />);
    fireEvent.change(screen.getByLabelText("Statement file"), { target: { files: [new File(["Date,Narration"], "hdfc.csv", { type: "text/csv" })] } });
    fireEvent.submit(screen.getByLabelText("Statement file").closest("form")!);
    expect(await screen.findByText(/9 of 13 lines were reconciled automatically/)).toBeInTheDocument();
    const body = vi.mocked(apiRequest).mock.calls.filter((c) => c[0] === "/business/banking/import/").at(-1)?.[1]?.body as FormData;
    expect((body.get("file") as File).name).toBe("hdfc.csv");
    expect(body.get("auto_reconcile")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Review 4 lines/ }));
    expect(onReview).toHaveBeenCalled();
  });

  it("asks for the opening balance only when the statement has no balance column", async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error("This statement has no balance column. Enter the opening balance."));
    wrap(<ImportStatementDialog accounts={[hdfc]} accountId="b1" onClose={() => {}} onDone={() => {}} onReview={() => {}} />);
    expect(screen.queryByLabelText("Opening balance")).toBeNull();
    fireEvent.change(screen.getByLabelText("Statement file"), { target: { files: [new File(["x"], "n.csv")] } });
    fireEvent.submit(screen.getByLabelText("Statement file").closest("form")!);
    expect(await screen.findByLabelText("Opening balance")).toBeInTheDocument();
  });
});

describe("banking hub", () => {
  it("shows the account, its reconciliation gap and the review count", async () => {
    wrap(<BankingHub />);
    expect(await screen.findAllByText("HDFC current account")).not.toHaveLength(0);
    expect(screen.getAllByText("₹2,24,264.40").length).toBeGreaterThan(0);
    expect(await screen.findByText(/NEFT CR-MEHTA INTERIORS/)).toBeInTheDocument();
  });
});
