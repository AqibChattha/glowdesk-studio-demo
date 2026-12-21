// F2, ADR-004: server-side sessions.
// The cookie is gd_s=<session id, 64 hex>.<HMAC-SHA-256 of the id under SESSION_SECRET, 64 hex>; the row in app.sessions decides.
// HttpOnly; Secure; SameSite=Lax; Path=/; and NO Domain attribute (host-only: the cookie must not reach other subdomains).
// Expiry: 24 h absolute (expires_at), 8 h idle (last_seen_at); both enforced inside session_load. Rotation: at login, and hourly.
import { asTenant, definer, type Ctx, type Role, type Session } from "./db";

export const COOKIE = "gd_s";
const ABSOLUTE_H = 24;
const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// constant-time string compare (same length checked without an early exit)
export function same(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

function secret(ctx: Ctx): string {
  const s = ctx.env.SESSION_SECRET || "";
  if (s.length < 32) throw new Error("SESSION_SECRET is not set"); // fail closed: no sessions without it
  return s;
}

const cookieLine = (value: string, maxAge: number) => `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
export const clearCookie = () => cookieLine("", 0);

// the session id from the request's cookie, if its HMAC is right; else null
export async function cookieId(ctx: Ctx): Promise<string | null> {
  const raw = (ctx.request.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  const m = raw?.slice(COOKIE.length + 1).match(/^([0-9a-f]{64})\.([0-9a-f]{64})$/);
  if (!m) return null;
  return same(await hmac(secret(ctx), m[1]), m[2]) ? m[1] : null;
}

// the live session for a cookie id (session_load runs with no tenant: it is a definer), or null
export async function load(ctx: Ctx, id: string) {
  const [r] = await definer(ctx, "select studio_id, user_id, role, expires_at, rotated_at, last_seen_at from session_load(decode($1, 'hex'))", [id]);
  return r ? { id, studioId: r.studio_id as string, userId: r.user_id as string, role: r.role as Role, expiresAt: r.expires_at, rotatedAt: new Date(r.rotated_at), lastSeenAt: new Date(r.last_seen_at) } : null;
}

// a new session row in the user's studio (as that tenant, under RLS) and its Set-Cookie line. `replaces` revokes the old row in
// the same transaction and keeps its absolute expiry (rotation never extends a session past its 24 h).
export async function create(ctx: Ctx, studioId: string, userId: string, role: Role, replaces?: string): Promise<{ session: Session; cookie: string }> {
  const id = hex(crypto.getRandomValues(new Uint8Array(32)));
  const stmts: [string, unknown[]][] = replaces
    ? [
        [`insert into sessions (id, studio_id, user_id, role, expires_at)
          select decode($1, 'hex'), studio_id, user_id, $3, expires_at from sessions where id = decode($2, 'hex') and revoked_at is null`, [id, replaces, role]],
        ["update sessions set revoked_at = now() where id = decode($1, 'hex')", [replaces]],
      ]
    : [[`insert into sessions (id, studio_id, user_id, role, expires_at) values (decode($1, 'hex'), $2, $3, $4, now() + interval '${ABSOLUTE_H} hours')`, [id, studioId, userId, role]]];
  await asTenant(ctx, studioId, stmts);
  const cookie = cookieLine(`${id}.${await hmac(secret(ctx), id)}`, ABSOLUTE_H * 3600);
  return { session: { id, studioId, userId, role }, cookie };
}

export async function revoke(ctx: Ctx, s: Session) {
  await asTenant(ctx, s.studioId, [["update sessions set revoked_at = now() where id = decode($1, 'hex')", [s.id]]]);
}

// a rate key for a signed-in user (draft-reply's per-user limit): salted like ipHash, so rate_hits holds no user id
export async function userRateKey(ctx: Ctx, scope: string, userId: string): Promise<string> {
  const salt = ctx.env.RATE_SALT || "";
  if (salt.length < 16) throw new Error("RATE_SALT is not set");
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(`${salt}|${scope}|${userId}`)));
}

// the request's caller as a salted hash (D3: no raw IP is stored or logged); the salt and the UTC day rotate it daily
export async function ipHash(ctx: Ctx): Promise<string> {
  const salt = ctx.env.RATE_SALT || "";
  if (salt.length < 16) throw new Error("RATE_SALT is not set");
  const ip = ctx.request.headers.get("cf-connecting-ip") || "local";
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(`${salt}|${new Date().toISOString().slice(0, 10)}|${ip}`)));
}
