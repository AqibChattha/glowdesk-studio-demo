import { useEffect, useState } from "react";
import { api, money } from "../lib/api";

type Row = { staff: string; bookings: number; revenue_cents: number; minutes: number; no_shows: number };
const KINDS = [
  ["revenue", "Revenue"],
  ["utilisation", "Utilisation"],
  ["no-shows", "No-shows"],
] as const;

// 12. Reports: the last 30 days, per staff member
export default function Reports() {
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>("revenue");
  const [err, setErr] = useState("");
  const notAllowed = (e: unknown) => setErr(e instanceof Error ? e.message : "Something went wrong");
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    api<{ rows: Row[] }>(`/api/reports/${kind}`).then((r) => setRows(r.rows)).catch(notAllowed);
  }, [kind]);
  const value = (r: Row) =>
    kind === "revenue" ? money(r.revenue_cents) : kind === "utilisation" ? `${Math.round((r.minutes / (5 * 8 * 60 * 4.3)) * 100)}%` : String(r.no_shows);
  const max = Math.max(1, ...rows.map((r) => (kind === "revenue" ? r.revenue_cents : kind === "utilisation" ? r.minutes : r.no_shows)));
  // a role the route refuses (403) sees why, not a blank page; other errors show their message too
  if (err) return (
    <div>
      <h1>Reports</h1>
      <p className="error">{err === "Not allowed for your role" ? "This page isn't available for your role." : err}</p>
    </div>
  );
  return (
    <div>
      <div className="head">
        <h1>Reports</h1>
        <div className="actions">
          {KINDS.map(([k, label]) => (
            <button key={k} className={k === kind ? "btn" : "btn ghost"} onClick={() => setKind(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">Last 30 days</p>
      <div className="bars">
        {rows.map((r) => {
          const v = kind === "revenue" ? r.revenue_cents : kind === "utilisation" ? r.minutes : r.no_shows;
          return (
            <div className="bar" key={r.staff}>
              <span className="who">{r.staff}</span>
              <span className="fill" style={{ width: `${(v / max) * 100}%` }} />
              <span>{value(r)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
