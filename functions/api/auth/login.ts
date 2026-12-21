// POST /api/auth/login. Visitors' sandbox users log in through auth_lookup; seed (probe) users only with the
// x-probe-key header, through auth_lookup_seed, which compares the key's SHA-256 in the database.
// Every attempt counts against the caller's salted IP hash: more than 10 in a minute → 429 (ADR-007).
import { asTenant, body, definer, json, type Ctx } from "../../_lib/db";
import { hashPassword, verifyPassword } from "../../_lib/password";
import { create, ipHash } from "../../_lib/session";

let dummy: { salt: string; hash: string } | null = null; // an unknown email costs the same PBKDF2 work as a wrong password

export const onRequestPost = async (ctx: Ctx) => {
  const [{ ok }] = await definer<{ ok: boolean }>(ctx, "select rate_hit($1, 10) as ok", [await ipHash(ctx)]);
  if (!ok) return json({ error: "Too many attempts. Wait a minute." }, 429);
  const b = await body<{ email?: unknown; password?: unknown }>(ctx.request);
  const email = typeof b.email === "string" ? b.email.trim().slice(0, 254) : "";
  const password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
  const key = ctx.request.headers.get("x-probe-key");
  let u: Record<string, any> | undefined;
  if (email.includes("@")) {
    [u] = key
      ? await definer(ctx, "select user_id, studio_id, role, pw_salt, pw_hash from auth_lookup_seed($1, $2)", [email, key.slice(0, 256)]).catch(() => [])
      : await definer(ctx, "select user_id, studio_id, role, pw_salt, pw_hash from auth_lookup($1)", [email]);
  }
  if (!u) { dummy ??= await hashPassword("not-a-password"); await verifyPassword(password, dummy.salt, dummy.hash); }
  if (!u || !(await verifyPassword(password, u.pw_salt, u.pw_hash))) return json({ error: "Wrong email or password" }, 401);
  const { session, cookie } = await create(ctx, u.studio_id, u.user_id, u.role);
  ctx.data.setCookie = cookie;
  const [[me]] = await asTenant(ctx, session.studioId, [
    ["select u.id, u.name, u.email, u.role, s.name as studio_name from users u join studios s on s.id = u.studio_id where u.id = $1", [session.userId]],
  ]);
  return json({ user: { id: me.id, name: me.name, email: me.email, role: me.role }, studioId: session.studioId, studioName: me.studio_name });
};
