import { audit, body, json, q, tenant, type Ctx } from "../../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const rows = await q(ctx, "select id, name, title, color from staff where studio_id = $1 order by name", [tenant(ctx)]);
  return json(rows);
};

export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(ctx, "insert into staff (studio_id, name, title, color) values ($1, $2, $3, $4) returning *", [
    tenant(ctx), b.name, b.title || "Stylist", b.color || "#E2601F",
  ]);
  await audit(ctx, "staff.create", row.name);
  return json(row, 201);
};
