// ci/neon-seeds.mjs: the CI copy of neon.mjs refuses glowdesk-studio by its pinned id BEFORE any request (CI-CHECKLIST X1), and
// only names glowdesk-studio-ci. Offline: fetch is replaced by a trap, so a refusal that came too late would FAIL here.
let sent = 0;
globalThis.fetch = async () => { sent++; throw new Error('trap: a request was sent'); };
const neon = await import('./probes/neon.mjs');
const cases = [];
const refuses = async (pid) => { try { await neon.guardProject(pid); return false; } catch (e) { return /refused/.test(e.message); } };
cases.push(['PROJECT_NAME is glowdesk-studio-ci', neon.PROJECT_NAME === 'glowdesk-studio-ci']);
cases.push(['glowdesk-studio\'s id is pinned as denied', neon.DENIED_PROJECT_IDS.includes('example-prod-00000000')]);
cases.push(['guardProject(glowdesk-studio\'s id) refuses with no request sent', (await refuses('example-prod-00000000')) && sent === 0]);
cases.push(['guardProject(any other id) refuses with no request sent', (await refuses('some-other-project-123')) && sent === 0]);
cases.push(['example-ci-000000000 is the only allowed id', neon.ALLOWED_PROJECT_IDS.join() === 'example-ci-000000000']);
let bad = 0;
for (const [n, ok] of cases) { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}`); }
console.log(`neon CI guard seeds: ${cases.length - bad}/${cases.length}`); process.exit(bad ? 1 : 0);
