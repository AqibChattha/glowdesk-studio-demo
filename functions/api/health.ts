// GET /api/health: a database round-trip, the app version and the build hash.
import { neon } from "@neondatabase/serverless";
import type { Env } from "../_lib/db";

export const onRequestGet: PagesFunction<Env & { GD_PROBE?: string }> = async ({ env }) => {
  const t = Date.now();
  // env_probe: whether the launcher's non-secret probe variable reached the Function (a boolean, never the value)
  const env_probe = typeof env.GD_PROBE === "string" && env.GD_PROBE.length > 0;
  try {
    const sql = neon(env.DATABASE_URL);
    await sql`select 1`;
    return Response.json({ ok: true, db_ms: Date.now() - t, version: "0.1.0", build: env.BUILD || "unknown", env_probe });
  } catch {
    return Response.json({ ok: false, env_probe }, { status: 503 });
  }
};
