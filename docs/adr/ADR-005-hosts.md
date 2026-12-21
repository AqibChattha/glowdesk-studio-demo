# ADR-005: Hosts: `glowdesk-studio.aqibchattha.com`; the older sample's hosts untouched

**Status:** accepted, 11 Dec 2026; updated 13 Dec 2026.

## Context
- An earlier, smaller Glowdesk sample already runs on `glowdesk.aqibchattha.com` and `glowdesk-before.aqibchattha.com`, and published pages describe it there. Moving this app onto those hosts would make those pages wrong.
- Cloudflare's free Universal SSL certificate covers the apex and one level of subdomain.

## Decision
- **The app's public host is `glowdesk-studio.aqibchattha.com`:** Cloudflare Pages project `glowdesk-studio`, branch `main`.
  - Its `glowdesk-studio.pages.dev` alias serves the same production build.
- **The planted `before` build is never deployed.** It runs only locally (`wrangler pages dev --ip 127.0.0.1`), and its database branch was deleted after its numbers were recorded (ADR-006).
- **The case study** is on the hire site: https://hire.aqibchattha.com/samples/glowdesk-studio

## Options not taken
- **`studio.glowdesk.aqibchattha.com`:** two levels deep, so it would need a paid Advanced Certificate.
- **Reusing the older sample's hosts:** it would break what is published about that sample.
- **A new apex domain:** it costs money and loses the hire site's trust signal.

## Cost
- Two Glowdesk apps are live at once. The case study explains the difference: the older sample is a 3-bug teaser, and this app is the full rescue.
- The `before` build can't be tried online. Its recorded requests, responses and screenshots stand in for it.

## Proof
- **Live:** https://glowdesk-studio.aqibchattha.com
- **Health:** `/api/health` answers 200 with an `X-Glowdesk-Build` header naming the deployed commit (ADR-014).
