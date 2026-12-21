import { body, json, q, tenant, type Ctx } from "../../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const rows = await q(ctx, "select id, name, minutes, price_cents from services where studio_id = $1 order by name", [tenant(ctx)]);
  return json(rows);
};

export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(ctx, "insert into services (studio_id, name, minutes, price_cents) values ($1, $2, $3, $4) returning *", [
    tenant(ctx), b.name, b.minutes || 30, b.priceCents || 0,
  ]);
  return json(row, 201);
};
