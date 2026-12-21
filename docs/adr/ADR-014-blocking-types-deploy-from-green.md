# ADR-014: A blocking type check, and deploys only from a green main (a soft gate)

**Status:** accepted, 12 Dec 2026; updated 13 Dec 2026.

## Context
- **On the `before` build (case study F4):** `tsc --noEmit` reported **2 errors**, both planted (TS2322 in Calendar, TS2554 in Invoices). A `build:skip-tsc` script built the app anyway, and nothing ran on push: there was no CI.
- **On a private repository on GitHub's free plan,** branch protection and rulesets are not available (the API answers 403). So "GitHub refuses a red merge" can't be enforced there.

## Decision
1. **Types:**
   - The 2 errors are fixed at the source, with no suppression: `@ts-ignore`, `as any` and `: any` are at 0.
   - `build:skip-tsc` is removed.
   - `tsc --noEmit` is a **blocking** CI step, before the seeds and probes.
2. **Two CI suites** (`.github/workflows/ci.yml`):
   - **full** on every push to main and on a manual dispatch;
   - **light** on pushes to `rescue-1` and on pull requests;
   - other branches trigger nothing, and a feature branch is checked by a dispatched full run;
   - each run gets its own throwaway branch of the separate Neon project `glowdesk-studio-ci`, deleted afterwards.
3. **Deploys only from green, as a soft gate.** The deploy script (kept with the operator's tools) refuses unless:
   - the commit is on main's history, with the type-check commit as an ancestor;
   - the newest completed CI run at **that exact commit** on main is a success of the **full** suite;
   - the build runs with an allowlisted environment (no Cloudflare or Neon values reach `npm ci` or the build), and the bundle's secret scan passes on **this** `dist/`.

   It then deploys with `BUILD` set to the short commit hash. After deploying, it requires `/api/health` to answer **200 with `X-Glowdesk-Build`** equal to that hash. Anything else fails loudly and prints the rollback.
4. **A release bar for stability:** the last 10 completed full runs on main are green, counting at most one run per distinct commit.

## Options not taken
- **GitHub Pro, for branch protection on a private repository:** a paid plan.
- **Cloudflare's Git integration:** it deploys every push with no CI gate, and needs Cloudflare's GitHub app.
- **Counting every run in the stability bar, including repeated manual dispatches:** that would measure button presses, not stability.

## Cost
- **The gate is soft:** GitHub itself won't refuse a red push to main. Every deploy goes through the deploy script, which logs the CI run it relied on, so a bypass would show in the deploy log.
  - On a public repository, branch protection can make it a hard gate.
- **CI minutes:** each full run takes about 3–4 minutes, well within the free plan's monthly minutes.

## Proof
- **CI on every push to main:** the `tsc` step runs before everything else.
  - A control run that re-planted TS2554 failed at that step, and every later step was skipped.
- **Live:** `/api/health` on https://glowdesk-studio.aqibchattha.com answers 200 with `X-Glowdesk-Build`, the commit it was deployed from.
- **The case study's F4:** 2 code errors before, 0 after: https://hire.aqibchattha.com/samples/glowdesk-studio
