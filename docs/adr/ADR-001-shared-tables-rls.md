# ADR-001: Shared tables, `studio_id` on every row, RLS

**Status:** accepted, 11 Dec 2026.

## Context
Glowdesk Studio is multi-tenant: each salon is a studio. The worst failure (case study F1) is one studio reading another studio's rows. The design must make that impossible in the database, not only in the API. It must also fit Neon's free tier, and look like what an AI app builder typically produces.

## Decision
- One database and one schema, `app`.
- Every tenant table carries `studio_id uuid not null references studios(id)`, and its indexes lead with `studio_id`.
- Postgres row-level security is ENABLED and FORCEd on every tenant table, with one policy per table (ADR-003).

## Options not taken
- **A schema per studio** (isolation by `search_path`): visitor sandboxes would mean hundreds of schemas, with DDL per visitor, and migrations would run N times. It is also not what generated apps look like, so the rescue would be about a design nobody has.
- **A database or Neon project per studio:** the strongest isolation, but it doesn't fit the free tier's project limit, and any cross-studio work would need a fan-out.
- **API checks only:** what the `before` build effectively has. One missed `where` is a leak. With RLS, a missed `where` returns nothing foreign (P-RLS-ONLY below).
  - RLS keyed on a session setting does **not** stop SQL injection, because injected SQL could call `set_config`. That is covered by parameterised queries only.

## Cost
- Every query runs inside a transaction that sets `app.studio_id` first (ADR-002).
- Every index leads with `studio_id`.
- The platform tables (`studios`, `events`, `rate_hits`, `probe_keys`) sit outside RLS and need their own grants.
- The paths that must run before a tenant is known go through definer functions (ADR-010).

## Proof
- **CI on every push to main** (`.github/workflows/ci.yml`, `ci/run.mjs`), each run on its own throwaway database branch:
  - **P-RLS-DB parts 1–5** (`ci/probes/rlsdb.mjs`): the catalog (RLS on and FORCEd, the table owner, no BYPASSRLS), reads and writes across tenants, and an unset tenant seeing 0 rows. Controls N1 and N3 must make it fail.
  - **P-RLS-API** (`ci/probes/s4iso.mjs`): two studios × three roles over HTTP; another studio's ids answer 404 or nothing.
  - **P-RLS-ONLY:** a test build with the API's tenant filters removed still returns 0 foreign rows, because RLS alone holds. Its control turns RLS off on `clients`, and the probe must then fail. That build never leaves the CI runner.
- **Live:** the case study's F1, 455 foreign records before and 0 after on the public host: https://hire.aqibchattha.com/samples/glowdesk-studio
