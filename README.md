# Glowdesk Studio

A multi-tenant salon-booking app (studios, staff, clients, bookings, invoices, reminders), and the subject of a rescue case study: an app as an AI builder might generate it, fixed in place.

- **Live:** https://glowdesk-studio.aqibchattha.com (try it as a fresh sample studio; made-up data only)
- **Case study:** https://hire.aqibchattha.com/samples/glowdesk-studio (what was broken, F1–F10, and the numbers before and after)
- **Design decisions:** [docs/adr](docs/adr/README.md)

This repository is the rescued app. The planted `before` version is not included: its recorded behaviour is in the case study.

**Stack:** React 18 + Vite (static SPA on Cloudflare Pages), Pages Functions for the API, Neon Postgres with row-level security.

**Made-up data only:** `.test` emails, 555 phone numbers, and a fake AI key ending in `NOT-A-REAL-KEY`. The AI replies come from a template; no model is called.

## Run it locally
```
npm ci
npm run build              # type check (app and functions) + vite build
npm test                   # unit tests; the API tests also run when a database is configured (see test/coverage.mjs)
npm run dev:functions      # builds, then serves on http://127.0.0.1:8788 (local only)
```

**Server-side settings** (Pages secrets, or `.dev.vars` locally). None is ever a `VITE_` variable, so none reaches the browser:

| Variable | What |
|---|---|
| `DATABASE_URL` | the `gd_app` connection (a role without BYPASSRLS; see ADR-002) |
| `SESSION_SECRET` | the session cookie's HMAC key (ADR-004) |
| `RATE_SALT` | the salt for hashed IPs in the rate limits (ADR-007) |
| `AI_KEY` | the demo AI key, server-side only: the fake `sk-demo-…-NOT-A-REAL-KEY`. `/api/draft-reply` answers 503 without it |
| `PROBE_KEY_SHA256` | the SHA-256 of the probe key, for the probe-only `X-Query-Count` header (ADR-012) |

## Database
`migrations/NNNN_*.sql` are applied in order by `node scripts/migrate.mjs --branch <name>`. It is a dry run until you add `--go --log <file>`, and it enforces the write guards in `scripts/migrate-guards.mjs` (ADR-015). `0005_seed_template.sql` is generated: `npm run gen:template`.

## CI
`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests. Each run gets its own throwaway Neon branch, migrated from scratch, then runs the isolation, definer, auth, bundle and ops probes (`ci/probes/`) and the tests (`test/`). It needs its own Neon project and repository secrets. The Neon ids pinned in `ci/probes/neon.mjs` and `scripts/migrate-guards.mjs` are sample values in this copy.
