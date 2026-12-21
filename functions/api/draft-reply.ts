import { body, definer, json, q, type Ctx } from "../_lib/db";
import { userRateKey } from "../_lib/session";

// Drafts a reply to a client. The "model" is offline: a template, no network call.
// F3: the demo AI key lives on the server only (env AI_KEY, the planted fake sk-demo-…-NOT-A-REAL-KEY); the browser never sees it.
export const onRequestPost = async (ctx: Ctx) => {
  if (!(ctx.env.AI_KEY || "").startsWith("sk-demo-")) return json({ error: "The demo AI is not configured" }, 503);
  // F8, ADR-007: at most 20 drafts a minute per user
  const [{ ok }] = await definer<{ ok: boolean }>(ctx, "select rate_hit($1, 20) as ok", [await userRateKey(ctx, "draft", ctx.data.session!.userId)]);
  if (!ok) return json({ error: "Too many drafts. Wait a minute." }, 429);
  const b = await body(ctx.request);
  const [c] = await q(ctx, "select name from clients where id = $1", [b.clientId]).catch(() => []);
  if (!c) return json({ error: "Not found" }, 404); // the UI always sends its own client; another studio's is invisible (RLS)
  const first = c.name.split(" ")[0];
  return json({ reply: `Hi ${first}, thanks for your message! We'd be happy to help. See you soon.` });
};
