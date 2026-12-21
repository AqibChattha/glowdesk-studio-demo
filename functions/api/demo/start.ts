// POST /api/demo/start (ADR-007): the only way in for visitors. A new sandbox studio cloned from the template, with a
// generated .test login and a generated password shown once; it expires in 24 h. Limits live in create_sandbox_studio, under
// one advisory lock: ≤ 50 live sandboxes, ≤ 3 per IP hash per hour (no raw IP is stored).
import { asTenant, definer, event, json, type Ctx } from "../../_lib/db";
import { hashPassword } from "../../_lib/password";
import { create, ipHash } from "../../_lib/session";

export const onRequestPost = async (ctx: Ctx) => {
  // 0011 (ADR-011): the lazy purge, throttled in the DB: at most once per 5-minute window (two calls either side of a window edge can
  // both purge, so at most twice in any 5-minute span; harmless). A purge failure never blocks the visitor (expired sandboxes
  // don't count towards the 50-live cap), but it is NOT silent: one error event "PurgeError <SQLSTATE>" goes to
  // app.events (the operator view shows it) and the console. A broken purge would otherwise let sandboxes and events pile up unseen.
  try { await definer(ctx, "select purge_expired() as n"); }
  catch (e) {
    const code = String((e as { code?: unknown })?.code ?? "");
    console.error("purge_expired failed", code || "no code");
    await event(ctx, "error", "/api/demo/start", `PurgeError${/^[0-9A-Z]{5}$/.test(code) ? " " + code : ""}`);
  }
  const password = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const { salt, hash } = await hashPassword(password);
  const [r] = await definer(ctx, "select studio_id, user_id, login from create_sandbox_studio($1, $2, $3)", [await ipHash(ctx), salt, hash]);
  if (!r || !r.studio_id) return json({ error: "The demo is busy. Try again in a little while." }, 429);
  const { session, cookie } = await create(ctx, r.studio_id, r.user_id, "owner");
  ctx.data.setCookie = cookie;
  const [[s]] = await asTenant(ctx, session.studioId, [["select name from studios where id = $1", [session.studioId]]]);
  return json({ user: { id: r.user_id, name: "Demo owner", email: r.login, role: "owner" }, studioId: r.studio_id, studioName: s?.name || "", login: r.login, password }, 201);
};
