"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, FileSpreadsheet, RotateCcw, Upload } from "lucide-react";
import { exportWorkbook } from "@/features/business/workspace";
import {
  createMigrationBatch,
  getMigrationSchema,
  importMigrationRows,
  saveMigrationMapping,
  uploadMigrationFile,
  validateMigration,
  getMigrationBatch,
} from "../api";
import { kindOf, plural, type MigrationKind } from "../catalog";
import type { MigrationBatch, MigrationField, MigrationType, MigrationUploadedFile } from "../types";

type Stage = "upload" | "columns" | "review" | "done";
const STAGES: { key: Stage; label: string }[] = [
  { key: "upload", label: "Upload file" },
  { key: "columns", label: "Check columns" },
  { key: "review", label: "Review rows" },
  { key: "done", label: "Done" },
];

export function errorText(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  const details = (error as Error & { details?: Record<string, unknown> }).details ?? {};
  const lines: string[] = [];
  for (const value of Object.values(details)) for (const m of Array.isArray(value) ? value : [value]) if (typeof m === "string") lines.push(m);
  const unique = lines.filter((l, i) => lines.indexOf(l) === i);
  return unique.length ? unique.join(" ") : error.message || fallback;
}

async function settled(id: string, busyStatuses: string[]) {
  for (let i = 0; i < 90; i++) {
    const b = await getMigrationBatch(id);
    if (!busyStatuses.includes(b.status)) return b;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return getMigrationBatch(id);
}

function cell(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

interface Props {
  type: MigrationType;
  canImport: boolean;
  next?: MigrationKind;
  onStarted?: () => void;
  onFinished: () => void;
  onNext: (type: MigrationType) => void;
}

export default function MigrationWizard({ type, canImport, next, onStarted, onFinished, onNext }: Props) {
  const kind = kindOf(type);
  const [stage, setStage] = useState<Stage>("upload");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipExisting, setSkipExisting] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [batch, setBatch] = useState<MigrationBatch | null>(null);
  const [file, setFile] = useState<MigrationUploadedFile | null>(null);
  const [fields, setFields] = useState<Record<string, MigrationField>>({});
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement | null>(null);

  const restart = () => { setStage("upload"); setBatch(null); setFile(null); setMapping({}); setError(null); };

  async function upload(chosen: File) {
    setError(null); setBusy("Reading your file…"); onStarted?.();
    try {
      const created = await createMigrationBatch({ source_system: "GENERIC", migration_type: type, options: { skip_duplicates: skipExisting } });
      const uploaded = await uploadMigrationFile(created.id, chosen);
      const schema = await getMigrationSchema(created.id);
      setBatch(uploaded.migration); setFile(uploaded.file); setFields(schema.fields);
      setMapping(uploaded.file.suggested_mapping ?? {});
      setStage("columns");
    } catch (e) {
      setError(errorText(e, "This file could not be read."));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  async function check() {
    if (!batch) return;
    setError(null); setBusy("Checking every row…");
    try {
      await saveMigrationMapping(batch.id, mapping);
      await validateMigration(batch.id);
      setBatch(await settled(batch.id, ["UPLOADED", "VALIDATING"]));
      setStage("review");
    } catch (e) {
      setError(errorText(e, "The rows could not be checked."));
    } finally { setBusy(null); }
  }

  async function runImport(skipInvalid: boolean) {
    if (!batch) return;
    setError(null); setBusy("Importing…");
    try {
      await importMigrationRows(batch.id, skipInvalid);
      setBatch(await settled(batch.id, ["VALIDATED", "IMPORTING"]));
      setStage("done");
      onFinished();
    } catch (e) {
      setError(errorText(e, "The import did not finish."));
    } finally { setBusy(null); }
  }

  const downloadFixes = () => batch && exportWorkbook(`/migrations/${batch.id}/errors/`, `${kind.plural.replace(/\s+/g, "-")}-rows-to-fix.xlsx`).catch((e) => setError(errorText(e, "Download failed.")));
  const downloadTemplate = () => exportWorkbook(`/migrations/templates/${type}/`, `NexEase-${kind.label.replace(/\s+/g, "-")}-template.xlsx`).catch((e) => setError(errorText(e, "Download failed.")));

  const stageIndex = STAGES.findIndex((s) => s.key === stage);

  return (
    <section className="nmg-wizard" aria-label={`Import ${kind.label.toLowerCase()}`}>
      <header className="nmg-wizard-head">
        <div>
          <h2>Import {kind.label.toLowerCase()}</h2>
          <p>{kind.description}</p>
        </div>
        <p className="nmg-step-now" aria-hidden="true">Step {stageIndex + 1} of {STAGES.length}: {STAGES[stageIndex].label}</p>
        <ol className="nmg-steps" aria-label="Progress">
          {STAGES.map((s, i) => (
            <li key={s.key} data-state={i < stageIndex ? "done" : i === stageIndex ? "now" : "todo"} aria-current={i === stageIndex ? "step" : undefined}>
              <span>{i < stageIndex ? <CheckCircle2 size={14} aria-hidden="true" /> : i + 1}</span>{s.label}
            </li>
          ))}
        </ol>
      </header>

      {error ? <p className="nmg-error" role="alert"><AlertTriangle size={16} aria-hidden="true" />{error}</p> : null}
      {busy ? <p className="nmg-busy" role="status"><span className="nmg-spin" aria-hidden="true" />{busy}</p> : null}

      {stage === "upload" ? (
        <div className="nmg-upload">
          <label
            className="nmg-drop" data-drag={dragging || undefined} data-disabled={!canImport || !!busy || undefined}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files?.[0]; if (f && canImport) void upload(f); }}
          >
            <Upload size={26} aria-hidden="true" />
            <strong>Drop your Excel or CSV file here, or choose a file</strong>
            <span>Exports from Tally, Busy, Vyapar or your own sheet work as they are. Title rows and totals are skipped.</span>
            <input ref={input} type="file" accept=".xlsx,.csv" aria-label="File to import" disabled={!canImport || !!busy}
                   onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
          </label>
          <div className="nmg-upload-side">
            <h3>Columns NexEase looks for</h3>
            <ul className="nmg-chips">{kind.columns.map((c) => <li key={c}>{c}</li>)}</ul>
            <p className="nmg-muted">Your headings don&apos;t need to match exactly. You can check them in the next step.</p>
            <label className="nmg-check">
              <input type="checkbox" checked={skipExisting} onChange={(e) => setSkipExisting(e.target.checked)} />
              Skip rows that are already in NexEase
            </label>
            <button type="button" className="nmg-link" onClick={() => void downloadTemplate()}><Download size={15} aria-hidden="true" />Download the NexEase template</button>
            {!canImport ? <p className="nmg-warn"><AlertTriangle size={15} aria-hidden="true" />You can view imports, but importing needs data migration access{type === "EMPLOYEES" ? " and payroll access" : ""}.</p> : null}
          </div>
        </div>
      ) : null}

      {stage === "columns" && file ? (
        <ColumnStep kind={kind} file={file} fields={fields} mapping={mapping} setMapping={setMapping}
                    busy={!!busy} onBack={restart} onCheck={() => void check()} />
      ) : null}

      {stage === "review" && batch ? (
        <ReviewStep kind={kind} batch={batch} busy={!!busy} onImport={(s) => void runImport(s)} onFixes={() => void downloadFixes()}
                    onColumns={() => setStage("columns")} onRestart={restart} />
      ) : null}

      {stage === "done" && batch ? (
        <DoneStep kind={kind} batch={batch} next={next} onFixes={() => void downloadFixes()} onRestart={restart} onNext={onNext} />
      ) : null}
    </section>
  );
}

function ColumnStep({ kind, file, fields, mapping, setMapping, busy, onBack, onCheck }: {
  kind: MigrationKind; file: MigrationUploadedFile; fields: Record<string, MigrationField>; mapping: Record<string, string>;
  setMapping: (m: Record<string, string>) => void; busy: boolean; onBack: () => void; onCheck: () => void;
}) {
  const sample = file.sample_rows[0] ?? {};
  const used = new Set(Object.values(mapping).filter(Boolean));
  const ignored = file.columns.filter((c) => !used.has(c));
  const missing = Object.entries(fields).filter(([k, f]) => f.required && !mapping[k]).map(([, f]) => f.label);
  const entries = useMemo(() => Object.entries(fields).sort(([a, fa], [b, fb]) => Number(fb.required) - Number(fa.required) || Number(!!mapping[b]) - Number(!!mapping[a])), [fields]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="nmg-columns">
      <p className="nmg-filebar">
        <FileSpreadsheet size={18} aria-hidden="true" />
        <span><strong>{file.filename}</strong> · {plural(file.total_rows, kind)} found
          {file.sheet_name ? <> in sheet <em>{file.sheet_name}</em></> : null}
          {file.header_row && file.header_row > 1 ? <>, headings in row {file.header_row}</> : null}
          {file.skipped_rows ? <>, {file.skipped_rows} total row{file.skipped_rows === 1 ? "" : "s"} left out</> : null}
        </span>
      </p>
      <div className="nmg-table-wrap">
        <table className="nmg-table">
          <thead><tr><th scope="col">In NexEase</th><th scope="col">Column in your file</th><th scope="col">First row</th></tr></thead>
          <tbody>
            {entries.map(([key, f]) => (
              <tr key={key} data-missing={f.required && !mapping[key] ? true : undefined}>
                <th scope="row">
                  {f.label}{f.required ? <span className="nmg-req">Required</span> : null}
                  {f.hint ? <small>{f.hint}</small> : null}
                </th>
                <td>
                  <select aria-label={`Column for ${f.label}`} value={mapping[key] ?? ""} onChange={(e) => setMapping({ ...mapping, [key]: e.target.value })}>
                    <option value="">{f.required ? "Choose a column" : "Not in my file"}</option>
                    {file.columns.map((c) => <option key={c} value={c} disabled={used.has(c) && mapping[key] !== c}>{c}</option>)}
                  </select>
                </td>
                <td className="nmg-sample">{mapping[key] ? cell(sample[mapping[key]]) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ignored.length ? <p className="nmg-muted">Not imported: {ignored.join(", ")}.</p> : null}
      <div className="nmg-actions">
        <button type="button" className="nx-button nx-secondary" onClick={onBack} disabled={busy}><ArrowLeft size={15} aria-hidden="true" />Choose another file</button>
        <button type="button" className="nx-button" onClick={onCheck} disabled={busy || missing.length > 0}>
          {missing.length ? `Choose a column for ${missing.join(", ")}` : `Check ${plural(file.total_rows, kind)}`}
        </button>
      </div>
    </div>
  );
}

function issueName(source: Record<string, unknown> | undefined, mapping: Record<string, string> | null | undefined) {
  if (!source) return "";
  for (const key of ["name", "sku", "product_sku", "invoice_number", "bill_number", "so_number", "po_number", "code"]) {
    const column = mapping?.[key];
    if (column && source[column]) return String(source[column]);
  }
  const first = Object.values(source).find((v) => v !== null && v !== "");
  return first === undefined ? "" : String(first);
}

function ReviewStep({ kind, batch, busy, onImport, onFixes, onColumns, onRestart }: {
  kind: MigrationKind; batch: MigrationBatch; busy: boolean; onImport: (skipInvalid: boolean) => void; onFixes: () => void; onColumns: () => void; onRestart: () => void;
}) {
  const existing = batch.existing_rows ?? 0;
  const ready = Math.max(0, batch.valid_rows - existing);
  const fix = batch.invalid_rows;
  const issues = batch.validation_issues ?? [];
  return (
    <div className="nmg-review">
      <dl className="nmg-tiles">
        <div data-tone="ok"><dt>Ready to import</dt><dd>{ready.toLocaleString("en-IN")}</dd></div>
        <div data-tone={fix ? "warn" : undefined}><dt>Need fixing</dt><dd>{fix.toLocaleString("en-IN")}</dd></div>
        <div><dt>Already in NexEase</dt><dd>{existing.toLocaleString("en-IN")}</dd></div>
      </dl>
      {fix ? (
        <div className="nmg-issues">
          <div className="nmg-issues-head">
            <h3>{fix === 1 ? "1 row needs fixing" : `${fix} rows need fixing`}</h3>
            <button type="button" className="nx-button nx-secondary" onClick={onFixes}><Download size={15} aria-hidden="true" />Download rows to fix</button>
          </div>
          <div className="nmg-table-wrap">
            <table className="nmg-table">
              <thead><tr><th scope="col">Row</th><th scope="col">Record</th><th scope="col">What to fix</th></tr></thead>
              <tbody>
                {issues.slice(0, 50).map((issue) => (
                  <tr key={issue.row_number}>
                    <td className="nmg-num">{issue.row_number}</td>
                    <td>{issueName(issue.source, batch.file_summary?.mapping)}</td>
                    <td>{issue.errors.map((e) => e.message).join(" ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {issues.length > 50 ? <p className="nmg-muted">Showing 50 of {fix}. The download has all of them.</p> : null}
        </div>
      ) : ready ? <p className="nmg-ok"><CheckCircle2 size={16} aria-hidden="true" />Every row is ready.</p> : null}
      {!ready && !fix ? <p className="nmg-ok"><CheckCircle2 size={16} aria-hidden="true" />Everything in this file is already in NexEase.</p> : null}
      <div className="nmg-actions">
        <button type="button" className="nx-button nx-secondary" onClick={onColumns} disabled={busy}><ArrowLeft size={15} aria-hidden="true" />Change columns</button>
        <button type="button" className="nx-button nx-secondary" onClick={onRestart} disabled={busy}><RotateCcw size={15} aria-hidden="true" />Upload a corrected file</button>
        {ready ? (
          <button type="button" className="nx-button" disabled={busy} onClick={() => onImport(fix > 0)}>
            {fix ? `Import ${plural(ready, kind)}, skip ${fix}` : `Import ${plural(ready, kind)}`}
          </button>
        ) : null}
      </div>
      {ready && fix ? <p className="nmg-muted">The {fix === 1 ? "row" : "rows"} that need fixing stay out. Fix them in the download and upload it again later.</p> : null}
    </div>
  );
}

function DoneStep({ kind, batch, next, onFixes, onRestart, onNext }: {
  kind: MigrationKind; batch: MigrationBatch; next?: MigrationKind; onFixes: () => void; onRestart: () => void; onNext: (type: MigrationType) => void;
}) {
  const left = batch.invalid_rows + batch.failed_rows;
  const existing = batch.existing_rows ?? 0;
  return (
    <div className="nmg-done">
      <CheckCircle2 size={34} aria-hidden="true" />
      <h3>{plural(batch.imported_rows, kind)} imported</h3>
      <ul>
        {existing ? <li>{plural(existing, kind)} already in NexEase, left as they were</li> : null}
        {left ? <li>{left} {left === 1 ? "row" : "rows"} not imported. <button type="button" className="nmg-link" onClick={onFixes}>Download rows to fix</button></li> : null}
      </ul>
      <div className="nmg-actions nmg-center">
        {kind.href ? <Link className="nx-button nx-secondary" href={kind.href}>Open {kind.label.toLowerCase()}</Link> : null}
        <button type="button" className="nx-button nx-secondary" onClick={onRestart}>Import another file</button>
        {next ? <button type="button" className="nx-button" onClick={() => onNext(next.type)}>Next: import {next.label.toLowerCase()}</button> : null}
      </div>
    </div>
  );
}
