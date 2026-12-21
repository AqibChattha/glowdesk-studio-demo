import { useEffect, useState } from "react";
import { api, day, time } from "../lib/api";

type Reminder = { id: string; channel: string; status: string; send_at: string; client: string; starts_at: string };

// 11. Reminders (stubbed: nothing is sent)
export default function Reminders() {
  const [list, setList] = useState<Reminder[]>([]);
  const [err, setErr] = useState("");
  const notAllowed = (e: unknown) => setErr(e instanceof Error ? e.message : "Something went wrong");
  useEffect(() => {
    api<Reminder[]>("/api/reminders").then(setList).catch(notAllowed);
  }, []);
  // a role the route refuses (403) sees why, not a blank page; other errors show their message too
  if (err) return (
    <div>
      <h1>Reminders</h1>
      <p className="error">{err === "Not allowed for your role" ? "This page isn't available for your role." : err}</p>
    </div>
  );
  return (
    <div>
      <h1>Reminders</h1>
      <p className="muted small">Reminders go out a day before each booking. In this sample nothing is sent.</p>
      <table>
        <thead>
          <tr>
            <th>Send</th>
            <th>Client</th>
            <th>Booking</th>
            <th>Channel</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.id}>
              <td>
                {day(r.send_at)} {time(r.send_at)}
              </td>
              <td>{r.client}</td>
              <td>
                {day(r.starts_at)} {time(r.starts_at)}
              </td>
              <td>{r.channel}</td>
              <td>{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
