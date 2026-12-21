import { json, q, type Ctx } from "../../_lib/db";

export const onRequestDelete = async (ctx: Ctx) => {
  const gone = await q(ctx, "delete from shifts where id = $1 returning id", [ctx.params.id]);
  return gone.length ? json({ ok: true }) : json({ error: "Not found" }, 404); // another studio's shift is invisible (RLS): 404
};
