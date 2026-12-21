import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, apiPage, day, money } from "../lib/api";

type Invoice = { id: string; number: number; total_cents: number; status: string; issued_at: string; client: string };
type Detail = Invoice & { client_email: string; lines: { description: string; qty: number; unit_cents: number }[] };

// 10. Invoices
export default function Invoices() {
  const { id } = useParams();
  const [list, setList] = useState<Invoice[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const more = () => { // one "Load more" in flight at a time
    if (busy || !next) return;
    setBusy(true);
    apiPage<Invoice>("/api/invoices", next).then((p) => { setList((l) => [...l, ...p.data]); setNext(p.next); }).catch(notAllowed).finally(() => setBusy(false));
  };
  const [inv, setInv] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const notAllowed = (e: unknown) => setErr(e instanceof Error ? e.message : "Something went wrong");
  useEffect(() => {
    apiPage<Invoice>("/api/invoices").then((p) => { setList(p.data); setNext(p.next); }).catch(notAllowed);
  }, []);
  useEffect(() => {
    if (id) api<Detail>(`/api/invoices/${id}`).then(setInv).catch(notAllowed);
    else setInv(null);
  }, [id]);
  // a role the route refuses (403) sees why, not a blank page; other errors show their message too
  if (err) return (
    <div>
      <h1>Invoices</h1>
      <p className="error">{err === "Not allowed for your role" ? "This page isn't available for your role." : err}</p>
    </div>
  );
  return (
    <div className="split">
      <div>
        <h1>Invoices</h1>
        <table>
          <tbody>
            {list.map((i) => (
              <tr key={i.id}>
                <td>
                  <Link to={`/invoices/${i.id}`}>#{i.number}</Link>
                </td>
                <td>{i.client}</td>
                <td>{day(i.issued_at)}</td>
                <td>{money(i.total_cents)}</td>
                <td>{i.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {next && <button className="btn" onClick={more} disabled={busy}>{busy ? "Loading…" : "Load more"}</button>}
      </div>
      {inv && (
        <div className="card invoice">
          <h2>Invoice #{inv.number}</h2>
          <p>
            {inv.client}
            <br />
            <span className="muted small">{inv.client_email}</span>
          </p>
          <table>
            <tbody>
              {inv.lines.map((l, k) => (
                <tr key={k}>
                  <td>{l.description}</td>
                  <td>× {l.qty}</td>
                  <td>{money(l.unit_cents * l.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="total">Total {money(inv.total_cents)}</p>
          <p className="muted small">Synthetic invoice · no payment is taken</p>
        </div>
      )}
    </div>
  );
}
