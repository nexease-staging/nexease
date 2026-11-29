"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, History, UserCheck, X } from "lucide-react";
import { apiRequest } from "@/lib/api/client";

type Work = { site_id: string; assignment_id: string; employee: string; site: string; shift: string; hours: string; overtime_hours: string; billable_units: string; recorded: boolean; yesterday: boolean };
type Edit = Partial<Pick<Work, "hours" | "overtime_hours" | "billable_units">>;

const iso = (d: Date) => d.toLocaleDateString("en-CA");
const shift = (day: string, by: number) => { const d = new Date(day + "T00:00:00"); d.setDate(d.getDate() + by); return iso(d); };
const pretty = (day: string) => new Date(day + "T00:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });

/** Mark who worked on a day, site by site, and approve it in one go. Payroll and client billing read this. */
export default function AttendanceBoard() {
  const qc = useQueryClient();
  const today = iso(new Date());
  const [date, setDate] = useState(today);
  const [site, setSite] = useState("");
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const work = useQuery({ queryKey: ["daily-work", date], queryFn: async () => (await apiRequest<{ rows: Work[] }>(`/business/daily-work/?date=${date}`)).data });
  const rows = useMemo(() => work.data?.rows ?? [], [work.data]);
  const sites = useMemo(() => Array.from(new Map(rows.map((r) => [r.site_id, r.site]))), [rows]);
  const visible = rows.filter((r) => !site || r.site_id === site);
  const open = visible.filter((r) => !r.recorded);
  const recorded = visible.filter((r) => r.recorded).length;
  const chosen = open.filter((r) => selected.includes(r.assignment_id));

  const go = (day: string) => { setDate(day); setSelected([]); setEdits({}); setMessage(null); };
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const value = (r: Work, k: keyof Edit) => edits[r.assignment_id]?.[k] ?? r[k];

  async function save() {
    setBusy(true); setMessage(null);
    try {
      await apiRequest("/business/daily-work/", { method: "POST", body: { date, rows: chosen.map((r) => ({ ...r, ...edits[r.assignment_id] })) } });
      const n = chosen.length;
      setSelected([]); setEdits({});
      await qc.invalidateQueries({ queryKey: ["daily-work"] });
      void qc.invalidateQueries({ queryKey: ["business-records"] });
      void qc.invalidateQueries({ queryKey: ["workforce-balances"] });
      void qc.invalidateQueries({ queryKey: ["workforce-summary"] });
      setMessage({ kind: "ok", text: `Attendance approved for ${n} ${n === 1 ? "worker" : "workers"}. Payroll and client billing will use it automatically.` });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Could not save attendance." });
    } finally { setBusy(false); }
  }

  return (
    <section className="nwa" aria-label="Daily attendance">
      <div className="nwa-bar">
        <div className="nwa-date">
          <button type="button" className="nwa-step" aria-label="Previous day" onClick={() => go(shift(date, -1))}><ChevronLeft size={16} aria-hidden="true" /></button>
          <label className="nwa-date-field"><CalendarDays size={16} aria-hidden="true" /><span className="sr-only">Work date</span>
            <input aria-label="Work date" type="date" value={date} max={today} onChange={(e) => e.target.value && go(e.target.value)} />
          </label>
          <button type="button" className="nwa-step" aria-label="Next day" disabled={date >= today} onClick={() => go(shift(date, 1))}><ChevronRight size={16} aria-hidden="true" /></button>
          <strong className="nwa-day">{date === today ? "Today, " : ""}{pretty(date)}</strong>
        </div>
        <div className="nwa-sites" role="group" aria-label="Site">
          <button type="button" aria-pressed={!site} onClick={() => { setSite(""); setSelected([]); }}>All sites</button>
          {sites.map(([id, name]) => <button type="button" key={id} aria-pressed={site === id} onClick={() => { setSite(id); setSelected([]); }}>{name}</button>)}
        </div>
      </div>

      <div className="nwa-summary">
        <span><b>{visible.length}</b> on this list</span>
        <span><b>{recorded}</b> already recorded</span>
        <span><b>{chosen.length}</b> selected to approve</span>
        <div className="nwa-quick">
          <button type="button" className="nx-button nx-secondary nx-btn-sm" disabled={!open.length} onClick={() => setSelected(open.map((r) => r.assignment_id))}><UserCheck size={14} aria-hidden="true" />Everyone present</button>
          <button type="button" className="nx-button nx-secondary nx-btn-sm" disabled={!open.some((r) => r.yesterday)} onClick={() => setSelected(open.filter((r) => r.yesterday).map((r) => r.assignment_id))}><History size={14} aria-hidden="true" />Same as yesterday</button>
          {selected.length ? <button type="button" className="nx-button nx-secondary nx-btn-sm" onClick={() => setSelected([])}><X size={14} aria-hidden="true" />Clear</button> : null}
        </div>
      </div>

      {message ? <p role={message.kind === "error" ? "alert" : "status"} className="nwa-msg" data-kind={message.kind}>{message.kind === "ok" ? <CheckCircle2 size={16} aria-hidden="true" /> : null}{message.text}</p> : null}
      {work.error ? <p role="alert" className="nwa-msg" data-kind="error">{work.error.message}</p> : null}

      {visible.length ? (
        <ul className="nwa-list">
          {visible.map((r) => {
            const on = r.recorded || selected.includes(r.assignment_id);
            return (
              <li key={r.assignment_id} data-on={on} data-recorded={r.recorded}>
                <label className="nwa-who">
                  <input type="checkbox" aria-label={`Present ${r.employee}`} disabled={r.recorded} checked={on} onChange={() => toggle(r.assignment_id)} />
                  <span><strong>{r.employee}</strong><small>{r.site} <span aria-hidden="true">|</span> {r.shift} shift</small></span>
                </label>
                {r.recorded ? <span className="nwa-done"><CheckCircle2 size={14} aria-hidden="true" />Recorded</span> : (
                  <div className="nwa-fields">
                    {([["hours", "Hours"], ["overtime_hours", "Overtime hrs"], ["billable_units", "Billable days"]] as const).map(([k, label]) => (
                      <label key={k}><span>{label}</span>
                        <input aria-label={`${r.employee} ${k}`} type="number" min="0" step="0.25" className="nx-input" value={value(r, k)} onChange={(e) => setEdits({ ...edits, [r.assignment_id]: { ...edits[r.assignment_id], [k]: e.target.value } })} />
                      </label>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : work.isLoading ? <p className="nwa-empty">Loading workers…</p> : <p className="nwa-empty">No one is assigned for this date. Add workers, client sites and assignments first, then come back here.</p>}

      <div className="nwa-foot">
        <p>{chosen.length ? `${chosen.length} ${chosen.length === 1 ? "worker" : "workers"} will be marked present for ${pretty(date)}.` : "Tick the workers who came to work, then approve."}</p>
        <button type="button" className="nx-button" disabled={busy || !chosen.length} onClick={save}>{busy ? "Saving…" : chosen.length ? `Approve attendance (${chosen.length})` : "Approve attendance"}</button>
      </div>
    </section>
  );
}
