import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { setSession } from "../lib/session";

// 2. Login
export default function Login() {
  const nav = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      setSession(await api("/api/auth/login", { method: "POST", body: { email, password } }));
      nav("/calendar");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div className="login-wrap">
      <form className="login card" onSubmit={submit}>
        <div className="brand">
          Glow<span>desk</span>
        </div>
        <p className="muted small">Bookings for salons, barbers and nail studios</p>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn">Log in</button>
        <p className="small muted">
          New here? <Link to="/signup">Try the demo</Link>
        </p>
      </form>
    </div>
  );
}
