import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@/lib/api/client";
import { exportWorkbook } from "@/features/business/workspace";
import MigrationHub from "./migration-hub";
import type { MigrationBatch } from "../types";

vi.mock("@/lib/api/client", () => ({ apiRequest: vi.fn(), apiBinaryRequest: vi.fn() }));
vi.mock("@/features/business/workspace", () => ({ exportWorkbook: vi.fn(() => Promise.resolve()) }));
vi.mock("@/features/auth/auth-context", () => ({ useAuth: () => ({ authentication: { role: { permissions: ["*"] } } }) }));
vi.mock("@/lib/authorization/permissions", () => ({ hasPermission: () => true }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const base = (over: Partial<MigrationBatch>): MigrationBatch => ({
  id: "b1", source_system: "GENERIC", migration_type: "CUSTOMERS", status: "UPLOADED", upload_id: "u1", job_id: null, mapping: {}, options: {},
  total_rows: 6, valid_rows: 0, invalid_rows: 0, imported_rows: 0, skipped_rows: 0, failed_rows: 0, validation_result: {}, import_result: {}, error_summary: {},
  started_at: null, completed_at: null, created_at: "2026-11-30T05:00:00Z", updated_at: "2026-11-30T05:00:00Z", ...over,
});

const fields = {
  name: { label: "Customer Name", required: true },
  code: { label: "Customer Code", required: false, hint: "Leave empty to number them automatically (C-0001, C-0002…)." },
  phone: { label: "Phone", required: false },
  gstin: { label: "GSTIN", required: false },
};
const reviewed = base({
  status: "VALIDATED", valid_rows: 4, invalid_rows: 2, existing_rows: 0, file_summary: { mapping: { name: "Party Name" } },
  validation_issues: [
    { row_number: 10, errors: [{ field: "email", code: "INVALID_EMAIL", message: "Email (E-Mail) sharma.office@outlook is not a valid e-mail address." }], source: { "Party Name": "Sharma Office Solutions" } },
    { row_number: 11, errors: [{ field: "code", code: "DUPLICATE_IN_FILE", message: "Mehta Interiors appears more than once in this file. Only the first row is imported." }], source: { "Party Name": "Mehta Interiors" } },
  ],
});
const finished = base({ status: "COMPLETED", valid_rows: 4, invalid_rows: 2, imported_rows: 4, skipped_rows: 2, existing_rows: 0 });

let stage: "uploaded" | "reviewed" | "finished" = "uploaded";
let history: MigrationBatch[] = [];
let calls: { path: string; method?: string; body?: unknown }[] = [];

beforeEach(() => {
  stage = "uploaded"; calls = [];
  history = [base({ id: "old", migration_type: "PRODUCTS", status: "COMPLETED", imported_rows: 6, filename: "Item-price-list.xlsx" }),
             base({ id: "stock", migration_type: "INVENTORY", status: "COMPLETED", imported_rows: 4, invalid_rows: 1, skipped_rows: 1, filename: "Opening-stock.xlsx", validation_result: {} })];
  vi.mocked(apiRequest).mockImplementation(((path: string, options?: { method?: string; body?: unknown }) => {
    calls.push({ path, method: options?.method, body: options?.body });
    if (path.startsWith("/migrations/?")) return Promise.resolve({ data: { migrations: history, count: history.length } });
    if (path === "/migrations/" && options?.method === "POST") return Promise.resolve({ data: { migration: base({ status: "CREATED" }) } });
    if (path === "/migrations/b1/upload/") return Promise.resolve({ data: { migration: base({}), file: {
      upload_id: "u1", filename: "Customers-from-Tally.xlsx", extension: ".xlsx", size: 9000, columns: ["Party Name", "GSTIN/UIN", "Mobile No.", "Opening Balance"],
      total_rows: 6, sample_rows: [{ "Party Name": "Patil Builders Pvt Ltd", "GSTIN/UIN": "27AABCP1234F1Z5", "Mobile No.": "98220 12345" }], sheet_name: "Sheet1",
      header_row: 5, skipped_rows: 1, suggested_mapping: { name: "Party Name", gstin: "GSTIN/UIN", phone: "Mobile No." } } } });
    if (path === "/migrations/b1/mapping/" && !options?.method) return Promise.resolve({ data: { schema: { fields }, mapping: {} } });
    if (path === "/migrations/b1/mapping/") return Promise.resolve({ data: { migration: base({}) } });
    if (path === "/migrations/b1/validate/") { stage = "reviewed"; return Promise.resolve({ data: { migration: reviewed } }); }
    if (path === "/migrations/b1/import/") { stage = "finished"; history = [finished, ...history]; return Promise.resolve({ data: { migration: finished } }); }
    if (path === "/migrations/b1/") return Promise.resolve({ data: { migration: stage === "finished" ? finished : stage === "reviewed" ? reviewed : base({}) } });
    return Promise.resolve({ data: {} });
  }) as typeof apiRequest);
});

const wrap = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MigrationHub /></QueryClientProvider>);
const upload = () => fireEvent.change(screen.getByLabelText("File to import"), { target: { files: [new File(["x"], "Customers-from-Tally.xlsx")] } });

describe("data migration", () => {
  it("shows the import plan with what is already imported", async () => {
    wrap();
    const plan = screen.getByRole("navigation", { name: "What to import" });
    expect(await within(plan).findByText("6 products imported")).toBeInTheDocument();
    expect(within(plan).getByText("Import customers and warehouses first")).toBeInTheDocument();
    expect(within(plan).getByText("4 stock lines imported")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Import customers" })).toBeInTheDocument();
    expect(screen.getByText("Item-price-list.xlsx")).toBeInTheDocument();
    // The history list has no row details, but rows left out can still be downloaded.
    fireEvent.click(screen.getByRole("button", { name: "Rows to fix" }));
    expect(exportWorkbook).toHaveBeenCalledWith("/migrations/stock/errors/", "stock-lines-rows-to-fix.xlsx");
  });

  it("imports a Tally party list: columns, review, import the ready rows, done", async () => {
    wrap();
    await screen.findByText("6 products imported");
    upload();
    expect(await screen.findByText(/headings in row 5, 1 total row left out/)).toBeInTheDocument();
    expect((screen.getByLabelText("Column for Customer Name") as HTMLSelectElement).value).toBe("Party Name");
    expect(screen.getByText("Not imported: Opening Balance.")).toBeInTheDocument();
    const create = calls.find((c) => c.path === "/migrations/" && c.method === "POST");
    expect(create?.body).toMatchObject({ migration_type: "CUSTOMERS", options: { skip_duplicates: true } });

    fireEvent.click(screen.getByRole("button", { name: "Check 6 customers" }));
    expect(await screen.findByText("2 rows need fixing")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/migrations/b1/mapping/" && c.method === "PATCH")?.body).toEqual({ mapping: { name: "Party Name", gstin: "GSTIN/UIN", phone: "Mobile No." } });
    expect(screen.getByText("Sharma Office Solutions")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Download rows to fix" }));
    expect(exportWorkbook).toHaveBeenCalledWith("/migrations/b1/errors/", "customers-rows-to-fix.xlsx");

    fireEvent.click(screen.getByRole("button", { name: "Import 4 customers, skip 2" }));
    expect(await screen.findByRole("heading", { name: "4 customers imported" })).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/migrations/b1/import/")?.body).toEqual({ skip_invalid_rows: true });
    expect(screen.getByRole("link", { name: "Open customers" })).toHaveAttribute("href", "/customers");
    // The finished screen stays even though the plan now moves on.
    await waitFor(() => expect(screen.getByRole("button", { name: "Next: import suppliers" })).toBeInTheDocument());
  });

  it("asks for a column before checking when a required one is not matched", async () => {
    wrap();
    await screen.findByText("6 products imported");
    upload();
    const select = await screen.findByLabelText("Column for Customer Name");
    fireEvent.change(select, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Choose a column for Customer Name" })).toBeDisabled();
  });

  it("explains why a file could not be read", async () => {
    vi.mocked(apiRequest).mockImplementationOnce(((path: string) => Promise.resolve({ data: { migrations: history, count: 1 }, path })) as never);
    wrap();
    await screen.findByText("6 products imported");
    vi.mocked(apiRequest).mockImplementationOnce((() => Promise.resolve({ data: { migration: base({ status: "CREATED" }) } })) as never);
    vi.mocked(apiRequest).mockImplementationOnce((() => Promise.reject(Object.assign(new Error("Migration upload failed."), {
      details: { file: ["The file has column headings but no rows. Fill in your data below the headings and upload it again."] } }))) as never);
    upload();
    expect(await screen.findByRole("alert")).toHaveTextContent("The file has column headings but no rows.");
  });
});
