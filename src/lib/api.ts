import { setSession } from "./session";

// Calls the API. The studio and the user come from the server-side session (the HttpOnly cookie), never from the request:
// nothing here sends a studio id or a user id. The local copy of the session is only for display; a 401 clears it.
export async function api<T = any>(path: string, opts: { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> } = {}): Promise<T> {
  return (await call<T>(path, opts)).data;
}

// a page of a keyset-paged list (clients, invoices): the rows and the next cursor (X-Next-Cursor), if there is a next page
export async function apiPage<T = any>(path: string, after?: string | null): Promise<{ data: T[]; next: string | null }> {
  const r = await call<T[]>(after ? `${path}${path.includes("?") ? "&" : "?"}after=${encodeURIComponent(after)}` : path);
  return { data: r.data, next: r.res.headers.get("X-Next-Cursor") };
}

async function call<T>(path: string, opts: { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> } = {}): Promise<{ data: T; res: Response }> {
  const res = await fetch(new URL(path, location.origin), {
    method: opts.method || "GET",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth/login")) {
    setSession(null);
    location.assign("/login");
  }
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return { data: data as T, res };
}

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
