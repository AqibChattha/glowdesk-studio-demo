import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import { setSession } from "../lib/session";

// 1. Try the demo (D6): your own sandbox studio, cloned from a sample, for 24 hours. No email or password of yours is asked for:
// the login is generated (.test) and its password is shown once, here.
export default function Signup() {
  const nav = useNavigate();
  const [made, setMade] = useState<{ login: string; password: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function start() {
    setError("");
    setBusy(true);
    try {
      const r = await api("/api/demo/start", { method: "POST", body: {} });
      setSession({ user: r.user, studioId: r.studioId, studioName: r.studioName });
      setMade({ login: r.login, password: r.password });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-wrap">
      <div className="login card">
        <div className="brand">
          Glow<span>desk</span>
        </div>
        <h2>Try the demo</h2>
        <p className="muted small">Your own sample studio for 24 hours. Sample app · don't enter real data.</p>
        {made ? (
          <>
            <p className="small">
              Your login, shown once: <strong>{made.login}</strong> · password <strong>{made.password}</strong>
            </p>
            <button className="btn" onClick={() => nav("/onboarding")}>
              Open my studio
            </button>
          </>
        ) : (
          <button className="btn" onClick={start} disabled={busy}>
            {busy ? "Making your studio…" : "Start the demo"}
          </button>
        )}
        {error && <p className="error">{error}</p>}
        <p className="small muted">
          Have a login? <Link to="/login">Log in</Link>
        </p>
      </div>
    </div>
  );
}
