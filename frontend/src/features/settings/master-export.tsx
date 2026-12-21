"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, FileSpreadsheet, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/badge";
import { confirmAction, notify } from "@/components/nex-feedback";
import { useAuth } from "@/features/auth/auth-context";
import { apiBinaryRequest, apiRequest } from "@/lib/api/client";
import { downloadBlob } from "@/lib/browser/download";

export interface MasterExportRow {
  id: string;
  status: "queued" | "running" | "ready" | "failed";
  created_at: string;
  finished_at?: string | null;
  expires_at?: string | null;
  size: number;
  filename: string;
  files: number;
  records: number;
  error: string;
  requested_by: string;
}

const STATUS: Record<MasterExportRow["status"], { label: string; tone: Tone }> = {
  queued: { label: "Waiting", tone: "info" },
  running: { label: "Preparing", tone: "info" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const INSIDE = [
  ["Every report as a table", "Sales, purchases, orders, quotations, challans, e-way bills, e-invoices, notes, payments, expenses, day book, bank and cash, trial balance, stock, customers, suppliers, items, employees, attendance and payroll, from your first entry to today. CSV files, plus one Excel workbook."],
  ["Every record, in full", "Every invoice, line, payment, journal, setting and history, one JSON file per kind. Nothing is summarised, so other software or a developer can import all of it."],
  ["Kept safe", "Passwords, sign-ins, IRP and e-way bill logins and API keys are never included. Only a system Admin can make or download an export, and it is deleted after 7 days."],
];

function when(value?: string | null) {
  if (!value) return "";
  const d = new Date(value.endsWith("Z") || value.includes("+") ? value : value + "Z");
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Administration → Export all data: one ZIP with the whole business, for backup or moving to other software. */
export default function MasterExport() {
  const { authentication } = useAuth();
  const admin = authentication?.role.name === "Admin";
  const client = useQueryClient();
  const [downloading, setDownloading] = useState("");
  const list = useQuery({
    queryKey: ["master-export"],
    queryFn: async () => (await apiRequest<{ exports: MasterExportRow[]; keep_days: number }>("/business/master-export/")).data,
    enabled: admin,
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.status === "queued" || e.status === "running") ? 4000 : false),
  });
  const start = useMutation({
    mutationFn: async () => (await apiRequest<MasterExportRow>("/business/master-export/", { method: "POST", body: {} })).data,
    // The API client already shows the server's message for saves and their errors.
    onSuccess: () => void client.invalidateQueries({ queryKey: ["master-export"] }),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => apiRequest(`/business/master-export/${id}/`, { method: "DELETE" }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["master-export"] }),
  });

  async function download(row: MasterExportRow) {
    setDownloading(row.id);
    try {
      const file = await apiBinaryRequest(`/business/master-export/${row.id}/`);
      await downloadBlob(file.blob, row.filename || file.filename || "NexEase-full-export.zip");
    } catch (e) {
      notify(e instanceof Error ? e.message : "The download failed. Please try again.", "error");
    } finally {
      setDownloading("");
    }
  }

  async function confirmDelete(row: MasterExportRow) {
    if (await confirmAction("Delete this export? You can make a new one at any time.")) remove.mutate(row.id);
  }

  const exports = list.data?.exports ?? [];
  const busy = exports.some((e) => e.status === "queued" || e.status === "running");

  return (
    <div className="nxl-screen nx-export">
      <header className="nxl-header">
        <div className="min-w-0">
          <h1>Export all data</h1>
          <p className="nx-muted">Your whole business in one ZIP file: for a backup, for your CA, or to move to other software. Coming into NexEase instead? Use <Link href="/data-migration">Data migration</Link>.</p>
        </div>
      </header>

      <section className="nxl-panel nx-export-inside" aria-label="What the export contains">
        {INSIDE.map(([title, text], i) => (
          <div key={title}>
            {i === 0 ? <FileSpreadsheet size={20} aria-hidden="true" /> : i === 1 ? <Archive size={20} aria-hidden="true" /> : <ShieldCheck size={20} aria-hidden="true" />}
            <h2>{title}</h2>
            <p>{text}</p>
          </div>
        ))}
      </section>

      {!admin ? (
        <section className="nxl-panel nx-export-note" role="status">
          <p>Only a system Admin can export all business data. For a single report, open <Link href="/reports">Reports</Link> and use Export Excel or Export CSV.</p>
        </section>
      ) : (
        <section className="nxl-panel" aria-label="Your exports">
          <div className="nx-export-head">
            <div>
              <h2>Your exports</h2>
              <p className="nx-muted">Large businesses can take a few minutes. Each export is kept for {list.data?.keep_days ?? 7} days.</p>
            </div>
            <button type="button" className="nx-button" onClick={() => start.mutate()} disabled={start.isPending || busy}>
              {start.isPending || busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
              {busy ? "Preparing export…" : "Prepare full export"}
            </button>
          </div>
          {list.isLoading ? <p className="nx-muted">Loading…</p> : list.isError ? (
            <p role="alert" className="nx-export-error">{list.error instanceof Error ? list.error.message : "Your exports could not be loaded."}</p>
          ) : exports.length === 0 ? (
            <p className="nx-muted">No exports yet. Prepare one to download your full data.</p>
          ) : (
            <ul className="nx-export-list">
              {exports.map((row) => (
                <li key={row.id}>
                  <div className="min-w-0">
                    <strong>{when(row.created_at)}</strong>
                    <span>
                      {row.status === "ready" ? `${fileSize(row.size)} · ${row.records.toLocaleString("en-IN")} records · ${row.files} files · deleted after ${when(row.expires_at)}`
                        : row.status === "failed" ? row.error || "The export could not be prepared."
                        : "Collecting every record. This page updates by itself."}
                      {row.requested_by ? ` · by ${row.requested_by}` : ""}
                    </span>
                  </div>
                  <Badge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Badge>
                  <div className="nx-export-actions">
                    {row.status === "ready" ? (
                      <button type="button" className="nx-button" onClick={() => void download(row)} disabled={downloading === row.id} aria-label={`Download export from ${when(row.created_at)}`}>
                        {downloading === row.id ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}Download
                      </button>
                    ) : null}
                    {row.status !== "queued" && row.status !== "running" ? (
                      <button type="button" className="nx-export-delete" onClick={() => void confirmDelete(row)} aria-label={`Delete export from ${when(row.created_at)}`}>
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
