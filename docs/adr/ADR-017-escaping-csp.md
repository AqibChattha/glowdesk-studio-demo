# ADR-017: Text-only rendering and a strict CSP

**Status:** accepted, 12 Dec 2026; updated 13 Dec 2026.

## Context
- **On the `before` build (case study F7):** a client's notes were rendered with `dangerouslySetInnerHTML`, so up to **4 of 6** harmless test payloads executed. There was **no CSP** header.
- Any role can type notes, front desk included, and owners and staff read them. So a stored payload runs in a more privileged user's session, in a multi-tenant app.

## Decision
1. **Render user text as text.**
   - The client profile renders notes as `{c.notes}` with `white-space: pre-wrap`.
   - The app has **no** `dangerouslySetInnerHTML` (react-dom's own internals aside). Every other user field goes through React's text escaping too.
2. **The API speaks JSON only.**
   - Every handler returns `Response.json`.
   - The middleware turns any `/api/` answer that would fall through to the SPA's HTML into a JSON 404.
   - There is no server-side HTML templating.
3. **The same security headers on every page and every API answer:**
   - `Content-Security-Policy: default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self' https://hire.aqibchattha.com`
   - `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Strict-Transport-Security: max-age=31536000` (no `preload`, no `includeSubDomains`).
   - **One source for both:** Pages applies `public/_headers` to static assets only, never to a Function's response. So the middleware sets the same headers on every response it returns, from `functions/_lib/headers.ts`, and a unit test checks the two files match line for line.
   - There is **no `'unsafe-inline'` or `'unsafe-eval'` for scripts.** `dist/index.html` has 0 inline scripts and 0 `<style>` elements.
   - React's `style={{…}}` props are set through the CSSOM, which `style-src` (here `default-src 'self'`) does not block. So the calendar's colour bars need no `'unsafe-inline'`.
   - `frame-ancestors` allows only the hire site, which embeds the demo.
4. **The seed keeps the 6 harmless payloads** (`seed/names.ts`, `XSS_PAYLOADS`: `alert('gd-xss-N')` or `<b id="gd-xss-4">`; nothing fetches). So every check tests real stored data.

## Options not taken
- **A sanitiser (DOMPurify), so notes could hold rich text:** a dependency, and a policy to keep correct, for a field that is plain text by nature. If rich text is ever wanted, it gets its own ADR.
- **A nonce- or hash-based CSP:** only needed for inline scripts, and the build has none.
- **`Content-Security-Policy-Report-Only` first:** the app was built to fit the policy and shows 0 violations, so enforcing from day one costs nothing.

## Cost
- No inline script, ever. A third-party snippet (analytics, a widget) needs a CSP change, and that needs a review.
- The hire site is the only allowed frame parent. Embedding the app anywhere else needs an ADR change.
- **The browser check isn't in CI,** because it needs a real browser. It runs by hand on each build that changes the UI. It loads the seeded payloads, saves them through the UI and reloads, then checks that 0 of 6 executed and that there are 0 CSP violations. The bundle scan and the JSON 404 backstop are in CI.

## Proof
- **CI on every push to main:**
  - the unit tests (`test/unit.test.mjs`): the headers match `public/_headers` line for line, on API 404, 401, 403 and 503, the `ops` 404, a non-canonical 404 and a page passed through;
  - P-BUNDLE: 0 inline scripts in `dist/index.html`.
- **Live:** every response from https://glowdesk-studio.aqibchattha.com carries the headers above.
- **The case study's F7:** 4 of 6 payloads ran before, 0 of 6 after: https://hire.aqibchattha.com/samples/glowdesk-studio
