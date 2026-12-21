// P-RLS-ONLY (F1): the API's own tenant filter. ALWAYS true in this repository. Only the CI job flips it to false
// in its throwaway checkout to build the guard-off TEST build (`ci/run.mjs`), which proves RLS alone keeps tenants apart when the
// API "forgets a where". That build is never uploaded or deployed (the workflow has no deploy step, and CI checks this file is
// restored). There is deliberately no env var or runtime switch for it.
export const API_TENANT_GUARD: boolean = true;
