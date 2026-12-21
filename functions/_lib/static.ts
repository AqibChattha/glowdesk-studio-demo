// Soft 404: Pages answers ANY path it has no file for with the SPA's index.html (200 text/html). For the
// app's own page routes (/calendar, /clients/:id, ...) that is right: React Router draws them. For a path that names a FILE
// (anything under /assets/, or a last segment with an extension other than .html, e.g. a stale /assets/index-OLD.js or
// /favicon.ico) it is wrong: a missing file must be a 404, or a stale bundle hash, a typo or a probe looks like a live file.
// No app route has a dot in its last segment (src/main.tsx; ids are uuids), so the rule never touches a page.
export function fileLike(pathname: string): boolean {
  if (pathname.startsWith("/assets/")) return true;
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  const ext = last.match(/\.([A-Za-z0-9]{1,16})$/)?.[1]?.toLowerCase();
  return !!ext && ext !== "html";
}
/** the SPA fallback answered a file-like path: say 404, plainly (no page, so nothing renders and nothing caches as the file) */
export const missingFile = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
