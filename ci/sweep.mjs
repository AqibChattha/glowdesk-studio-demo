// ci/sweep.mjs: which branches of the glowdesk-studio-ci project a CI run may delete as left over by a crashed / cancelled run
// (CI-CHECKLIST X4). Pure, seeded: node ci/sweep.mjs --seed. Only names ci-<digits>-<digits> (a GitHub run id + attempt) or
// ci-local-<digits>, never the primary/default branch, never this run's own branch, and only when older than maxAgeMs.
export const CI_BRANCH_RE = /^ci-(\d+-\d+|local-\d+)$/;
export function staleCiBranches(branches, { now = Date.now(), maxAgeMs = 3 * 3600e3, own = null } = {}) {
  return branches.filter((b) => CI_BRANCH_RE.test(b.name) && !b.primary && !b.default && b.name !== own
    && Number.isFinite(Date.parse(b.created_at)) && now - Date.parse(b.created_at) > maxAgeMs);
}
if (process.argv.includes('--seed')) {
  const now = Date.parse('2026-12-12T12:00:00Z'), old = '2026-12-12T08:00:00Z', fresh = '2026-12-12T11:30:00Z';
  const cases = [
    ['a crashed run (job failed before delete), 4 h old → swept', [{ name: 'ci-123-1', created_at: old }], 1],
    ['a run still going (30 min) → kept', [{ name: 'ci-124-1', created_at: fresh }], 0],
    ['the primary, even if named ci-… → kept', [{ name: 'ci-1-1', created_at: old, primary: true }], 0],
    ['production / rescue / broken names → kept', [{ name: 'production', created_at: old }, { name: 'rescue', created_at: old }, { name: 'broken', created_at: old }], 0],
    ['a look-alike name (ci-run-x, ci-123) → kept', [{ name: 'ci-run-x', created_at: old }, { name: 'ci-123', created_at: old }], 0],
    ['this run\'s own branch → kept', [{ name: 'ci-125-1', created_at: old }], 0, 'ci-125-1'],
    ['no created_at → kept', [{ name: 'ci-126-1' }], 0],
  ];
  let bad = 0;
  for (const [n, bs, want, own] of cases) { const got = staleCiBranches(bs, { now, own }).length; const ok = got === want; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}`); }
  console.log(`sweep seeds: ${cases.length - bad}/${cases.length}`); process.exit(bad ? 1 : 0);
}
