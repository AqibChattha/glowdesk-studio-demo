// migrate-guards.mjs: the write rules migrate.mjs enforces before ANY Neon write (added after 0006/0007 were applied
// from uncommitted files). Pure: migrate.mjs gathers the facts; this decides. `node scripts/migrate-guards.mjs` runs the seeds.
//
//   W1  no untracked or modified file under migrations/ (git status --porcelain --untracked-files=all -- migrations)
//   W2  every pending file is on origin's branch, byte-identical (the upstream blob = the working file's blob)
//   W3  the PRIMARY branch (production) needs --reviewed <review ref>: the migrations have been reviewed
//   W4  the PRIMARY branch gets only what is already on `rescue` with the same sha256 (tested there first)
//   W5  --seed only after keyRole keyed gd_owner AND gd_app on THIS branch in THIS run (the marker mkrescue sets)
//   W6  the branch is never broken: its pinned id, any branch named broken/broken-drill, or any descendant of one
//   W7  under GitHub Actions (CI) only the glowdesk-studio-ci project, never glowdesk-studio (by name and by its pinned id), only
//       its own per-run branch ci-<run id>-<attempt> (never production / rescue / broken / the primary), and never --reviewed
//   W2's CI path: in CI on the glowdesk-studio-ci project only, a pending file counts as pushed when HEAD is the commit the run
//       was triggered for (GITHUB_SHA: CI only ever runs pushed commits) and the tree is clean. Never for glowdesk-studio.
// Dry runs are never refused by W1–W5 (they write nothing); W6 and W7 refuse even a dry run.

export const BROKEN_IDS = ['br-sample-broken-0000'];                  // Neon branch `broken`, pinned by id (not derived from names alone); a sample id in this copy
export const DENY_NAMES = ['broken', 'broken-drill'];
export const CI_PROJECT = 'glowdesk-studio-ci';
export const MAIN_PROJECT_IDS = ['example-prod-00000000'];           // glowdesk-studio: production, rescue, broken (a sample id in this copy)
export const CI_PROJECT_ID = 'example-ci-000000000';                 // glowdesk-studio-ci, the only project CI may write (a sample id in this copy)
export const REVIEWED_RE = /^[A-Za-z0-9._:@#\/ -]{6,160}$/;          // e.g. "review 2026-12-12 02:29 migrations 0008-0009 approved"

/** ids that are broken or descend from it: the pinned ids, any branch with a denied name, and their descendants (via parent_id) */
export function deniedIds(branches) {
  const denied = new Set([...BROKEN_IDS, ...branches.filter((b) => DENY_NAMES.includes(b.name)).map((b) => b.id)]);
  for (let grew = true; grew;) { grew = false;
    for (const b of branches) if (b.parent_id && denied.has(b.parent_id) && !denied.has(b.id)) { denied.add(b.id); grew = true; } }
  return denied;
}

/** facts → the list of refusals (empty = allowed).
 *  { go, seed, target: {id, name, primary}, branches, porcelain, pending: [{version, sha256}], upstreamSha: {version: sha|null},
 *    reviewed, rescueLedger: {version: sha} | null, keyed: {branch, roles: []} | null } */
export function judge(f) {
  const why = [];
  if (deniedIds(f.branches || []).has(f.target.id) || DENY_NAMES.includes(f.target.name)) why.push('W6 refused: the planted build\'s branch (broken) or a descendant of it');
  if (f.ci && (f.project?.name !== CI_PROJECT || f.project?.id !== CI_PROJECT_ID || MAIN_PROJECT_IDS.includes(f.project?.id))) why.push('W7 refused: CI runs only on the glowdesk-studio-ci project');
  if (f.ci && !/^ci-(\d+-\d+|local-\d+)$/.test(f.target?.name || '')) why.push('W7 refused: CI writes only to its own per-run branch (ci-<run id>-<attempt>), never production, rescue, broken or the primary');
  if (f.ci && f.reviewed) why.push('W7 refused: --reviewed (primary-branch writes) is never used in CI');
  if (!f.go) return why;
  const ciPushed = f.ci && f.project?.name === CI_PROJECT && f.project?.id === CI_PROJECT_ID && f.headIsCiSha === true;
  const dirty = (f.porcelain || '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
  if (dirty.length) why.push(`W1 refused: migrations/ is not clean (${dirty.map((l) => l.slice(3)).join(', ')}): commit and push first`);
  for (const p of f.pending || []) {
    const up = f.upstreamSha?.[p.version];
    if (ciPushed) continue;                                              // W2's CI path (see the header)
    if (!up) why.push(`W2 refused: ${p.version} is not on origin's branch: push it first`);
    else if (up !== p.sha256) why.push(`W2 refused: ${p.version} differs from origin's copy (${up.slice(0, 12)} ≠ ${p.sha256.slice(0, 12)})`);
  }
  if (f.target.primary && (f.pending || []).length) {
    if (!f.reviewed || !REVIEWED_RE.test(f.reviewed)) why.push('W3 refused: the primary branch needs --reviewed <review ref> (only reviewed migrations go to production)');
    if (!f.rescueLedger) why.push('W4 refused: no rescue migration history to compare with');
    else for (const p of f.pending) if (f.rescueLedger[p.version] !== p.sha256) why.push(`W4 refused: ${p.version} is not on rescue with the same sha256 (test it there first)`);
  }
  if (f.seed && !(f.keyed && f.keyed.branch === f.target.id && ['gd_owner', 'gd_app'].every((r) => f.keyed.roles?.includes(r))))
    why.push('W5 refused: --seed only right after keyRole keyed gd_owner and gd_app on this branch in this run (use mkrescue.mjs --seed)');
  return why;
}

// ---- seeds: each rule must refuse its case, and a clean case must pass
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const R = { id: 'br-rescue', name: 'rescue', primary: false }, P = { id: 'br-prod', name: 'production', primary: true };
  const branches = [{ id: 'br-prod', name: 'production' }, { id: 'br-rescue', name: 'rescue', parent_id: 'br-prod' },
    { id: 'br-sample-broken-0000', name: 'renamed-broken', parent_id: 'br-prod' }, { id: 'br-kid', name: 'kid', parent_id: 'br-sample-broken-0000' }];
  const m8 = { version: '0008_x', sha256: 'a'.repeat(64) };
  const ok = { go: true, branches, target: R, porcelain: '', pending: [m8], upstreamSha: { '0008_x': 'a'.repeat(64) } };
  const cases = [
    ['clean, pushed, rescue → allowed', ok, null],
    ['dry run on a dirty tree → allowed (writes nothing)', { ...ok, go: false, porcelain: '?? migrations/0008_x.sql' }, null],
    ['W1 untracked file', { ...ok, porcelain: '?? migrations/0008_x.sql' }, 'W1'],
    ['W1 modified file', { ...ok, porcelain: ' M migrations/0007_y.sql' }, 'W1'],
    ['W2 not on origin', { ...ok, upstreamSha: {} }, 'W2'],
    ['W2 differs from origin', { ...ok, upstreamSha: { '0008_x': 'b'.repeat(64) } }, 'W2'],
    ['W3 primary without --reviewed', { ...ok, target: P, rescueLedger: { '0008_x': 'a'.repeat(64) } }, 'W3'],
    ['W3 primary with a junk --reviewed', { ...ok, target: P, reviewed: '$(x)', rescueLedger: { '0008_x': 'a'.repeat(64) } }, 'W3'],
    ['W4 primary, not on rescue', { ...ok, target: P, reviewed: 'review 02:29 approved', rescueLedger: {} }, 'W4'],
    ['W4 primary, other sha on rescue', { ...ok, target: P, reviewed: 'review 02:29 approved', rescueLedger: { '0008_x': 'c'.repeat(64) } }, 'W4'],
    ['primary, reviewed and on rescue → allowed', { ...ok, target: P, reviewed: 'review 02:29 approved', rescueLedger: { '0008_x': 'a'.repeat(64) } }, null],
    ['W5 --seed without keying', { ...ok, seed: true }, 'W5'],
    ['W5 --seed keyed on another branch', { ...ok, seed: true, keyed: { branch: 'br-other', roles: ['gd_owner', 'gd_app'] } }, 'W5'],
    ['W5 --seed with one role keyed', { ...ok, seed: true, keyed: { branch: 'br-rescue', roles: ['gd_app'] } }, 'W5'],
    ['--seed after keying both → allowed', { ...ok, seed: true, keyed: { branch: 'br-rescue', roles: ['gd_owner', 'gd_app'] } }, null],
    ['W6 broken by pinned id (renamed)', { ...ok, target: { id: 'br-sample-broken-0000', name: 'renamed-broken' } }, 'W6'],
    ['W6 a descendant of broken', { ...ok, target: { id: 'br-kid', name: 'kid' } }, 'W6'],
    ['W6 refuses even a dry run', { ...ok, go: false, target: { id: 'br-sample-broken-0000', name: 'x' } }, 'W6'],
    ['CI on glowdesk-studio-ci, HEAD = GITHUB_SHA, no upstream → allowed', { ...ok, target: { id: 'br-ci', name: 'ci-123-1' }, upstreamSha: {}, ci: true, headIsCiSha: true, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, null],
    ['W7 CI pointed at glowdesk-studio (by name)', { ...ok, ci: true, headIsCiSha: true, project: { id: 'other-id', name: 'glowdesk-studio' } }, 'W7'],
    ['W7 CI pointed at glowdesk-studio\'s id, even renamed -ci', { ...ok, ci: true, headIsCiSha: true, project: { id: 'example-prod-00000000', name: 'glowdesk-studio-ci' } }, 'W7'],
    ['W7 refuses even a CI dry run on glowdesk-studio', { ...ok, go: false, ci: true, project: { id: 'example-prod-00000000', name: 'glowdesk-studio' } }, 'W7'],
    ['W2 the CI path never applies to glowdesk-studio (not CI env)', { ...ok, upstreamSha: {}, ci: false, headIsCiSha: true, project: { id: 'example-prod-00000000', name: 'glowdesk-studio' } }, 'W2'],
    ['W2 CI on the ci project but HEAD is not the run\'s commit', { ...ok, target: { id: 'br-ci', name: 'ci-123-1' }, upstreamSha: {}, ci: true, headIsCiSha: false, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, 'W2'],
    ['W7 CI on its project but --branch production', { ...ok, ci: true, headIsCiSha: true, target: { id: 'br-p', name: 'production', primary: true }, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, 'W7'],
    ['W7 CI on its project but --branch rescue', { ...ok, ci: true, headIsCiSha: true, target: { id: 'br-r', name: 'rescue' }, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, 'W7'],
    ['W7 CI with --reviewed', { ...ok, ci: true, headIsCiSha: true, reviewed: 'review x approved', target: { id: 'br-ci', name: 'ci-123-1' }, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, 'W7'],
    ['W7 CI on a project named glowdesk-studio-ci but another id', { ...ok, ci: true, headIsCiSha: true, target: { id: 'br-ci', name: 'ci-123-1' }, project: { id: 'look-alike-1', name: 'glowdesk-studio-ci' } }, 'W7'],
    ['W1 still applies in CI (dirty tree)', { ...ok, target: { id: 'br-ci', name: 'ci-123-1' }, upstreamSha: {}, porcelain: '?? migrations/0099_x.sql', ci: true, headIsCiSha: true, project: { id: 'example-ci-000000000', name: 'glowdesk-studio-ci' } }, 'W1'],
  ];
  let pass = 0;
  for (const [name, facts, want] of cases) {
    const why = judge(facts);
    const good = want === null ? why.length === 0 : why.some((w) => w.startsWith(want));
    pass += good; console.log(`${good ? 'PASS' : 'FAIL'} ${name}${why.length ? ` · ${why[0]}` : ''}`);
  }
  console.log(`migrate-guards seeds: ${pass}/${cases.length}`);
  process.exit(pass === cases.length ? 0 : 1);
}
