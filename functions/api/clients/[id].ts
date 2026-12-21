import { body, json, q, type Ctx } from "../../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const [client] = await q(ctx, "select * from clients where id = $1", [ctx.params.id]).catch(() => []);
  if (!client) return json({ error: "Not found" }, 404);
  if (ctx.data.session!.role === "front_desk") client.notes = ""; // the role table: notes are read by owner and staff only
  const bookings = await q(
    ctx,
    "select b.id, b.starts_at, b.status, s.name as service, st.name as staff from bookings b join services s on s.id = b.service_id join staff st on st.id = b.staff_id where b.client_id = $1 order by b.starts_at desc limit 20",
    [ctx.params.id],
  );
  return json({ ...client, bookings });
};

export const onRequestPatch = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(
    ctx,
    "update clients set name = coalesce($2, name), email = coalesce($3, email), phone = coalesce($4, phone), notes = coalesce($5, notes) where id = $1 returning *",
    [ctx.params.id, b.name ?? null, b.email ?? null, b.phone ?? null, b.notes ?? null],
  );
  return row ? json(row) : json({ error: "Not found" }, 404);
};
