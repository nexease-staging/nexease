"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, CheckCircle2, Circle, CircleAlert, Download, RefreshCw } from "lucide-react";
import { useAuth } from "@/features/auth/auth-context";
import { hasPermission } from "@/lib/authorization/permissions";
import { exportWorkbook } from "@/features/business/workspace";
import { listMigrationBatches } from "../api";
import { MIGRATION_GROUPS, MIGRATION_KINDS, kindOf, plural } from "../catalog";
import type { MigrationBatch, MigrationType } from "../types";
import MigrationWizard, { errorText } from "./migration-wizard";

const DONE = new Set(["COMPLETED", "COMPLETED_WITH_ERRORS"]);
const STATUS: Record<string, { label: string; tone: string }> = {
  CREATED: { label: "Not uploaded", tone: "muted" }, UPLOADED: { label: "Uploaded", tone: "muted" }, VALIDATING: { label: "Checking", tone: "muted" },
  VALIDATED: { label: "Checked, not imported", tone: "warn" }, IMPORTING: { label: "Importing", tone: "muted" }, COMPLETED: { label: "Imported", tone: "ok" },
  COMPLETED_WITH_ERRORS: { label: "Imported, some rows left out", tone: "warn" }, FAILED: { label: "Failed", tone: "bad" }, CANCELLED: { label: "Cancelled", tone: "muted" },
};

function when(value: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function MigrationHub() {
  const qc = useQueryClient();
  const { authentication } = useAuth();
  const perms = authentication?.role.permissions ?? [];
  const can = (code: string) => hasPermission(perms, code);
  const list = useQuery({ queryKey: ["migrations", "hub"], queryFn: () => listMigrationBatches(100) });
  const batches = useMemo(() => list.data?.migrations ?? [], [list.data]);
  const imported = useMemo(() => {
    const counts = new Map<MigrationType, number>();
    for (const b of batches) if (DONE.has(b.status)) counts.set(b.migration_type, (counts.get(b.migration_type) ?? 0) + (b.imported_rows || 0));
    return counts;
  }, [batches]);
  const firstOpen = MIGRATION_GROUPS[0].kinds.find((k) => !imported.has(k.type) && k.type !== "CATEGORIES")?.type ?? "CUSTOMERS";
  const [chosen, setChosen] = useState<MigrationType | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = chosen ?? firstOpen;
  const order = MIGRATION_KINDS.filter((k) => k.type !== "CATEGORIES" && k.type !== "EMPLOYEES");
  const next = order.slice(order.findIndex((k) => k.type === selected) + 1).find((k) => !imported.has(k.type));
  const canImport = can("migration.create") && can("migration.validate") && can("migration.import") && (selected !== "EMPLOYEES" || can("payroll.manage"));
  const refresh = () => qc.invalidateQueries({ queryKey: ["migrations"] });
  const isAdmin = authentication?.role.name === "Admin";

  return (
    <div className="nmg">
      <div className="nmg-top">
        <div>
          <h1>Data migration</h1>
          <p>Bring your customers, suppliers, items and opening stock into NexEase from Tally, Busy, Vyapar or Excel. Every row is checked before anything is saved.</p>
        </div>
        <button type="button" className="nmg-icon" aria-label="Refresh" onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" /></button>
      </div>

      {isAdmin ? (
        <Link href="/settings/export" className="nxr-export-link nmg-export-link">
          <Archive size={18} aria-hidden="true" />
          <span><strong>Moving from NexEase to other software?</strong> Export all data makes one ZIP of your whole business: every report, transaction and record.</span>
        </Link>
      ) : null}

      <div className="nmg-layout">
        <nav className="nmg-plan" aria-label="What to import">
          {MIGRATION_GROUPS.map((group) => (
            <section key={group.key}>
              <h2>{group.title}</h2>
              <p>{group.description}</p>
              <ul>
                {group.kinds.map((k) => {
                  const count = imported.get(k.type);
                  const missing = k.needs.filter((n) => !imported.has(n)).map((n) => kindOf(n).label.toLowerCase());
                  return (
                    <li key={k.type}>
                      <button type="button" aria-pressed={selected === k.type} onClick={() => { setChosen(k.type); setError(null); }}>
                        {count !== undefined ? <CheckCircle2 size={17} className="nmg-tick" aria-hidden="true" /> : <Circle size={17} className="nmg-dot" aria-hidden="true" />}
                        <span>
                          <strong>{k.label}</strong>
                          <small>{count !== undefined ? `${plural(count, k)} imported` : missing.length ? `Import ${missing.join(" and ")} first` : "Not imported yet"}</small>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </nav>

        <div className="nmg-main">
          <label className="nmg-picker">
            <span>What to import</span>
            <select value={selected} onChange={(e) => { setChosen(e.target.value as MigrationType); setError(null); }}>
              {MIGRATION_GROUPS.map((g) => (
                <optgroup key={g.key} label={g.title}>
                  {g.kinds.map((k) => <option key={k.type} value={k.type}>{k.label}{imported.has(k.type) ? ` (${plural(imported.get(k.type) ?? 0, k)} imported)` : ""}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {error ? <p className="nmg-error" role="alert"><CircleAlert size={16} aria-hidden="true" />{error}</p> : null}
          <MigrationWizard key={selected} type={selected} canImport={canImport} next={next}
                           onStarted={() => setChosen(selected)}
                           onFinished={() => { setChosen(selected); void refresh(); }} onNext={(t) => setChosen(t)} />

          <section className="nmg-history" aria-labelledby="nmg-history-title">
            <h2 id="nmg-history-title">Import history</h2>
            {list.isLoading ? <p className="nmg-muted">Loading…</p> : batches.length === 0 ? (
              <p className="nmg-muted">Nothing imported yet. Start with your customers.</p>
            ) : (
              <div className="nmg-table-wrap">
                <table className="nmg-table">
                  <thead><tr><th scope="col">What</th><th scope="col">File</th><th scope="col">When</th><th scope="col">Result</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {batches.map((b: MigrationBatch) => {
                      const k = kindOf(b.migration_type);
                      const st = STATUS[b.status] ?? { label: b.status, tone: "muted" };
                      const left = b.invalid_rows + b.failed_rows;
                      return (
                        <tr key={b.id}>
                          <td>{k.label}</td>
                          <td className="nmg-file">{b.filename || "—"}</td>
                          <td className="nmg-nowrap">{when(b.completed_at || b.updated_at || b.created_at)}</td>
                          <td>{DONE.has(b.status) ? <>{plural(b.imported_rows, k)}{b.skipped_rows ? `, ${b.skipped_rows} skipped` : ""}</> : b.total_rows ? `${b.total_rows} rows` : "—"}</td>
                          <td><span className="nmg-pill" data-tone={st.tone}>{st.label}</span></td>
                          <td className="nmg-right">
                            {left > 0 ? (
                              <button type="button" className="nmg-link" onClick={() => exportWorkbook(`/migrations/${b.id}/errors/`, `${k.plural.replace(/\s+/g, "-")}-rows-to-fix.xlsx`).catch((e) => setError(errorText(e, "Download failed.")))}>
                                <Download size={14} aria-hidden="true" />Rows to fix
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
