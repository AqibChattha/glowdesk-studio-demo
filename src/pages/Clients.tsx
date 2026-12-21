import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, apiPage } from "../lib/api";

type Client = { id: string; name: string; email: string; phone: string };

// 6. Clients
export default function Clients() {
  const [list, setList] = useState<Client[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const gen = useRef(0); // a response for an older search (or an older first page) is dropped, never appended
  const [search, setSearch] = useState("");
  const [f, setF] = useState({ name: "", email: "", phone: "" });
  const path = () => `/api/clients?q=${encodeURIComponent(search)}`;
  const load = () => {
    const g = ++gen.current;
    setBusy(false);
    return apiPage<Client>(path()).then((p) => { if (g === gen.current) { setList(p.data); setNext(p.next); setErr(""); } }).catch((e) => { if (g === gen.current) setErr(e.message); });
  };
  const more = () => {
    if (busy || !next) return; // one "Load more" in flight at a time
    const g = gen.current;
    setBusy(true);
    apiPage<Client>(path(), next)
      .then((p) => { if (g === gen.current) { setList((l) => [...l, ...p.data]); setNext(p.next); } })
      .catch((e) => { if (g === gen.current) setErr(e.message); })
      .finally(() => { if (g === gen.current) setBusy(false); });
  };
  useEffect(() => {
    load();
  }, [search]);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    await api("/api/clients", { method: "POST", body: f });
    setF({ name: "", email: "", phone: "" });
    load();
  }
  return (
    <div>
      <div className="head">
        <h1>Clients</h1>
        <input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <form className="inline card" onSubmit={add}>
        <input placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input placeholder="Email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <input placeholder="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <button className="btn">Add client</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Phone</th>
          </tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.id}>
              <td>
                <Link to={`/clients/${c.id}`}>{c.name}</Link>
              </td>
              <td>{c.email}</td>
              <td>{c.phone}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {err && <p className="error">{err}</p>}
      {next && <button className="btn" onClick={more} disabled={busy}>{busy ? "Loading…" : "Load more"}</button>}
    </div>
  );
}
