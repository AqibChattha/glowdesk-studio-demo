// F5: keyset pagination, 50 rows a page. The cursor is the last row's id (a uuid); the next page compares the sort key with
// that row's own key in a subquery of the SAME statement (exact, even for microsecond timestamps; no extra query). The body stays
// a plain array (the UI and the probes read arrays); the next cursor, if there is a next page, is the X-Next-Cursor header.
export const PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** the ?after= cursor: null (first page), a uuid, or "bad" (refuse with 400) */
export const cursor = (u: URLSearchParams): string | null | "bad" => { const a = u.get("after"); return a === null || a === "" ? null : UUID.test(a) ? a : "bad"; };
/** the cursor's row is gone (deleted, e.g. a sandbox purge between pages) or not this studio's: say so, don't end the
 *  walk silently. The check is a separate statement in the SAME transaction as the page (db.ts tx), so page 2+ costs 1 query more. */
export const expired = () => Response.json({ error: "The list changed. Start again from the first page." }, { status: 400 });
/** ?q= is a case-insensitive PREFIX (name or email); LIKE's own wildcards in it are escaped (\ is LIKE's default escape) */
export const prefix = (q: string) => q.slice(0, 100).replace(/[\\%_]/g, (m) => "\\" + m) + "%";
/** fetch PAGE + 1 rows; answer PAGE of them, with X-Next-Cursor when there is more */
export function paged(rows: Record<string, any>[]): Response {
  const more = rows.length > PAGE, page = rows.slice(0, PAGE);
  return Response.json(page, { headers: more ? { "X-Next-Cursor": String(page[page.length - 1].id) } : {} });
}
