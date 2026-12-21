import { neon } from "@neondatabase/serverless";
import { API_TENANT_GUARD } from "./guard";

export type Env = {
  DATABASE_URL: string; // gd_app on the rescue branch (never a VITE_ value)
  SESSION_SECRET?: string; // HMAC key for the session cookie; a Pages secret
  RATE_SALT?: string; // salt for the IP hash (ADR-007); a Pages secret, rotated daily
  BUILD?: string;
  AI_KEY?: string; // server-only (the fake demo key); the admin token is gone
  READONLY?: string;
  PROBE_KEY_SHA256?: string; // X-Query-Count only for a request whose x-probe-key hashes to this (a Pages secret: the hash only)
  DRILL_ENABLED?: string; // "1" routes /api/ops/drill, and only on a loopback host (local runs); unset in every deployment
};
export type Role = "owner" | "staff" | "front_desk";
export type Session = { id: string; studioId: string; userId: string; role: Role };
export type Data = { queries?: number; session?: Session; setCookie?: string };
export type Ctx = EventContext<Env, string, Data>;

// the schema comes only from migrations/ (scripts/migrate.mjs). The app's role (gd_app) has no DDL right at all.
//
// every tenant query runs in a transaction whose first statement sets app.studio_id, transaction-local, to
// the studio of the SERVER-SIDE SESSION. Nothing from the request (query string, body) ever chooses the tenant. Without a
// session there is no tenant, and RLS returns nothing and refuses every write (fail closed). The serverless HTTP driver's
// transaction([...]) carries the setting and the statements together (measured: 100 interleaved requests, 0 foreign rows).
// the guard-off TEST build only (guard.ts): every API tenant filter "[alias.]studio_id = $1" becomes always true, keeping $1 used
const unguard = (text: string) => text.replace(/\b(?:[a-z_]+\.)?studio_id = \$1\b/g, "$$1::uuid = $$1::uuid");
const run = async (ctx: Ctx, studioId: string, stmts: [string, unknown[]][]) => {
  ctx.data.queries = (ctx.data.queries || 0) + stmts.length;
  const sql = neon(ctx.env.DATABASE_URL);
  const out = await sql.transaction([
    sql.query("select set_config('app.studio_id', $1, true)", [studioId]),
    ...stmts.map(([text, params]) => sql.query(API_TENANT_GUARD ? text : unguard(text), params)),
  ]);
  return out.slice(1) as Record<string, any>[][];
};

export function tenant(ctx: Ctx): string {
  const s = ctx.data.session;
  if (!s) throw new Error("no session"); // the middleware answers 401 before a route runs; this is the backstop
  return s.studioId;
}

// one statement as the session's tenant
export async function q<T = Record<string, any>>(ctx: Ctx, text: string, params: unknown[] = []): Promise<T[]> {
  return (await run(ctx, tenant(ctx), [[text, params]]))[0] as T[];
}

// several statements in ONE transaction as the session's tenant (all or nothing)
export async function tx(ctx: Ctx, stmts: [string, unknown[]][]): Promise<Record<string, any>[][]> {
  return run(ctx, tenant(ctx), stmts);
}

// as a given tenant: only for login and the demo start, which create the session they then use
export async function asTenant(ctx: Ctx, studioId: string, stmts: [string, unknown[]][]): Promise<Record<string, any>[][]> {
  return run(ctx, studioId, stmts);
}

// with NO tenant: only the SECURITY DEFINER functions (auth_lookup, auth_lookup_seed, session_load, rate_hit,
// create_sandbox_studio, purge_expired). Any table read here sees nothing: app.studio_id is ''.
export async function definer<T = Record<string, any>>(ctx: Ctx, text: string, params: unknown[] = []): Promise<T[]> {
  return (await run(ctx, "", [[text, params]]))[0] as T[];
}

// F9: one row in app.events as gd_app, for the session's studio or none (the events_write policy allows only those). Never
// throws, never counted in X-Query-Count (a failed request's write is not part of the route's budget). msg: no PII, no IP.
export async function event(ctx: Ctx, level: "info" | "warn" | "error", route: string, msg: string) {
  try {
    const sql = neon(ctx.env.DATABASE_URL);
    const sid = ctx.data.session?.studioId || "";
    await sql.transaction([
      sql.query("select set_config('app.studio_id', $1, true)", [sid]),
      sql.query("insert into events (level, route, studio_id, msg) values ($1, $2, nullif($3, '')::uuid, $4)", [level, route.slice(0, 120), sid, msg.slice(0, 500)]),
    ]);
  } catch {}
}

export const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function body<T = Record<string, any>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
}

// the audit trail: the actor is always the session's user, never a body field
export async function audit(ctx: Ctx, action: string, target: string) {
  try {
    await q(ctx, "insert into audit_log (studio_id, user_id, action, target) values ($1, $2, $3, $4)", [tenant(ctx), ctx.data.session!.userId, action, target.slice(0, 200)]);
  } catch {}
}
