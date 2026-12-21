import { audit, body, json, q, type Ctx } from "../../_lib/db";

// Move, cancel or mark a no-show
export const onRequestPatch = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(
    ctx,
    "update bookings set starts_at = coalesce($2::timestamptz, starts_at), status = coalesce($3, status), staff_id = coalesce($4, staff_id) where id = $1 returning *",
    [ctx.params.id, b.startsAt ?? null, b.status ?? null, b.staffId ?? null],
  );
  if (!row) return json({ error: "Not found" }, 404);
  await audit(ctx, `booking.${b.status || "move"}`, row.id);
  return json(row);
};
