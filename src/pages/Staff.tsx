import { useEffect, useState } from "react";
import { api } from "../lib/api";

type Staff = { id: string; name: string; title: string; color: string };
type Shift = { id: string; staff_id: string; weekday: number; starts: string; ends: string };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// 9. Staff and shifts
export default function StaffPage() {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [f, setF] = useState({ name: "", title: "Stylist" });
  const load = () => {
    api<Staff[]>("/api/staff").then(setStaff);
    api<Shift[]>("/api/shifts").then(setShifts);
  };
  useEffect(load, []);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const s = await api("/api/staff", { method: "POST", body: f });
    for (const weekday of [1, 2, 3, 4, 5]) await api("/api/shifts", { method: "POST", body: { staffId: s.id, weekday, starts: "09:00", ends: "17:00" } });
    setF({ name: "", title: "Stylist" });
    load();
  }
  async function remove(id: string) {
    if (confirm("Remove this staff member?")) {
      await api(`/api/staff/${id}`, { method: "DELETE" });
      load();
    }
  }
  async function dropShift(id: string) {
    await api(`/api/shifts/${id}`, { method: "DELETE" });
    load();
  }
  return (
    <div>
      <h1>Staff & shifts</h1>
      <form className="inline card" onSubmit={add}>
        <input placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input placeholder="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        <button className="btn">Add staff</button>
      </form>
      <div className="grid">
        {staff.map((s) => (
          <div className="card" key={s.id} style={{ borderTop: `4px solid ${s.color}` }}>
            <div className="row">
              <strong>{s.name}</strong>
              <button className="link" onClick={() => remove(s.id)}>
                Remove
              </button>
            </div>
            <div className="muted small">{s.title}</div>
            <ul className="shifts">
              {shifts
                .filter((x) => x.staff_id === s.id)
                .map((x) => (
                  <li key={x.id}>
                    {DAYS[x.weekday]} {x.starts}–{x.ends}{" "}
                    <button className="link" onClick={() => dropShift(x.id)}>
                      ×
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
