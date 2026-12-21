# Architecture decision records

Glowdesk Studio's architecture decisions, as built.

**This is the published edition.** Each record keeps the decision, why it was made, the options not taken and what it costs. Its proof points to public artefacts only: this repository's CI, the live app and the case study. The full working record of each decision, with its reviews and evidence, is kept privately.

- **Live app:** https://glowdesk-studio.aqibchattha.com
- **Case study:** https://hire.aqibchattha.com/samples/glowdesk-studio. Its F1–F10 are the failures of the `before` build that these records refer to.

**Format:** status (a date) · context · decision · options not taken · cost · proof (what would fail if the decision were broken).

| ADR | Title |
|---|---|
| [ADR-001](ADR-001-shared-tables-rls.md) | Shared tables, `studio_id` on every row, RLS |
| [ADR-002](ADR-002-roles-force-rls.md) | Roles: `gd_owner` owns, `gd_app` runs; FORCE RLS; no BYPASSRLS for either |
| [ADR-003](ADR-003-rls-scope-studio-only.md) | RLS answers only "which studio"; roles inside a studio are enforced in the API |
| [ADR-004](ADR-004-server-sessions.md) | Server-side sessions with an HMAC-signed id; expiry and rotation |
| [ADR-005](ADR-005-hosts.md) | Hosts: `glowdesk-studio.aqibchattha.com`; the older sample's hosts untouched |
| [ADR-006](ADR-006-neon-branches.md) | Neon branch layout; the planted build's branch isolated, then deleted |
| [ADR-007](ADR-007-visitor-sandboxes.md) | Visitor sandboxes from a template; capped; generated logins; no visitor signup |
| [ADR-008](ADR-008-observability-in-house.md) | No third-party observability: an `events` table and a local-only operator view |
| [ADR-009](ADR-009-react-vite-exception.md) | A React + Vite front end |
| [ADR-010](ADR-010-definer-role.md) | `gd_fn` (NOLOGIN, BYPASSRLS) owns the six definer functions |
| [ADR-011](ADR-011-lazy-purge.md) | Expired sandboxes are purged lazily by the next visitor, throttled in the database (no scheduler) |
| [ADR-012](ADR-012-batched-reads-keyset.md) | Batched reads and keyset pagination; the query count only for the probe key |
| [ADR-013](ADR-013-test-pyramid-coverage.md) | The test pyramid and the coverage floor |
| [ADR-014](ADR-014-blocking-types-deploy-from-green.md) | A blocking type check, and deploys only from a green main (a soft gate) |
| [ADR-015](ADR-015-migration-history-guards-restore.md) | A migration history with write guards, a fail-closed key procedure, and a timed restore drill |
| [ADR-016](ADR-016-secrets-server-only.md) | Secrets live on the server only; the probe key is stored as a hash |
| [ADR-017](ADR-017-escaping-csp.md) | Text-only rendering and a strict CSP |
