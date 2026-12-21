import { body, json, q, type Ctx } from "../../_lib/db";

export const onRequestPatch = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(
    ctx,
    "update services set name = coalesce($2, name), minutes = coalesce($3, minutes), price_cents = coalesce($4, price_cents) where id = $1 returning *",
    [ctx.params.id, b.name ?? null, b.minutes ?? null, b.priceCents ?? null],
  );
  return row ? json(row) : json({ error: "Not found" }, 404);
};
