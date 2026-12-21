import { useEffect, useState } from "react";
import { api, money } from "../lib/api";

type Service = { id: string; name: string; minutes: number; price_cents: number };

// 8. Services
export default function Services() {
  const [list, setList] = useState<Service[]>([]);
  const [f, setF] = useState({ name: "", minutes: "30", price: "" });
  const load = () => api<Service[]>("/api/services").then(setList);
  useEffect(() => {
    load();
  }, []);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    await api("/api/services", { method: "POST", body: { name: f.name, minutes: Number(f.minutes), priceCents: Math.round(Number(f.price) * 100) } });
    setF({ name: "", minutes: "30", price: "" });
    load();
  }
  async function rename(s: Service) {
    const name = prompt("Service name", s.name);
    if (name) {
      await api(`/api/services/${s.id}`, { method: "PATCH", body: { name } });
      load();
    }
  }
  return (
    <div>
      <h1>Services</h1>
      <form className="inline card" onSubmit={add}>
        <input placeholder="Service" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input placeholder="Minutes" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} />
        <input placeholder="Price ($)" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        <button className="btn">Add service</button>
      </form>
      <table>
        <tbody>
          {list.map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td>
              <td>{s.minutes} min</td>
              <td>{money(s.price_cents)}</td>
              <td>
                <button className="link" onClick={() => rename(s)}>
                  Rename
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
