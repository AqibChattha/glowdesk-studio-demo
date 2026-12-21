# ADR-003: RLS answers only "which studio"; roles inside a studio are enforced in the API

**Status:** accepted, 11 Dec 2026.

## Context
A studio has three roles: owner, staff and front desk. Front desk can't read client notes. RLS could also encode roles, with one policy per role per table.

## Decision
- RLS has one policy per tenant table: `studio_id = nullif(current_setting('app.studio_id', true), '')::uuid`, for both USING and WITH CHECK.
- If the setting is unset, no rows are visible and no writes pass (fail closed).
- The role table (which role may call which route) is enforced in the API, after the session is loaded and before the route's transaction.

## Option not taken
**Role-aware RLS** (an `app.role` setting plus per-role policies). It doubles or triples the policies and the test matrix (tables × roles × verbs). And the failure it prevents, a staff member reading notes in their own studio, is a permission bug, not a cross-tenant leak.

## Cost
The database doesn't catch a missed role check in the API. To make up for it, CI sweeps every route × role.

## Proof
- **CI on every push to main:**
  - P-RLS-DB part 5 (`ci/probes/rlsdb.mjs`): an unset tenant sees 0 rows;
  - P-ROLE (`ci/probes/s4auth.mjs`): 403 for every forbidden route × role;
  - the API tests (`test/api.test.mjs`): each forbidden role → 403, and notes hidden from the front desk.
