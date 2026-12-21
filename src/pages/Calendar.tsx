import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, time } from "../lib/api";

type Booking = { id: string; starts_at: string; status: string; client: string; client_id: string; service: string; minutes: number; staff: string; color: string };

const DAY = 86400000;
const mondayOf = (d: Date) => {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY);
};

// 4. Calendar: the week view
export default function Calendar() {
  const nav = useNavigate();
  const [monday, setMonday] = useState(() => mondayOf(new Date()));
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const from = monday.toISOString().slice(0, 10);
  const to = new Date(monday.getTime() + 6 * DAY).toISOString().slice(0, 10);
  const weekLabel: string = monday.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

  useEffect(() => {
    setLoading(true);
    api<Booking[]>(`/api/bookings?from=${from}&to=${to}`)
      .then(setBookings)
      .catch(() => setBookings([]))
      .finally(() => setLoading(false));
  }, [from, to]);

  const days = Array.from({ length: 6 }, (_, i) => new Date(monday.getTime() + i * DAY));
  return (
    <div>
      <div className="head">
        <h1>Week of {weekLabel}</h1>
        <div className="actions">
          <button className="btn ghost" onClick={() => setMonday(new Date(monday.getTime() - 7 * DAY))}>
            ← Prev
          </button>
          <button className="btn ghost" onClick={() => setMonday(mondayOf(new Date()))}>
            Today
          </button>
          <button className="btn ghost" onClick={() => setMonday(new Date(monday.getTime() + 7 * DAY))}>
            Next →
          </button>
          <Link className="btn" to="/bookings/new">
            New booking
          </Link>
        </div>
      </div>
      {loading ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="week">
          {days.map((d) => {
            const key = d.toISOString().slice(0, 10);
            const list = bookings.filter((b) => b.starts_at.slice(0, 10) === key);
            return (
              <div className="daycol" key={key}>
                <div className="dayhead">{d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" })}</div>
                {list.map((b) => (
                  <button
                    key={b.id}
                    className={`slot ${b.status}`}
                    style={{ borderLeftColor: b.color }}
                    onClick={() => nav(`/bookings/${b.id}`, { state: b })}
                  >
                    <span className="time">{time(b.starts_at)}</span> {b.client}
                    <span className="small muted">
                      {b.service} · {b.staff}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
