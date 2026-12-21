# ADR-002: Roles: `gd_owner` owns, `gd_app` runs; FORCE RLS; no BYPASSRLS for either

**Status:** accepted, 11 Dec 2026; updated 12 Dec 2026.

## Context
On Postgres, a table's owner bypasses RLS unless the table has FORCE ROW LEVEL SECURITY, and a role with BYPASSRLS, or a superuser, always bypasses it. An app that connects as the owner (Neon's default `neondb_owner`) can have RLS "on" and still read everything: the policies exist but do nothing.

## Decision
- **`gd_owner`** (LOGIN, used only by `scripts/migrate.mjs`) owns every table, with no BYPASSRLS.
- **`gd_app`** (LOGIN, used by the app) owns nothing and has no BYPASSRLS. It gets DML on the tenant tables, INSERT on `events`, and EXECUTE on the definer functions (ADR-010).
- **`gd_ops`** (LOGIN, used only by the local operator tool; ADR-008) gets SELECT on `events` and on two aggregate views, nothing else.
- Every tenant table is FORCEd.
- `neondb_owner` owns nothing in `app` and is never in an app secret.
- **Per request,** the app opens a transaction, runs `select set_config('app.studio_id', $1, true)` with the session's studio, then the route's queries.

## Options not taken
- **Connect as the owner and rely on FORCE alone:** it works, but DDL rights in the app's credentials are a bigger blast radius.
- **A session-level `SET`:** it leaks between pooled clients. A transaction-local `set_config(..., true)` cannot.

## Cost
- Several login roles to manage. They are created without a password, and keying them is a separate, fail-closed step (ADR-015).
- Every new table needs its grants in its migration. CI checks them with P-RLS-DB part 1 and the grant list.

## Proof
- **CI on every push to main:** P-RLS-DB parts 1–2 (`ci/probes/rlsdb.mjs`) read the catalog: `relforcerowsecurity`, `rolbypassrls` and the table owner. A control with FORCE removed must make part 1 fail.
- **CI P-OPS** (`ci/probes/opsprobe.mjs`) checks that `gd_ops` holds exactly its grants, down to column level.
