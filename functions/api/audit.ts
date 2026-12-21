import { json, q, tenant, type Ctx } from "../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const rows = await q(
    ctx,
    "select a.id, a.action, a.target, a.at, u.email as who from audit_log a left join users u on u.id = a.user_id where a.studio_id = $1 order by a.at desc limit 100",
    [tenant(ctx)],
  );
  return json(rows);
};
