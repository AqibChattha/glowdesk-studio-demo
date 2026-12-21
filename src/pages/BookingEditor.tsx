import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, apiPage, day, time } from "../lib/api";

type Opt = { id: string; name: string };

// 5. Booking editor: new booking, or move / cancel / no-show / invoice an existing one
export default function BookingEditor() {
  const { id } = useParams();
  const existing = useLocation().state as { id: string; starts_at: string; status: string; client: string; client_id: string; service: string; staff: string } | null;
  const nav = useNavigate();
  const [clients, setClients] = useState<Opt[]>([]);
  const [staff, setStaff] = useState<Opt[]>([]);
  const [services, setServices] = useState<Opt[]>([]);
  const [f, setF] = useState({ clientId: "", staffId: "", serviceId: "", date: new Date().toISOString().slice(0, 10), time: "10:00" });
  const [error, setError] = useState("");

  // the client picker SEARCHES (GET /api/clients?q=, a name/email prefix, one 50-row page), debounced, instead
  // of loading one page of the whole list. The chosen client (and an existing booking's client) always stays an option, so the
  // required select never loses its value when the search changes. A reply for an older search is dropped.
  const [search, setSearch] = useState("");
  const [more, setMore] = useState(false);
  const pinned = useRef<Opt[]>(existing?.client_id ? [{ id: existing.client_id, name: existing.client }] : []);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(() => {
      apiPage<Opt>(`/api/clients?q=${encodeURIComponent(search.trim())}`)
        .then((p) => { if (n === seq.current) { setClients(p.data); setMore(!!p.next); } })
        .catch((e) => { if (n === seq.current) setError(e.message); });
    }, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search]);
  const chosen = [...pinned.current, ...clients.filter((c) => c.id === f.clientId)];
  const options = [...chosen.filter((c, i) => chosen.findIndex((x) => x.id === c.id) === i && !clients.some((x) => x.id === c.id)), ...clients];
  const pick = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const c = options.find((x) => x.id === e.target.value);
    if (c && !pinned.current.some((x) => x.id === c.id)) pinned.current = [...pinned.current, c];
    setF({ ...f, clientId: e.target.value });
  };

  useEffect(() => {
    api<Opt[]>("/api/staff").then(setStaff);
    api<Opt[]>("/api/services").then(setServices);
  }, []);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function create(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/bookings", { method: "POST", body: { clientId: f.clientId, staffId: f.staffId, serviceId: f.serviceId, startsAt: `${f.date}T${f.time}:00Z` } });
      nav("/calendar");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function update(body: Record<string, unknown>) {
    try {
      await api(`/api/bookings/${id}`, { method: "PATCH", body });
      nav("/calendar");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function invoice() {
    try {
      const inv = await api("/api/invoices", { method: "POST", body: { bookingId: id } });
      nav(`/invoices/${inv.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (id && existing) {
    return (
      <div className="card narrow">
        <h1>{existing.client}</h1>
        <p>
          {day(existing.starts_at)} at {time(existing.starts_at)} · {existing.service} with {existing.staff}
        </p>
        <p className="muted small">Status: {existing.status}</p>
        <label>
          Move to
          <input type="datetime-local" onChange={(e) => setF({ ...f, date: e.target.value })} />
        </label>
        <div className="actions">
          <button className="btn" onClick={() => update({ startsAt: `${f.date}:00Z` })}>
            Move
          </button>
          <button className="btn ghost" onClick={() => update({ status: "cancelled" })}>
            Cancel
          </button>
          <button className="btn ghost" onClick={() => update({ status: "no-show" })}>
            No-show
          </button>
          <button className="btn ghost" onClick={invoice}>
            Invoice
          </button>
          <Link className="btn ghost" to={`/clients/${existing.client_id}`}>
            Open client
          </Link>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <form className="card narrow" onSubmit={create}>
      <h1>New booking</h1>
      <label>
        Client
        <input type="search" placeholder="Search clients by name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search clients" />
        <select value={f.clientId} onChange={pick} required>
          <option value="">{options.length ? "Choose…" : "No client matches"}</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {more && <span className="muted small">Showing the first 50 matches: type more of the name or email to narrow it.</span>}
      </label>
      <label>
        Service
        <select value={f.serviceId} onChange={set("serviceId")} required>
          <option value="">Choose…</option>
          {services.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        With
        <select value={f.staffId} onChange={set("staffId")} required>
          <option value="">Choose…</option>
          {staff.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <label>
          Date
          <input type="date" value={f.date} onChange={set("date")} required />
        </label>
        <label>
          Time
          <input type="time" value={f.time} onChange={set("time")} required />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <button className="btn">Book</button>
    </form>
  );
}
