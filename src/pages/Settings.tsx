import { getSession } from "../lib/session";

// 14. Settings
export default function Settings() {
  const s = getSession();
  return (
    <div className="card narrow">
      <h1>Settings</h1>
      <p>
        <strong>Studio</strong>
        <br />
        {s?.studioName}
      </p>
      <p>
        <strong>You</strong>
        <br />
        {s?.user.name} · {s?.user.email} · {s?.user.role.replace("_", " ")}
      </p>
      <p className="muted small">Booking hours, reminders and payments are fixed in this sample.</p>
    </div>
  );
}
