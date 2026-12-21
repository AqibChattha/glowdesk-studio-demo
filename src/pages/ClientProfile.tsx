import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, day, time } from "../lib/api";

type Profile = {
  id: string;
  name: string;
  email: string;
  phone: string;
  notes: string;
  bookings: { id: string; starts_at: string; status: string; service: string; staff: string }[];
};

// 7. Client profile
export default function ClientProfile() {
  const { id } = useParams();
  const [c, setC] = useState<Profile | null>(null);
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState("");
  const [reply, setReply] = useState("");
  const [draftError, setDraftError] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<Profile>(`/api/clients/${id}`)
      .then((p) => {
        setC(p);
        setNotes(p.notes);
      })
      .catch((e) => setError(e.message));
  }, [id]);

  async function save() {
    const p = await api(`/api/clients/${id}`, { method: "PATCH", body: { notes } });
    setC({ ...c!, notes: p.notes });
    setEditing(false);
  }
  async function draft() {
    // 503 (the demo AI isn't configured) and 429 (20 drafts a minute) are shown in the card, not thrown away
    setDraftError("");
    try {
      const r = await api("/api/draft-reply", { method: "POST", body: { clientId: id } });
      setReply(r.reply);
    } catch (e) {
      setReply("");
      setDraftError(e instanceof Error ? e.message : "Something went wrong");
    }
  }

  if (error) return <p className="error">{error}</p>;
  if (!c) return <p className="muted">Loading…</p>;
  return (
    <div>
      <h1>{c.name}</h1>
      <p className="muted">
        {c.email} · {c.phone}
      </p>
      <div className="card">
        <div className="row">
          <strong>Notes</strong>
          <button className="link" onClick={() => setEditing(!editing)}>
            {editing ? "Close" : "Edit"}
          </button>
        </div>
        {editing ? (
          <>
            <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
            <button className="btn ghost" onClick={save}>
              Save notes
            </button>
          </>
        ) : (
          <div className="notes">{c.notes}</div>
        )}
      </div>
      <div className="card">
        <div className="row">
          <strong>Reply to {c.name.split(" ")[0]}</strong>
          <button className="btn ghost" onClick={draft}>
            Draft reply
          </button>
        </div>
        {reply && <p className="reply">{reply}</p>}
        {draftError && <p className="error draft-error">{draftError}</p>}
      </div>
      <h2>Recent bookings</h2>
      <table>
        <tbody>
          {c.bookings.map((b) => (
            <tr key={b.id}>
              <td>
                {day(b.starts_at)} {time(b.starts_at)}
              </td>
              <td>{b.service}</td>
              <td>{b.staff}</td>
              <td>{b.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
