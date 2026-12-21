// F9, ADR-008: the pieces of the middleware that keep the operator view off every deployed host, and the log route.
import type { Env } from "./db";

const dec = (p: string) => { try { return decodeURIComponent(p); } catch { return p; } };

// true when ANY whole path segment is "ops": in the parsed path, the raw path as sent, and both %-decoded; any case; a backslash
// counts as a slash and ";params" are ignored. So /ops, /OPS, /%6fps, //ops, /./ops, /ops/x, /x/ops;y are caught, and /shops,
// /api/stopsx, /opsx, /devops are not.
export function opsLike(requestUrl: string): boolean {
  const raw = requestUrl.match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#\\]*([^?#]*)/i)?.[1] || "/";
  const parsed = new URL(requestUrl).pathname;
  return [parsed, dec(parsed), raw, dec(raw)].some((p) => p.replace(/\\/g, "/").split("/").some((s) => s.split(";")[0].toLowerCase() === "ops"));
}

// the drill route's two locks: the switch AND a loopback hostname. In workerd the request URL's hostname IS the
// Host header, so this is not a defence against a forged Host on its own. It is safe because the Cloudflare edge routes by Host
// (a request that reaches a deployed project carries that project's hostname, never 127.0.0.1) and DRILL_ENABLED is unset in
// every deployment; locally, wrangler pages dev is bound to 127.0.0.1.
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export const drillOn = (env: Env, url: URL) => env.DRILL_ENABLED === "1" && LOOPBACK.has(url.hostname) && url.pathname === "/api/ops/drill";

// a log route: a TEMPLATE of a route in the route table, never visitor text. routed(p) says whether any route
// table entry (any method) matches p; if none does, the route is "/api/(unknown)". Fixed routes stay as they are; a routed path
// with an id becomes /api/<resource>/:id (the resource is then a route-table word, not free text).
const FIXED = /^\/api\/(auth\/(login|logout)|demo\/start|reports\/(revenue|utilisation|no-shows)|ops\/drill)$/;
export const routeOf = (p: string, routed: (p: string) => boolean) =>
  !routed(p) ? "/api/(unknown)" : FIXED.test(p) ? p : p.split("/").length > 3 ? `/api/${p.split("/")[2]}/:id` : p;
