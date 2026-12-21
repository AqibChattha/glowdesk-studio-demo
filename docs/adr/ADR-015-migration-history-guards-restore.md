# ADR-015: A migration history with write guards, a fail-closed key procedure, and a timed restore drill

**Status:** accepted, 12 Dec 2026.

## Context
- **On the `before` build (case study F10):** there were **0 migrations**. The schema had been applied by hand, nothing recorded what ran, and there was no restore procedure.
- **An incident during the rescue, 12 Dec 2026:** two migrations (0006 and 0007) were applied to the production **and** rescue branches from a file that was not yet committed or reviewed, seconds after it was written.
  - Production served no traffic yet, so nothing was exposed.
  - It showed that a migration history alone doesn't stop the wrong file from running.

## Decision
1. **A migration history.** `scripts/migrate.mjs` applies each file and writes its row in `app.schema_migrations` (version, sha256 checksum, `applied_at`) in **one transaction**.
   - It refuses an applied file whose bytes have changed ("edited after it was applied"), so a fix is always a new migration.
   - CI rebuilds its branch from empty on every run.
2. **Write guards W1–W7** (`scripts/migrate-guards.mjs`, a pure judge with seeds):
   - W1: the migrations folder must be clean (no untracked or modified file);
   - W2: every pending file must be on the upstream branch, byte-identical;
   - W3: production needs `--reviewed <ref>`, which is logged;
   - W4: production gets only migrations the `rescue` branch already has, with the same sha256;
   - W5: `--seed` needs proof that this run keyed the roles;
   - W6: the planted build's branch and its descendants are refused by pinned id and by name, even on a dry run;
   - W7: under CI, only `ci-<run>-<attempt>` branches in the pinned CI project.
   - **Together:** production gets only reviewed migrations that have already run on `rescue`.
3. **Role keys fail closed.** Neon's API can't reset the password of a role that has none, so `keyRole` (`ci/probes/neon.mjs`):
   1. sets a throwaway password (32 random bytes, in memory);
   2. replaces it at once through Neon's `reset_password` API;
   3. proves the throwaway is dead with a login that must fail (28P01).

   On **any** failure, the role is set back to `password null` and a refused login is confirmed. If even that fails, the run stops with "MAY BE LIVE".
4. **A restore drill** (a script kept with the operator's tools):
   - `drill-src` is a branch of `rescue` at its head. One studio's data is deleted on it at time T.
   - `drill` is `drill-src` restored to T − 60 s. All four record counts on `drill` are compared with `rescue`.
   - It deletes both drill branches in a `finally`, even on failure.
   - It is locked to the project and refuses production.
   - It refuses to start if the project's branch count would go over 5.

## Options not taken
- **A migration framework** (node-pg-migrate or similar): a new tool, and it wouldn't have stopped the incident above either. The guards are what stop it.
- **Editing an applied migration to fix it:** the checksum would no longer match what ran. Fixes go in the next number.
- **A nightly backup export:** Neon's point-in-time branching is already the backup, and the drill proves the restore.

## Cost
- Every production migration needs a review reference and a second apply (on `rescue` first).
- The keying proof in W5 stops accidents, not a determined operator.

## Proof
- **CI on every push to main:**
  - the guard seeds (`scripts/migrate-guards.mjs`): each rule refuses its bad case and passes the good one;
  - migrate from scratch on the run's own branch;
  - the roles keyed through `keyRole`, with its negative control.
- **The case study's F10:** a restore took 107 seconds, with every record count equal to the source: https://hire.aqibchattha.com/samples/glowdesk-studio
