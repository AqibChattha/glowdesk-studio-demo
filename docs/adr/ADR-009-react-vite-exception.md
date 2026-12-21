# ADR-009: A React + Vite front end

**Status:** accepted, 11 Dec 2026.

## Context
- This app is the subject of a rescue: it has to look like an app an AI builder generates.
- The `before` build, and the earlier Glowdesk sample, are React + Vite single-page apps, which is the shape these tools commonly produce.

## Decision
- **Front end:** React 18 + Vite, built as a static SPA and served by Cloudflare Pages.
- **API:** Pages Functions (`functions/`).

## Options not taken
- **Next.js:** a server runtime the rescue isn't about, and a heavier first load on Pages.
- **Astro:** it would change the "as generated" shape that the case study depends on.

## Cost
- All the UI's JavaScript ships to the browser, so its size has to be watched. The routes are not code-split today; splitting is the next step if the bundle grows.
- The SPA fallback answers 200 for any unknown path. So the API needs its own JSON 404 backstop (ADR-017) and the `ops` rule (ADR-008).

## Proof
- `package.json` and `vite.config.ts` in this repository.
- **CI on every push to main:** `vite build` runs with no `VITE_` value in its env, and P-BUNDLE then scans the built `dist/` (ADR-016).
