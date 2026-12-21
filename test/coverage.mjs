// P-TEST (F6): build, test, measure. `npm test` (CI: ci/run.mjs step "tests + coverage").
//   1. node test/build.mjs (functions/** → .test-build, CommonJS + inline source maps);
//   2. node --test over test/*.test.mjs with the runner's BUILT-IN V8 coverage (Node >= 22: --experimental-test-coverage,
//      --test-coverage-include for functions only, an lcov report in coverage/lcov.info, --enable-source-maps);
//   3. the bar: 0 failed, 0 skipped (--require-db: the API tests must have run), API line coverage (functions/**, from the lcov
//      LF/LH totals) >= 70 %. Prints the node version, the test count and the coverage, and exits 1 if any part misses.
// On Node < 22 (no coverage include/lcov flags) it runs the tests and reports "coverage: not measured (node < 22)".
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FLOOR = 70, needDb = process.argv.includes('--require-db');
const problems0 = [];
const count = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : e.name.endsWith('.ts') ? 1 : 0), 0);
const EXPECT = count(path.join(ROOT, 'functions'));
const major = Number(process.versions.node.split('.')[0]);
console.log(`node ${process.version}`);
const b = spawnSync(process.execPath, ['test/build.mjs'], { cwd: ROOT, stdio: 'inherit' });
if (b.status !== 0) process.exit(1);
const files = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/${f}`);
const cov = major >= 22;
fs.rmSync(path.join(ROOT, 'coverage'), { recursive: true, force: true });
if (cov) fs.mkdirSync(path.join(ROOT, 'coverage'));
const args = ['--test',
  ...(cov ? ['--experimental-test-coverage', '--test-coverage-include=.test-build/functions/**',
    '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', '--test-reporter-destination=coverage/lcov.info'] : ['--test-reporter=spec']),
  ...files];
console.log(`command: node ${args.join(' ')}`);
const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: process.env });
const out = `${r.stdout || ''}${r.stderr || ''}`;
process.stdout.write(out.split('\n').filter((l) => !/^\s*$/.test(l)).slice(-80).join('\n') + '\n');
const num = (k) => Number(out.match(new RegExp(`ℹ ${k} (\\d+)`))?.[1] ?? NaN);
const tests = num('tests'), pass = num('pass'), fail = num('fail'), skipped = num('skipped');
let pct = null, files_ = 0;
if (cov && fs.existsSync(path.join(ROOT, 'coverage/lcov.info'))) {
  // per lcov record (SF … end_of_record; Node writes LH before LF): only .test-build/functions/** counts, every file once
  let lf = 0, lh = 0, rec = null;
  const per = [], other = [];
  for (const line of fs.readFileSync(path.join(ROOT, 'coverage/lcov.info'), 'utf8').split('\n')) {
    if (line.startsWith('SF:')) rec = { sf: line.slice(3).replace(/\\/g, '/'), lf: 0, lh: 0 };
    else if (rec && line.startsWith('LF:')) rec.lf = Number(line.slice(3));
    else if (rec && line.startsWith('LH:')) rec.lh = Number(line.slice(3));
    else if (rec && line.startsWith('end_of_record')) {
      const m = rec.sf.match(/(?:^|\/)\.test-build\/(functions\/.+)$/);
      if (m) { lf += rec.lf; lh += rec.lh; per.push(`${m[1]} ${rec.lh}/${rec.lf}`); } else other.push(rec.sf.split('/').slice(-2).join('/'));
      rec = null;
    }
  }
  files_ = per.length;
  for (const p of per.sort()) console.log(`  file ${p}`);
  if (other.length) console.log(`  not counted (outside .test-build/functions): ${other.length} (${other.slice(0, 4).join(', ')}${other.length > 4 ? ' …' : ''})`);
  pct = lf ? (100 * lh) / lf : 0;
  console.log(`coverage: functions/** lines ${lh}/${lf} = ${pct.toFixed(1)} % over ${files_} files (emitted JS, types and comments stripped; lcov: coverage/lcov.info)`);
  if (files_ !== EXPECT) problems0.push(`coverage counted ${files_} files, expected ${EXPECT} (every functions/ file)`);
} else console.log(`coverage: not measured (${cov ? 'no lcov written' : 'node < 22'})`);
const problems = [...problems0];
if (r.status !== 0 || !(fail === 0)) problems.push(`failed ${fail}`);
if (!(tests > 0) || !(pass > 0)) problems.push('no tests ran');
if (needDb && !(skipped === 0)) problems.push(`skipped ${skipped} (the API tests need the database)`);
if (cov && !(pct >= FLOOR)) problems.push(`coverage ${pct === null ? 'missing' : pct.toFixed(1) + ' %'} < ${FLOOR} %`);
console.log(`tests: ${tests} (pass ${pass}, fail ${fail}, skipped ${skipped}) · ${problems.length ? 'FAIL: ' + problems.join('; ') : 'PASS'}`);
process.exit(problems.length ? 1 : 0);
