import { body, json, q, tenant, type Ctx } from "../../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const rows = await q(
    ctx,
    "select id, staff_id, weekday, to_char(starts, 'HH24:MI') as starts, to_char(ends, 'HH24:MI') as ends from shifts where studio_id = $1 order by weekday, starts",
    [tenant(ctx)],
  );
  return json(rows);
};

export const onRequestPost = async (ctx: Ctx) => {
  const b = await body(ctx.request);
  const [row] = await q(ctx, "insert into shifts (studio_id, staff_id, weekday, starts, ends) values ($1, $2, $3, $4, $5) returning id", [
    tenant(ctx), b.staffId, b.weekday, b.starts, b.ends,
  ]);
  return json(row, 201);
};
