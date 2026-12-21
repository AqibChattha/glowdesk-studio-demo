// POST /api/auth/logout: revokes the session row and clears the cookie
import { json, type Ctx } from "../../_lib/db";
import { clearCookie, revoke } from "../../_lib/session";

export const onRequestPost = async (ctx: Ctx) => {
  await revoke(ctx, ctx.data.session!);
  ctx.data.setCookie = clearCookie();
  return json({ ok: true });
};
