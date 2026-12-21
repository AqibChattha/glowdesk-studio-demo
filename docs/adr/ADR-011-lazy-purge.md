# ADR-011: Expired sandboxes are purged lazily by the next visitor, throttled in the database (no scheduler)

**Status:** accepted, 12 Dec 2026. It replaces the nightly job first planned in ADR-007. Ships as migration `0011_lazy_purge.sql`.

## Context
- Visitor sandboxes expire after 24 h (ADR-007). `purge_expired()` deletes expired sandboxes, and their rows go with them by `ON DELETE CASCADE`.
- Every scheduler option adds something outward-facing:
  - a GitHub Actions schedule needs a production database credential in Actions;
  - a Cloudflare Cron Trigger needs a new Worker.
- Nothing purged `rate_hits`, so it only grew.
- The 50-live cap already ignores expired sandboxes (it counts `kind = 'sandbox' and expires_at > now()`). So a late purge costs storage only, never availability.

## Decision
- **`POST /api/demo/start` calls `purge_expired()` before it creates a sandbox.**
  - A purge failure is logged as one fixed line with only the SQLSTATE.
  - A failure never blocks the visitor.
- **The throttle lives in the database: at most one purge per 5-minute window.**
  - The first caller in each window (`date_bin('5 minutes', now(), 2000-01-01 UTC)`) claims it by inserting a marker row into `rate_hits` under a reserved key of 64 zeros.
  - The insert uses `ON CONFLICT DO NOTHING` on the primary key, so the claim is atomic. Every other caller in that window purges nothing and returns 0.
  - Real keys are SHA-256/HMAC outputs, so they never equal the reserved key.
- **The claimer deletes:**
  - expired sandboxes, with their rows (cascade);
  - `rate_hits` rows older than 2 h, markers included. Nothing reads rows that old: `rate_hit` reads this minute and the previous one, the sandbox cap this hour, and the throttle this window;
  - `events` older than 30 days (ADR-008).
- **The function keeps the same signature and shape** as before (tenant cleared first, restored once, one RETURN; ADR-010). The definer count stays 6, and `gd_app`'s EXECUTE grant is unchanged. `gd_fn` gains DELETE on `rate_hits` and `events`, plus SELECT on `events.at` only.

## Options not taken
- **A GitHub Actions schedule:** it would put a production credential in Actions, while CI is kept on the separate CI project only.
- **A Cloudflare Cron Trigger or Worker:** a new object to deploy, secure and watch, for a job that a request can do.
- **Purging on every `demo/start`, with no throttle:** one DELETE per visitor. Under a burst, concurrent purges contend for the same rows.
- **A new one-row "last purge" table:** a new table outside the tenant set would need its own grants, plus exceptions in the RLS and table-count probes. One reserved row in `rate_hits` needs neither.

## Cost
- Expired sandboxes stay until the next visitor after their expiry. That costs storage, not availability.
- The first visitor in each 5-minute window waits for the purge, and so does every concurrent `demo/start` in that window: their marker insert waits until the claimer commits.
  - The purge is a DELETE on an indexed condition (`studios_sandbox_live`: `expires_at` where `kind = 'sandbox'`), usually of 0–2 sandboxes, so the wait is short.
- "At most one purge per 5-minute window" is exact. Two calls either side of a window edge can both purge, so at most two in any 5-minute span. That is harmless.
- `demo/start` makes one extra database call.

## Proof
- **CI on every push to main:** `ci/probes/definerprobe.mjs` block **D4**, in one rolled-back transaction, with real clones. With this window unclaimed, the first `purge_expired()` called as `gd_app`:
  - removes a sandbox that expired 1 h ago, with its rows;
  - keeps a live sandbox, the template and the seed studios;
  - deletes a 3 h old `rate_hits` row and keeps this minute's;
  - leaves exactly one marker for the window.
- **Control in the same block:** a second expired sandbox survives the next call in the same window (it is throttled, so it returns 0). So the "gone" check is not vacuous.
- **Control N6:** widening the predicate to `< now() + 1 day` must make D4 fail.
- **CI P-OPS O5** checks the 30-day events retention.
