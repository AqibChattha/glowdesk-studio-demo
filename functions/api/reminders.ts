import { json, q, tenant, type Ctx } from "../_lib/db";

// Reminders are stubbed: nothing is sent
export const onRequestGet = async (ctx: Ctx) => {
  const rows = await q(
    ctx,
    `select r.id, r.channel, r.status, r.send_at, c.name as client, b.starts_at
     from reminders r join bookings b on b.id = r.booking_id join clients c on c.id = b.client_id
     where r.studio_id = $1 and r.send_at >= now() - interval '1 day' order by r.send_at limit 50`,
    [tenant(ctx)],
  );
  return json(rows);
};
