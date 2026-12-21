import { audit, body, json, q, tenant, type Ctx } from "../../_lib/db";

// The calendar: bookings in a date range, each with its client, service and staff member.
// F5: ONE query for the range, joined to clients, services and staff (was 1 list + 1 per booking); bookings_studio
// (studio_id, starts_at) serves the range. A range is at most 62 days (a month view with margins), so a request can't pull a year.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const onRequestGet = async (ctx: Ctx) => {
  const u = new URL(ctx.request.url).searchParams;
  const from = u.get("from") || new Date().toISOString().slice(0, 10);
  const to = u.get("to") || from;
  const staff = u.get("staff");
  if (!DAY.test(from) || !DAY.test(to)) return json({ error: "Check the dates" }, 400);
  const span = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (!(span >= 0 && span <= 62)) return json({ error: "A range is 0 to 62 days" }, 400);
  const rows = await q(
    ctx,
    `select b.id, b.starts_at, b.status, b.client_id, b.staff_id, b.service_id, c.name as client, s.name as service, s.minutes, st.name as staff, st.color
     from bookings b join clients c on c.id = b.client_id join services s on s.id = b.service_id join staff st on st.id = b.staff_id
     where b.studio_id = $1 and b.starts_at >= $2::date and b.starts_at < $3::date + 1 ${staff ? "and b.staff_id = $4" : ""}
     order by b.starts_at, b.id`,
    staff ? [tenant(ctx), from, to, staff] : [tenant(ctx), from, to],
  );
  return json(rows);
};

export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  // the booking and its reminder in one statement (both or neither). A client, staff member or service of another studio
  // fails the composite foreign key (studio_id, id): the tenant is the session's, so B's ids can't be used from A.
  const [row] = await q(
    ctx,
    `with b as (insert into bookings (studio_id, client_id, staff_id, service_id, starts_at) values ($1, $2, $3, $4, $5) returning *),
          r as (insert into reminders (studio_id, booking_id, send_at) select studio_id, id, starts_at - interval '1 day' from b)
     select * from b`,
    [tenant(ctx), b.clientId, b.staffId, b.serviceId, b.startsAt],
  ).catch((e) => { if (e?.code === "GD001") throw e; return []; }); // the sandbox cap stays a 422 (middleware)
  if (!row) return json({ error: "Check the client, staff member, service and time" }, 400);
  await audit(ctx, "booking.create", row.id);
  return json(row, 201);
};
