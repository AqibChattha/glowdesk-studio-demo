// ci/cleanup.mjs: the workflow's always() step. Deletes THIS run's Neon branch (ci-<run id>-<attempt>) in the glowdesk-studio-ci
// project if ci/run.mjs did not (a crash, a cancel, a timeout). Only a branch whose name is this run's ci-… name, never the primary
// (neon.deleteBranch refuses it), and only in glowdesk-studio-ci (neon.guardProject refuses any other project, glowdesk-studio by id).
import './env.mjs';                                   // first: normalise + shape-check the secrets (never printed)
import * as neon from './probes/neon.mjs';
import { staleCiBranches } from './sweep.mjs';

const PID = neon.need();
await neon.guardProject(PID);
const NAME = `ci-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || 1}`;
if (!/^ci-\d+-\d+$/.test(NAME)) { console.error('cleanup: not in a GitHub Actions run'); process.exit(2); }
const all = await neon.listBranches(PID);
const b = all.find((x) => x.name === NAME);
if (b) { await neon.deleteBranch(PID, b.id); console.log(`cleanup: deleted ${NAME}`); } else console.log(`cleanup: ${NAME} is already gone`);
// the stale sweep here too (ci-* older than 3 h, never the primary, never this run's)
for (const x of staleCiBranches(all, { own: NAME })) { try { await neon.deleteBranch(PID, x.id); console.log(`cleanup: deleted the stale branch ${x.name}`); } catch (e) { console.log(`cleanup: stale ${x.name} not deleted (${neon.redact(e.message).slice(0, 120)})`); } }
const left = (await neon.listBranches(PID)).map((x) => x.name);
console.log(`cleanup: the ci project's branches now: ${left.join(', ')}`);
