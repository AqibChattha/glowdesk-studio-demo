import { body, json, q, type Ctx } from "../../_lib/db";

export const onRequestPatch = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(ctx, "update staff set name = coalesce($2, name), title = coalesce($3, title), color = coalesce($4, color) where id = $1 returning *", [
    ctx.params.id, b.name ?? null, b.title ?? null, b.color ?? null,
  ]);
  return row ? json(row) : json({ error: "Not found" }, 404);
};

export const onRequestDelete = async (ctx: Ctx) => {
  // shifts go with the staff member (ON DELETE CASCADE); one who still has bookings is refused, not deleted with them
  const gone = await q(ctx, "delete from staff where id = $1 returning id", [ctx.params.id]).catch(() => null);
  if (gone === null) return json({ error: "This staff member still has bookings" }, 409);
  return gone.length ? json({ ok: true }) : json({ error: "Not found" }, 404);
};
