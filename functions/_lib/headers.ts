// ADR-017: Pages applies public/_headers to STATIC assets only, never to a Function's Response. So the
// middleware sets these same three headers on every response it returns (API answers, errors, 404s, and pages it passes
// through). One source: test/unit.test.mjs checks these values equal public/_headers line for line.
// HSTS: one year, no preload, no includeSubDomains (the zone also serves hire.aqibchattha.com).
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self' https://hire.aqibchattha.com",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
};
