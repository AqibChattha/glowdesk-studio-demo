# ADR-010: `gd_fn` (NOLOGIN, BYPASSRLS) owns the six definer functions

**Status:** accepted, 11 Dec 2026; updated 12 Dec 2026.

## Context
- Some paths must run before a tenant is known, or must write a new tenant:
  - login (`auth_lookup`);
  - session resolution (`session_load`);
  - sandbox creation (`create_sandbox_studio`);
  - rate counting (`rate_hit`).
- Under FORCE RLS, a function owned by `gd_owner` is bound by RLS with `app.studio_id` unset. So it sees 0 rows and fails WITH CHECK.

## Decision
- **Six functions are `SECURITY DEFINER`** (migration 0004, with later replacements):
  - `auth_lookup`, `auth_lookup_seed` (the seed logins, which need the probe key);
  - `session_load`, `create_sandbox_studio`, `rate_hit`, and `purge_expired` (ADR-011).
- **Each is owned by `gd_fn`:** NOLOGIN, **BYPASSRLS**, and owning no table.
  - Ownership was moved by `neondb_owner`, using a temporary membership in `gd_fn` and a temporary CREATE on the schema, both revoked afterwards.
  - `gd_fn`'s grants cover only what the functions touch.
- **`gd_app` gets EXECUTE only.** PUBLIC gets none. `gd_owner` never gets BYPASSRLS, and FORCE is never dropped.
- **Each function validates its inputs.** None sets a tenant: BYPASSRLS makes it unneeded.
- **No function can leave a tenant set in the caller's transaction.** Otherwise `auth_lookup` could switch a request into another studio before the password check.
  - Every definer is plpgsql and VOLATILE, and keeps `set search_path = app, pg_temp` in its header.
  - Its declare section saves the caller's value: `_prev text := current_setting('app.studio_id', true)`.
  - Its first statement clears the tenant: `perform set_config('app.studio_id', '', true)`.
  - Its last two statements restore `coalesce(_prev, '')` and RETURN. That is its only exiting RETURN (RETURN QUERY appends rows and does not exit).
  - An error rolls back to the caller's savepoint or transaction, which reverts `set_config` too.
  - `''` fails closed, because every policy reads the tenant through `nullif(…, '')`.
  - **Why not set it in the header:** Postgres 15 and later refuse `SET` of a custom setting in a function header without superuser, and Neon grants no superuser.

## Options not taken
- **`gd_owner` with BYPASSRLS:** the migrator's credentials would bypass every policy.
- **Dropping FORCE:** the table owner's bypass would return.
- **Platform tables outside RLS** (`logins`, `sessions`) **and a definer role without BYPASSRLS:** prepared as the fallback in case Neon refused `CREATE ROLE … BYPASSRLS`. Neon accepted it, so the fallback was not needed.

## Cost
- A fourth role, and six functions that must stay small and reviewed.
- Each function needs its own probe.

## Proof
- **CI on every push to main:** P-DEFINER (`ci/probes/definerprobe.mjs`):
  - the catalog: ownership, the clear-and-restore shape, plpgsql and VOLATILE, `nullif` in every policy, no PUBLIC EXECUTE, and the count of 6;
  - per function, the legitimate call succeeds and the cross-tenant call fails;
  - every call is made with the tenant asserted unset first, and the tenant is asserted unchanged after;
  - block D3: inside a definer the value is `''`; the caller's value survives a successful call, a caught error and an uncaught one; a NULL caller value restores to `''`.
- **Its negative controls must fail:**
  - N2a and N2b: a function owned by `gd_owner` (0 rows);
  - N4: PUBLIC EXECUTE;
  - N5: a definer that sets a tenant with no restore.
