# ADR-013: The test pyramid and the coverage floor

**Status:** accepted, 12 Dec 2026.

## Context
- The `before` build had **0 tests** (case study F6).
- The CI probes prove the security claims, over HTTP against `wrangler pages dev`. But they measure no coverage: they run in `workerd`, which Node's coverage can't see.
- The bar: API line coverage of **at least 70 %** over `functions/**`, a recorded test count, and everything green.

## Decision
The pyramid has four layers, cheapest first.

1. **Unit tests** (`test/unit.test.mjs`, no network). They cover:
   - the session cookie HMAC (valid, forged, another secret, malformed, missing, and no secret = fail closed) and the clear-cookie line;
   - the salted IP and user rate keys, and PBKDF2 hash and verify;
   - the page cursor, `paged`, `prefix` (LIKE escaping), `expired`, `tenant()` and `body()`;
   - every middleware path that needs no database: the build header, the canonical-path rule, CSRF, read-only mode, the route table (404 and 401), the error mapping (`GD001` → 422, constraint codes → 400, anything else → 500 with no detail), the key-only `X-Query-Count`, the security headers and the `ops` rule;
   - draft-reply's and health's 503s.
2. **API tests** (`test/api.test.mjs`, a real database). Every route goes through the **real middleware and handlers**, in process, against the CI run's throwaway branch (migrated, seeded, keyed). Per route they check:
   - the **status**, including bad input → 400;
   - the **role**: each forbidden role → 403;
   - the **tenant**: studio A's session against studio B's ids (taken from B's own session) gets 404, 400 or an empty list, never B's data. Where a list could hide a leak (reminders, reports, the audit trail), B writes a marker and the test asserts A never sees it.
   - They also cover paging, prefix search, notes hidden from the front desk, the login rules, logout revoking the session on the server, and `demo/start` creating an isolated sandbox whose generated login works.
3. **The isolation probes** (`ci/probes/`), unchanged: P-RLS-DB, P-RLS-API, P-RLS-ONLY, P-DEFINER, P-AUTH, P-ROLE, P-BUNDLE and P-OPS. They are black-box over HTTP in `workerd`.
4. **A browser smoke test** of the happy path: Try the demo → onboarding → book through the search picker → open the booking → the client → invoice. It runs by hand before a UI release, not per push.

**How the in-process runtime works** (`test/harness.mjs`):
- Routes come from the `functions/` file tree the way Pages builds them (`index` → the directory, `[x]` → a parameter), and `_middleware` runs first and calls `next()`.
- A path no function answers falls through to the SPA's HTML with 200, as on Pages, so the middleware's JSON 404 backstop is tested too.
- The handlers are esbuild's per-file transpile of the TypeScript to plain ES modules (`test/build.mjs`): no bundling, no wrapper and no source maps.

**Coverage** is Node's **built-in V8 coverage**, with no coverage dependency.
- The exact command is in `test/coverage.mjs` and printed by every run. Node is CI's `actions/setup-node` with `node-version: 22`, and the gate prints `node -v` every run.
- The unit is **lines of the emitted JavaScript per `functions/` file**: types and comments are stripped, and nothing is added. Every file must be counted, or the gate fails.

**The gate** (`npm test`; in CI, run with `--require-db`) passes only when all of these hold: 0 failed, 0 skipped, every `functions/` file counted, and lines ≥ **70 %**.
- It runs after the probes (the API tests write), and before the guard-off build used by P-RLS-ONLY.
- Its environment is only the OS variables plus `gd_app`'s URL, the session secret and the probe key. It gets no Neon API key.

## Options not taken
- **Vitest or c8:** a new dependency for what Node 22 does built in.
- **Coverage through `wrangler pages dev`:** Node doesn't instrument `workerd`. The probes stay black-box, and the in-process harness gets the coverage.
- **Source-mapped `.ts` coverage:** tried first. Node mapped most files to `.ts` but left the `[id]` route files unmapped, so the totals mixed two units. That number was withdrawn. Plain ESM output with no maps counts every file the same way.
- **A database mock:** the tenant guarantees live in RLS and the composite foreign keys, so a mock would test the wrong thing.

## Cost
- The API tests add about 15 s to each CI run, plus a little database time. Their writes die with the throwaway branch.
- **The coverage number needs its context.** A large share of the covered lines (about 38 % when measured on 12 Dec) are covered just by **loading** the modules: imports and top-level declarations. So quote the in-function figure (lines covered beyond import time), or both. A bare line figure doesn't mean that much of the logic is exercised.
- The browser smoke test is manual, so a UI regression between runs is caught only by review.

## Proof
- **CI on every push to main:** the step that runs `npm test` fails the run unless the gate holds. Its log prints the node version, the test count and the coverage.
- **Mutation control:** on a throwaway branch, `GET /api/invoices` was opened to every role. CI went red: the API test named "invoices: owner and front desk only…" failed, and so did the isolation probes. The branch was then deleted.
- **Live:** the case study's F6, 0 tests before and 43 after: https://hire.aqibchattha.com/samples/glowdesk-studio
