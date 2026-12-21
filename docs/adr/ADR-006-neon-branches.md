# ADR-006: Neon branch layout; the planted build's branch isolated, then deleted

**Status:** accepted, 11 Dec 2026; updated 12 Dec 2026.

## Context
- Production, rescue development, CI, a restore drill and the planted `before` build all need Postgres.
- Neon branches are cheap copy-on-write children, but a child branch inherits its parent's roles and passwords.
- The planted build must not be able to reach production data.

## Decision
- **Project `glowdesk-studio`:**
  - `production`: the live app;
  - `rescue`: a child of production, for development;
  - `drill-src` and `drill`: restore drill only, created and deleted by each drill (ADR-015);
  - `broken`: the planted build's branch, a child of production **created before any migration** (empty). On it, `gd_app` and `gd_owner` were dropped (`drop owned by`, then `drop role`), `neondb_owner`'s password was reset, and it got its own `gd_broken` role. So credentials don't work across the two.
- **CI uses a separate project, `glowdesk-studio-ci`.** Each run gets its own throwaway branch there, deleted at the end of the run (ADR-014).
- **`broken` was deleted on 12 Dec 2026,** once the `before` numbers had been recorded and archived.

## Options not taken
- **A separate Neon project for `broken`:** cleaner isolation, but one more project against the free tier's limit. It was the fallback if credentials had not been isolated.
- **Local Postgres for `broken`:** possible, but then the planted build would not be on the same platform as the rescue, and the load comparison (case study F5) would not be like for like.

## Cost
- The role drops and password resets on `broken` were manual steps, scripted and logged.
- The branch count has to stay within the free tier, so the drill counts the branches before it starts.

## Proof
- **Credentials were refused both ways** (`broken` → production and production → `broken`) before any data existed.
- **The scripts refuse the planted branch:** `scripts/migrate.mjs` refuses it by id, name and content, and the guard seeds run in CI on every push to main (`scripts/migrate-guards.mjs`, W6).
