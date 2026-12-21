// Every response carries X-Glowdesk-Build: the git short hash this build came from, errors included.
// Rescue, for every /api/ request, in this order:
//   1. READONLY (the read-only switch);
//   2. CSRF: a mutating request needs Content-Type: application/json AND an Origin equal to this host;
//   3. the route table: a route not listed answers 404; a public route runs without a session;
//   4. the session: the signed cookie → session_load (definer) → else 401. Idle time is written back at most every 5 min;
//      a session older than an hour since its last rotation is rotated (new id, old row revoked, same absolute expiry);
//   5. the role (the role table): not allowed → 403.
// The tenant every query then uses comes only from that session (functions/_lib/db.ts).
// F9, ADR-008: one JSON log line per /api/ request (route template, method, status, ms, studio_id, queries; no IP, no PII),
// a 500 is written to app.events as gd_app (the error's name and SQLSTATE only: a database message can carry row values), and no
// path with an "ops" segment is ever answered (404): the operator view runs only locally (a local tool, outside this repository).
import { asTenant, event, type Data, type Env, type Role } from "./_lib/db";
import { SECURITY_HEADERS } from "./_lib/headers";
import { drillOn, opsLike, routeOf } from "./_lib/ops";
import { cookieId, create, load } from "./_lib/session";
import { fileLike, missingFile } from "./_lib/static";

const O: Role = "owner", S: Role = "staff", F: Role = "front_desk";
const ALL = [O, S, F];
type Rule = { path: RegExp; method: string; who: Role[] | "public" };
// The role table. Notes on a client are read by O and S only: the clients routes drop them for F.
const ROUTES: Rule[] = [
  { path: /^\/api\/health$/, method: "GET", who: "public" },
  { path: /^\/api\/auth\/login$/, method: "POST", who: "public" },
  { path: /^\/api\/demo\/start$/, method: "POST", who: "public" },
  { path: /^\/api\/auth\/logout$/, method: "POST", who: ALL },
  { path: /^\/api\/me$/, method: "GET", who: ALL },
  { path: /^\/api\/staff$/, method: "GET", who: ALL },                 // no GET /api/staff/:id handler exists: not routed
  { path: /^\/api\/staff$/, method: "POST", who: [O] },
  { path: /^\/api\/staff\/[^/]+$/, method: "PATCH", who: [O] },
  { path: /^\/api\/staff\/[^/]+$/, method: "DELETE", who: [O] },
  { path: /^\/api\/shifts$/, method: "GET", who: ALL },
  { path: /^\/api\/shifts$/, method: "POST", who: [O] },
  { path: /^\/api\/shifts\/[^/]+$/, method: "DELETE", who: [O] },
  { path: /^\/api\/services$/, method: "GET", who: ALL },              // no GET /api/services/:id handler exists: not routed
  { path: /^\/api\/services$/, method: "POST", who: [O] },
  { path: /^\/api\/services\/[^/]+$/, method: "PATCH", who: [O] },
  { path: /^\/api\/clients(\/[^/]+)?$/, method: "GET", who: ALL },
  { path: /^\/api\/clients$/, method: "POST", who: ALL },
  { path: /^\/api\/clients\/[^/]+$/, method: "PATCH", who: ALL },
  { path: /^\/api\/bookings$/, method: "GET", who: ALL },
  { path: /^\/api\/bookings$/, method: "POST", who: ALL },
  { path: /^\/api\/bookings\/[^/]+$/, method: "PATCH", who: ALL },
  { path: /^\/api\/invoices(\/[^/]+)?$/, method: "GET", who: [O, F] },
  { path: /^\/api\/invoices$/, method: "POST", who: [O, F] },
  { path: /^\/api\/reminders$/, method: "GET", who: [O, F] },
  { path: /^\/api\/reports\/[^/]+$/, method: "GET", who: [O] },
  { path: /^\/api\/audit$/, method: "GET", who: [O] },
  { path: /^\/api\/draft-reply$/, method: "POST", who: ALL },
];
// The restore-and-detect drill's error trigger. Routed only with DRILL_ENABLED=1 AND a loopback host (the request URL's
// own hostname), so a deployed build answers 404 even if the switch were ever set there (it is unset in every deployment).
const DRILL: Rule = { path: /^\/api\/ops\/drill$/, method: "POST", who: "public" };
const routed = (p: string) => [...ROUTES, DRILL].some((r) => r.path.test(p));   // for the log route template only
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const err = (error: string, status: number) => Response.json({ error }, { status });

async function guard(ctx: EventContext<Env, string, Data>): Promise<Response | null> {
  const url = new URL(ctx.request.url);
  const method = ctx.request.method;
  if (MUTATING.has(method)) {
    const type = (ctx.request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json" || ctx.request.headers.get("origin") !== url.origin) return err("Forbidden", 403);
  }
  const head = method === "HEAD" ? "GET" : method;
  const rule = [...ROUTES, ...(drillOn(ctx.env, url) ? [DRILL] : [])].find((r) => r.method === head && r.path.test(url.pathname));
  if (!rule) return err("Not found", 404);
  if (rule.who === "public") return null;

  const id = await cookieId(ctx);
  const s = id ? await load(ctx, id) : null;
  if (!s) return err("Sign in again", 401);
  ctx.data.session = { id: s.id, studioId: s.studioId, userId: s.userId, role: s.role };
  if (Date.now() - s.rotatedAt.getTime() > 3600_000) {
    const r = await create(ctx, s.studioId, s.userId, s.role, s.id);
    ctx.data.session = r.session;
    ctx.data.setCookie = r.cookie;
  } else if (Date.now() - s.lastSeenAt.getTime() > 300_000) {
    await asTenant(ctx, s.studioId, [["update sessions set last_seen_at = now() where id = decode($1, 'hex')", [s.id]]]);
  }
  if (!rule.who.includes(s.role)) return err("Not allowed for your role", 403);
  return null;
}

// sha256(x-probe-key) in hex, compared in constant time with the binding; false when either is missing or malformed
async function probeKeyOk(ctx: { env: Env; request: Request }): Promise<boolean> {
  const want = ctx.env.PROBE_KEY_SHA256 || "", key = ctx.request.headers.get("x-probe-key");
  if (!/^[0-9a-f]{64}$/.test(want) || !key) return false;
  const got = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key.slice(0, 256))))].map((x) => x.toString(16).padStart(2, "0")).join("");
  let d = 0;
  for (let i = 0; i < 64; i++) d |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return d === 0;
}

export const onRequest: PagesFunction<Env, string, Data> = async (ctx) => {
  const t0 = Date.now();
  let res: Response;
  // 4c F-1: ONE canonical form for the API, checked FIRST. The Functions router also serves /API/, //api/, dot segments and
  // %-encoded forms of /api/ to the same handlers, which would skip CSRF, READONLY and the route table. So anything that is, or
  // could resolve to, an /api path must be exactly /api/ + lower-case [a-z0-9-] segments as sent (no case variant, no //, no ./ or
  // ../, no %-escape, no backslash, no ;, no trailing slash), else 404. The check reads the raw path as received, before parsing.
  const rawPath = (ctx.request.url.match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*([^?#]*)/i)?.[1] || "/").replace(/\\/g, "/");
  const pathname = new URL(ctx.request.url).pathname;
  const dec = (p: string) => { try { return decodeURIComponent(p); } catch { return p; } };
  const apiLike = [pathname, dec(pathname), dec(rawPath)].some((p) => /(^|\/)api(\/|$|;)/i.test(p.replace(/\\/g, "/")));
  const api = /^\/api(\/[a-z0-9][a-z0-9-]*)+$/.test(rawPath) && rawPath === pathname;
  // a WHOLE path segment "ops" (any case, %-encoded, after ; or a backslash, in any of the forms above) → 404, unless
  // it is the drill route with its two locks. /shops, /api/stopsx and every SPA route are untouched.
  const url = new URL(ctx.request.url);
  if (opsLike(ctx.request.url) && !(api && drillOn(ctx.env, url))) {
    res = Response.json({ error: "Not found" }, { status: 404 });
  } else if (apiLike && !api) {
    res = Response.json({ error: "Not found" }, { status: 404 });
  } else if (ctx.env.READONLY === "1" && ctx.request.method !== "GET" && api) {
    res = Response.json({ error: "Read-only" }, { status: 503 });
  } else {
    try {
      res = (api && (await guard(ctx))) || (await ctx.next());
      // backstop: an /api/ path no function answered falls through to the SPA's index.html with 200. The API only speaks JSON.
      if (api && (res.headers.get("content-type") || "").startsWith("text/html")) res = Response.json({ error: "Not found" }, { status: 404 });
      // soft 404: the same fallback on a FILE path (/assets/*, or an extension other than .html) → a plain 404. A real
      // static file comes back with its own type (javascript, css, svg, ...) and is never touched; page routes keep the SPA.
      else if (!api && fileLike(pathname) && (res.headers.get("content-type") || "").startsWith("text/html")) res = missingFile();
    } catch (e) {
      const code = (e as { code?: string })?.code || "";
      // the sandbox caps (trigger app.sandbox_cap raises its own SQLSTATE GD001 since 0009) are a client error, not a crash
      if (code === "GD001") res = Response.json({ error: "This demo studio is full (200 new rows or 64 KB of text). Start a fresh one any time." }, { status: 422 });
      // bad input the database refused: a foreign key (e.g. another studio's id: the composite tenant FKs), a check, a null, a
      // malformed uuid/date/number. The request's one transaction was rolled back, so nothing was written.
      else if (/^(23503|23514|23502|22P02|22007|22008|22003|22001)$/.test(code)) res = Response.json({ error: "Check the input" }, { status: 400 });
      else {
        res = Response.json({ error: "Something went wrong" }, { status: 500 });
        const name = String((e as Error)?.name || "Error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40);
        await event(ctx, "error", routeOf(pathname, routed), `${name}${/^[0-9A-Z]{5}$/.test(code) ? " " + code : ""}`);
      }
    }
  }
  const out = new Response(res.body, res);
  out.headers.set("X-Glowdesk-Build", ctx.env.BUILD || "unknown");
  // ADR-017: the CSP, nosniff and Referrer-Policy on EVERY response (Pages' _headers never reaches a Function's Response)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (ctx.data.setCookie) out.headers.append("Set-Cookie", ctx.data.setCookie);
  // the query count goes ONLY to a request carrying a valid probe key (in production too), so a visitor never
  // sees it and P-N1 has a public-host number. Checked against the PROBE_KEY_SHA256 binding: no database query, nothing counted.
  if (await probeKeyOk(ctx)) out.headers.set("X-Query-Count", String(ctx.data.queries || 0));
  if (api || apiLike) console.log(JSON.stringify({ t: "req", route: api ? routeOf(pathname, routed) : "(non-canonical)", method: ctx.request.method.slice(0, 8),
    status: out.status, ms: Date.now() - t0, studio_id: ctx.data.session?.studioId || null, queries: ctx.data.queries || 0 }));
  return out;
};
