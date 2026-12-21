// GET /api/me: the session's user and studio; nothing from the request picks either
import { json, q, type Ctx } from "../_lib/db";

export const onRequestGet = async (ctx: Ctx) => {
  const [me] = await q(ctx, "select u.id, u.name, u.email, u.role, s.id as studio_id, s.name as studio_name from users u join studios s on s.id = u.studio_id where u.id = $1", [ctx.data.session!.userId]);
  return me ? json(me) : json({ error: "Not found" }, 404);
};
