import { json, q, tenant, type Ctx } from "../../_lib/db";

// Reports per staff member over the last 30 days: revenue, utilisation, no-shows.
// F5: ONE aggregate (group by staff), was 1 staff query + 1 per staff member. LEFT JOINs keep a staff member with no bookings
// (all zeros), as before; the same filters and sums as before, per staff member, ordered by name. b.studio_id = st.studio_id is
// always true (composite FK (studio_id, staff_id)); it lets bookings_studio (studio_id, starts_at) serve the 30-day range.
export const onRequestGet = async (ctx: Ctx) => {
  const kind = String(ctx.params.kind);
  if (!["revenue", "utilisation", "no-shows"].includes(kind)) return json({ error: "Unknown report" }, 404);
  const rows = await q(
    ctx,
    `select st.name as staff, count(b.id)::int as bookings,
            coalesce(sum(sv.price_cents) filter (where b.status <> 'cancelled' and b.status <> 'no-show'), 0)::int as revenue_cents,
            coalesce(sum(sv.minutes) filter (where b.status <> 'cancelled'), 0)::int as minutes,
            count(b.id) filter (where b.status = 'no-show')::int as no_shows
     from staff st
     left join bookings b on b.studio_id = st.studio_id and b.staff_id = st.id and b.starts_at >= now() - interval '30 days' and b.starts_at < now()
     left join services sv on sv.id = b.service_id
     where st.studio_id = $1
     group by st.id, st.name order by st.name, st.id`,
    [tenant(ctx)],
  );
  return json({ kind, rows });
};
