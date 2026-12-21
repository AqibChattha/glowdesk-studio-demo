import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";

// 3. Onboarding: a first service, staff member and client
export default function Onboarding() {
  const nav = useNavigate();
  const [f, setF] = useState({ service: "Cut & blow-dry", minutes: "60", price: "55", staff: "", client: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/services", { method: "POST", body: { name: f.service, minutes: Number(f.minutes), priceCents: Math.round(Number(f.price) * 100) } });
      await api("/api/staff", { method: "POST", body: { name: f.staff } });
      if (f.client) await api("/api/clients", { method: "POST", body: { name: f.client } });
      nav("/calendar");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="login-wrap">
      <form className="login card" onSubmit={submit}>
        <h2>Set up your studio</h2>
        <label>
          First service
          <input value={f.service} onChange={set("service")} required />
        </label>
        <div className="row">
          <label>
            Minutes
            <input value={f.minutes} onChange={set("minutes")} inputMode="numeric" />
          </label>
          <label>
            Price ($)
            <input value={f.price} onChange={set("price")} inputMode="decimal" />
          </label>
        </div>
        <label>
          A staff member
          <input value={f.staff} onChange={set("staff")} required />
        </label>
        <label>
          A first client (optional)
          <input value={f.client} onChange={set("client")} />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn" disabled={busy}>
          {busy ? "Setting up…" : "Go to my calendar"}
        </button>
      </form>
    </div>
  );
}
