# ADR-008: No third-party observability: an `events` table and a local-only operator view

**Status:** accepted, 11 Dec 2026; updated 12 Dec 2026.

## Context
- Errors must be noticed within minutes (case study F9).
- Services such as Sentry need a new external account, and they send data to a third party.
- An operator view on a public host would expose platform-wide counts to visitors.

## Decision
- **Logs:**
  - A Functions middleware writes one JSON line per `/api` request: the route template, method, status, ms, `studio_id` and the query count.
  - No IP, no personal data; ids become `:id`.
  - Any `/api` path not in the route table logs as `/api/(unknown)`, so no visitor text reaches the logs.
- **Events:**
  - A 500 writes one row to `app.events` as `gd_app`: the route template, and the error's **name and SQLSTATE only**.
  - A database message can carry row values (a duplicate key, for example), so it is never stored.
  - Events older than 30 days are deleted by the lazy purge (ADR-011).
- **The operator view is not in the app at all.**
  - It is a local Node tool, kept outside this repository. It serves `http://127.0.0.1:8790/ops` and polls every 30 s.
  - It answers only a Host of 127.0.0.1 or localhost.
  - It reads as `gd_ops`. That password comes only from Neon's `reset_password` API, is held in memory, and is set back to NULL on exit (including on SIGINT, SIGTERM, SIGHUP and SIGBREAK).
- **`gd_ops`** (migration 0013) is LOGIN, without BYPASSRLS. It can only SELECT:
  - on `app.events`, through a policy for `gd_ops` alone, with no tenant set;
  - on two aggregate views owned by `gd_fn`: `ops_sandboxes(live, unpurged)` and `ops_rate(keys_1h, hits_1h, sandbox_keys_1h)`. Every column is an integer, with no name, email, id or key.
  - It gets no tenant table, no `studios`, `rate_hits` or `probe_keys`, and no EXECUTE.
- **The app answers 404 to any whole path segment `ops`.** That covers any case, %-encoded forms, `//`, dot segments, `;params` and a backslash. Without it, the SPA fallback would serve `/ops` with a 200. `/shops` and every app route are untouched.
- **The drill route** `/api/ops/drill` exists only when `DRILL_ENABLED=1` and the request's hostname is loopback.
  - In workerd, that hostname is the Host header, so the hostname check alone is not a defence.
  - The route is unreachable in any deployment for two reasons: the Cloudflare edge routes by Host, and `DRILL_ENABLED` is unset in every deployment.

## Options not taken
- **Sentry, or another hosted monitoring free tier:** a new account, and data leaving the system.
- **A hosted operator view behind an identity proxy:** it would need a paid or card-verified access product. A local tool needs nothing.
- **A public operator view:** it would expose platform-wide counts to visitors.

## Cost
- There is no alerting outside the operator's own console. Detection relies on someone running the view.
- The operator view needs the operator's machine and a Neon API key.

## Proof
- **CI on every push to main:** P-OPS (`ci/probes/opsprobe.mjs`):
  - O1: `gd_ops`'s exact scope, including column grants and CREATE rights. Controls that add a grant must make it fail.
  - O2 and O3: the views and the reads.
  - O4: a drill error becomes one event.
  - O5: retention (31 days old is deleted; 29 days old and new rows are kept).
  - O6: a purge failure becomes an event.
- **Unit tests** (`test/unit.test.mjs`): the `ops` segment rule, on both the paths it must refuse and the ones it must leave alone.
- **Live:** https://glowdesk-studio.aqibchattha.com/ops answers 404.
