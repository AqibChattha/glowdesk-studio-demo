// ci/run.mjs: the CI run (the isolation, definer, auth, bundle and ops probes, and the tests). GitHub Actions only.
// ONLY the glowdesk-studio-ci project (ci/probes/neon.mjs refuses any other name and glowdesk-studio's pinned id; migrate.mjs W7
// refuses it again). Per run: its own Neon branch ci-<run id>-<attempt> from the ci project's (empty) primary, migrated FROM
// SCRATCH by scripts/migrate.mjs (committed files only), gd_owner/gd_app keyed, seeded, then the probes. The
// branch is deleted at the end here AND by the workflow's always() step (ci/cleanup.mjs), whichever comes first.
// Secrets (NEON_API_KEY, NEON_PROJECT, PROBE_KEY, SESSION_SECRET) come from the env; values derived from them (role passwords, URIs)
// are masked with ::add-mask:: before anything could print them, and every printed line goes through neon.redact.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import './env.mjs';                                   // first: normalise + shape-check the secrets (never printed)
import * as neon from './probes/neon.mjs';
import { staleCiBranches } from './sweep.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'ci/out/checks'); fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, 'ci-writes.log');
const pg = createRequire(path.join(ROOT, 'package.json'))('pg');
const node = process.execPath;
// the OS basics only (never a secret): children get these plus exactly what they need
const OSENV = Object.fromEntries(['PATH', 'Path', 'HOME', 'USERPROFILE', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'CI']
  .filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const t0 = Date.now();
const GH = process.env.GITHUB_ACTIONS === 'true';
// the suite: full = everything; light = migrate from scratch, P-DEFINER, P-RLS-DB, P-BUNDLE, P-RLS-ONLY + its control (no P-RLS-API, no P-AUTH/P-ROLE)
const SUITE = process.env.CI_SUITE === 'light' ? 'light' : 'full';
console.log(`ci: suite ${SUITE}`);
const mask = (v) => { if (v) neon.addSecret(String(v)); };   // addSecret also emits ::add-mask:: under Actions
const say = (s) => console.log(neon.redact(s));
const steps = [];
let tPrev = Date.now();
const step = (name, pass, detail = '') => { const now = Date.now(), sec = Math.round((now - tPrev) / 1000); tPrev = now;
  steps.push({ step: name, pass: !!pass, sec, ...(detail ? { detail: neon.redact(String(detail)).slice(0, 400) } : {}) });
  say(`${pass ? 'PASS' : 'FAIL'} [${sec}s] ${name}${detail ? ` · ${detail}` : ''}`); return !!pass; };

for (const k of ['PROBE_KEY', 'SESSION_SECRET']) if (!neon.wellFormed(process.env[k] || '')) { console.error(`ci: ${k} is not set or malformed (never printed)`); process.exit(3); }
for (const k of ['NEON_API_KEY', 'PROBE_KEY', 'SESSION_SECRET']) neon.addSecret(process.env[k]);
// derived values, masked before first use (CI-CHECKLIST X3): the probe key's hash and the session secret's 12-char prefix
const PROBE_SHA = crypto.createHash('sha256').update(process.env.PROBE_KEY).digest('hex'); neon.addSecret(PROBE_SHA);
neon.addSecret(process.env.SESSION_SECRET.slice(0, 12));
const PID = neon.need();
await neon.guardProject(PID);                                     // glowdesk-studio-ci only; glowdesk-studio refused by id
const NAME = GH ? `ci-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || 1}` : `ci-local-${Date.now()}`;
if (!/^ci-[a-z0-9-]{3,60}$/.test(NAME)) { console.error('ci: bad branch name'); process.exit(2); }

// stale branches of crashed runs (ci-*, older than 3 h; never the primary)
for (const b of staleCiBranches(await neon.listBranches(PID), { own: NAME })) {
  await neon.deleteBranch(PID, b.id).then(() => say(`deleted the stale branch ${b.name}`), () => {}); }

let BR = null, server = null;
const writes = (what) => fs.appendFileSync(LOG, `${new Date().toISOString()} · ci/run.mjs · project glowdesk-studio-ci · branch ${NAME}${BR ? ` (${BR})` : ''} · ${what}\n`);
const ownerClient = async () => { const c = new pg.Client({ connectionString: await neon.uri(PID, BR, 'neondb_owner'), ssl: { rejectUnauthorized: true } }); c.on('error', () => {}); await c.connect(); return c; };
// a child's ::add-mask:: lines go straight to the runner (that is how GitHub learns the value) and never into captured text
const masks = (t) => String(t).split('\n').filter((l) => { if (l.startsWith('::add-mask::')) { process.stdout.write(l + '\n'); return false; } return true; }).join('\n');
const sh = (args, env = {}) => { const r = spawnSync(node, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
  const out = neon.redact(masks(`${r.stdout || ''}${r.stderr || ''}`).trim()); return { ok: r.status === 0, out, status: r.status }; };
const tail = (s, n = 6) => s.split('\n').filter((l) => /PASS|FAIL|STOPPED|refused|applied|roles ok|seed|error|Error/i.test(l)).slice(-n).join(' | ');

try {
  BR = await neon.createBranch(PID, NAME);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `branch_id=${BR}\n`);
  fs.writeFileSync(path.join(ROOT, 'ci/out/branch-id'), BR);
  writes('created from the primary');
  for (let i = 0; i < 60; i++) { if ((await neon.listBranches(PID)).find((b) => b.id === BR)?.current_state === 'ready') break; await new Promise((r) => setTimeout(r, 2000)); }
  await neon.assertNotBroken(PID, BR);

  // from scratch: the ci project's primary must stay empty (no app schema), so every run migrates 0001→latest itself
  { const c = await ownerClient(); const n = (await c.query("select count(*)::int n from pg_namespace where nspname = 'app'")).rows[0].n; await c.end();
    if (!step('the run branch starts empty (no app schema: migrate from scratch)', n === 0)) throw new Error('the ci primary has a schema'); }

  const mig = sh(['scripts/migrate.mjs', '--branch', NAME, '--go', '--log', LOG]);
  if (!step('migrate.mjs from scratch (W1 clean, W2 CI path, W7 ci project)', mig.ok, tail(mig.out))) throw new Error('migrate');

  const keyed = []; let appPw = null;
  { const c = await ownerClient();
    try { for (const role of ['gd_owner', 'gd_app']) { const r = await neon.keyRole(PID, BR, c, role); mask(r.pw); if (role === 'gd_app') appPw = r.pw; keyed.push(role); } }
    finally { await c.end(); } }
  writes('keyed gd_owner, gd_app (throwaway in SQL, reset_password via the API; throwaway dead)');
  step('gd_owner and gd_app keyed (keyRole: throwaway dead, no neon_superuser)', keyed.length === 2);

  const seed = sh(['scripts/migrate.mjs', '--branch', NAME, '--go', '--log', LOG, '--seed'], { GD_KEYED_BRANCH: BR, GD_KEYED_ROLES: keyed.join(',') });
  if (!step('seed (W5: after keying, this run)', seed.ok, tail(seed.out, 2))) throw new Error('seed');

  // the migration history equals migrations/: every file's version exactly once, each sha256 = the file's bytes (the same
  // hash migrate.mjs records), no extra row. Read only, as neondb_owner.
  { const MIGDIR = path.join(ROOT, 'migrations');
    const files = fs.readdirSync(MIGDIR).filter((f) => f.endsWith('.sql')).sort()
      .map((f) => ({ version: f.slice(0, -4), sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(MIGDIR, f))).digest('hex') }));
    const c = await ownerClient(); let led;
    try { led = (await c.query('select version, sha256 from app.schema_migrations order by version')).rows; } finally { await c.end(); }
    const key = (x) => `${x.version}:${x.sha256}`, same = files.map(key).join(',') === led.map(key).join(',');
    const missing = files.filter((f) => !led.some((r) => r.version === f.version)).map((f) => f.version);
    const extra = led.filter((r) => !files.some((f) => f.version === r.version)).map((r) => r.version);
    const differ = files.filter((f) => led.some((r) => r.version === f.version && r.sha256 !== f.sha256)).map((f) => f.version);
    step(`the migration history = migrations/ (${files.length} files: each version once, sha256 equal, no extra row)`, same && files.length > 0,
      same ? `${led.length} rows, ${files[0]?.version} … ${files.at(-1)?.version}, every sha256 equal` : `missing [${missing}] extra [${extra}] sha256 differs [${differ}]`); }

  { const c = await ownerClient();
    await c.query('begin'); await c.query('set local role gd_owner');
    await c.query(`insert into app.probe_keys (id, key_sha256) values (1, decode($1, 'hex')) on conflict (id) do update set key_sha256 = excluded.key_sha256, set_at = now()`,
      [PROBE_SHA]);
    await c.query('commit'); await c.end(); writes('app.probe_keys := sha256(PROBE_KEY)'); }

  const def = sh(['ci/probes/definerprobe.mjs', '--branch', NAME, '--controls']);
  step('P-DEFINER (catalog, D1, D2, D3, DB scans, controls N2a/N2b/N4/N5)', def.ok, tail(def.out, 12));
  const rls = sh(['ci/probes/rlsdb.mjs', '--branch', NAME, '--controls']);
  step('P-RLS-DB parts 1-5 (+ controls N1/N3)', rls.ok, tail(rls.out, 4));

  // the production build (vite only: tsc is its own BLOCKING workflow step) and P-BUNDLE on dist/
  const vite = spawnSync(node, ['node_modules/vite/bin/vite.js', 'build'], { cwd: ROOT, encoding: 'utf8', env: { ...OSENV } });
  if (!step('vite build (no VITE_ value in its env)', vite.status === 0, vite.status === 0 ? '' : neon.redact(vite.stderr).slice(-300))) throw new Error('build');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const BAD = [['sk-', /sk-[A-Za-z0-9]/], ['VITE_ADMIN', /VITE_ADMIN/], ['x-admin-token', /x-admin-token/i], ['postgres://', /postgres(ql)?:\/\//], ['npg_', /npg_[A-Za-z0-9]/],
    ['the session secret prefix', new RegExp(process.env.SESSION_SECRET.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))]];
  const hits = []; for (const f of walk(path.join(ROOT, 'dist'))) { const t = fs.readFileSync(f, 'latin1'); for (const [k, re] of BAD) if (re.test(t)) hits.push(`${k} in ${path.relative(ROOT, f)}`); }
  step('P-BUNDLE on dist/: 0 for sk-, VITE_ADMIN, x-admin-token, postgres://, npg_, the session secret prefix', hits.length === 0, hits.join('; ') || 'ok');

  // the probes against wrangler pages dev on the runner, each on a FRESH server (its own RATE_SALT, so login limits never carry over)
  const appUrl = new URL(await neon.uri(PID, BR, 'neondb_owner', { pooled: true })); appUrl.username = 'gd_app'; appUrl.password = appPw; mask(appUrl.toString());
  const start = async (label) => {
    // never probe someone else's server: :8788 must be free before this run's wrangler starts
    try { await fetch('http://127.0.0.1:8788/api/health', { signal: AbortSignal.timeout(2000) }); throw new Error('port 8788 is already serving: not starting (another server is up)'); }
    catch (e) { if (/already serving/.test(e.message)) throw e; }
    const RATE_SALT = crypto.randomBytes(32).toString('hex'); neon.addSecret(RATE_SALT);
    const env = { ...OSENV, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
      BUILD: (process.env.GITHUB_SHA || 'local').slice(0, 7), DATABASE_URL: appUrl.toString(), SESSION_SECRET: process.env.SESSION_SECRET, RATE_SALT, AI_KEY: 'sk-demo-glowdesk-NOT-A-REAL-KEY' };
    const w = spawn(node, ['node_modules/wrangler/bin/wrangler.js', 'pages', 'dev', 'dist', '--ip', '127.0.0.1', '--port', '8788', '--compatibility-date', '2026-05-01'],
      { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let log = ''; w.stdout.on('data', (d) => { log += d; }); w.stderr.on('data', (d) => { log += d; });
    const stop = () => new Promise((res) => { w.once('exit', res); try { process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(w.pid), '/T', '/F']) : process.kill(-w.pid, 'SIGTERM'); } catch { res(); } setTimeout(res, 5000); });
    for (let i = 0; i < 90; i++) { try { const r = await fetch('http://127.0.0.1:8788/api/health'); if (r.status === 200) return { stop, label }; } catch {} await new Promise((r) => setTimeout(r, 1000)); }
    await stop(); throw new Error(`wrangler (${label}) did not come up: ${neon.redact(log).slice(-400)}`);
  };
  // session ageing for s4auth (as devserve does it): fixed UPDATEs as gd_owner on a seed user's fresh sessions, logged
  const AGE_SQL = { expire: "expires_at = now() - interval '1 minute'", idle: "last_seen_at = now() - interval '8 hours 1 minute'", rotate: "rotated_at = now() - interval '61 minutes'" };
  const age = async (m) => {
    if (!m || !Object.hasOwn(AGE_SQL, m.op) || typeof m.email !== 'string' || !/^(owner|staff|desk)@[a-z]+\.test$/.test(m.email)) throw new Error('refused');
    const c = await ownerClient();
    try { const u = (await c.query("select u.id, u.studio_id from app.users u join app.studios s on s.id = u.studio_id where lower(u.email) = lower($1) and s.kind = 'seed'", [m.email])).rows[0];
      if (!u) throw new Error('not a seed user');
      await c.query('begin'); await c.query('set local role gd_owner'); await c.query("select set_config('app.studio_id', $1, true)", [u.studio_id]);
      const n = (await c.query(`update app.sessions set ${AGE_SQL[m.op]} where user_id = $1 and created_at > now() - interval '15 minutes' and revoked_at is null`, [u.id])).rowCount;
      await c.query('commit'); writes(`age ${m.op} for ${m.email}: ${n} row(s)`); return n;
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end().catch(() => {}); }
  };
  const probe = (script) => new Promise((resolve) => {
    const p = spawn(node, [script], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...OSENV, GD_BASE: 'http://127.0.0.1:8788', PROBE_KEY: process.env.PROBE_KEY } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('message', async (m) => { let res; try { res = { ok: true, n: await age(m) }; } catch (e) { res = { ok: false, error: neon.redact(e.message).slice(0, 200) }; } p.send({ id: m?.id, ...res }); });
    p.on('exit', (code) => resolve({ ok: code === 0, out: neon.redact(masks(out)) }));
  });
  const served = async (label, script, name) => { server = await start(label); try { const r = await probe(script); step(name, r.ok, tail(r.out, 3)); return r; } finally { await server.stop(); server = null; } };

  if (SUITE === 'full') {
    await served('guarded', 'ci/probes/s4iso.mjs', 'P-RLS-API (s4iso: 2 tenants x 3 roles, 0 foreign, cross-tenant writes refused)');
    await served('guarded', 'ci/probes/s4auth.mjs', 'P-AUTH / cookie + CSRF / P-ROLE (s4auth)');
  }

  // P-TEST: unit + API tests in process (test/harness.mjs) on this run's branch, AFTER the probes (the API tests write) and
  // BEFORE P-RLS-ONLY flips the guard. The child gets only the OS env plus gd_app's URL, the session secret and the probe key: no Neon key.
  { const t = spawnSync(node, ['test/coverage.mjs', '--require-db'], { cwd: ROOT, encoding: 'utf8',
      env: { ...OSENV, GD_TEST_DATABASE_URL: appUrl.toString(), SESSION_SECRET: process.env.SESSION_SECRET, PROBE_KEY: process.env.PROBE_KEY } });
    const out = neon.redact(masks(`${t.stdout || ''}${t.stderr || ''}`));
    for (const l of out.split('\n').filter((l) => /^(node v|command:|coverage:|tests:|  file )|^\s*✖|not ok|AssertionError|Error:/.test(l)).slice(0, 80)) console.log(`  ${l}`);
    step('tests + coverage (0 failed, 0 skipped, functions/** lines >= 70 %)', t.status === 0, out.split('\n').filter((l) => /^(coverage:|tests:)/.test(l)).join(' | ')); }

  // gd_ops's scope, the aggregate views, the drill's event (written by the test step), retention; control N7
  { const o = sh(['ci/probes/opsprobe.mjs', '--branch', NAME, '--controls'], { GD_TEST_DATABASE_URL: appUrl.toString() });   // O6 runs demo/start in process as gd_app
    step('P-OPS (O1 gd_ops scope, O2 views, O3 reads, O4 drill event, O5 retention, O6 purge failure → event; control N7)', o.ok, tail(o.out, 10)); }

  // P-RLS-ONLY: the guard-off TEST build (functions/_lib/guard.ts flipped in this throwaway checkout only), the same sweep
  const G = path.join(ROOT, 'functions/_lib/guard.ts'), orig = fs.readFileSync(G, 'utf8');
  fs.writeFileSync(G, orig.replace('export const API_TENANT_GUARD: boolean = true;', 'export const API_TENANT_GUARD: boolean = false;'));
  try {
    if (!step('P-RLS-ONLY setup: the guard-off test build (API tenant filters removed)', fs.readFileSync(G, 'utf8').includes('= false;'))) throw new Error('guard flip');
    await served('guard-off', 'ci/probes/s4iso.mjs', 'P-RLS-ONLY (s4iso on the guard-off build: RLS alone, 0 foreign, non-empty)');
    // P-RLS-ONLY's control: the same guard-off build with RLS switched off on app.clients (on THIS run's throwaway branch only, deleted at the
    // end) must FAIL s4iso: proof that the guard-off build really has no API tenant filter, so the pass above is RLS alone.
    { const c = await ownerClient();
      try { await c.query('begin'); await c.query('grant gd_owner to current_user'); await c.query('set local role gd_owner');
        await c.query('alter table app.clients no force row level security'); await c.query('alter table app.clients disable row level security'); await c.query('commit'); }
      finally { await c.end().catch(() => {}); }
      writes('P-RLS-ONLY control: RLS off on app.clients (this run branch only)'); }
    // the setup took effect EXACTLY: app.clients has RLS off and FORCE off, every other tenant table still has both
    { const c = await ownerClient();
      const t = (await c.query(`select c.relname, c.relrowsecurity rls, c.relforcerowsecurity frc from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r' and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'studio_id' and not a.attisdropped)`)).rows;
      await c.end();
      const exact = t.length >= 11 && t.every((r) => r.relname === 'clients' ? !r.rls && !r.frc : r.rls && r.frc);
      if (!step('P-RLS-ONLY control setup: exactly app.clients has RLS + FORCE off (the other tenant tables unchanged)', exact, `${t.length} tenant tables`)) throw new Error('P-RLS-ONLY control setup'); }
    server = await start('guard-off, RLS off on clients');
    try { const r = await probe('ci/probes/s4iso.mjs');
      // pass ONLY on s4iso's foreign-rows FAIL line for /api/clients (not on any other failure)
      const foreignLine = r.out.split('\n').find((l) => /^FAIL .*\/api\/clients\S* [1-9]\d* foreign/.test(l));
      step('P-RLS-ONLY control: guard-off build + RLS off on clients → s4iso FAILS with foreign clients rows (the guard-off build really has no API filter)', !r.ok && !!foreignLine,
        (foreignLine || 'no foreign-rows FAIL line for /api/clients').slice(0, 300)); }
    finally { await server.stop(); server = null; }
  } finally { fs.writeFileSync(G, orig); }
  const diff = spawnSync('git', ['diff', '--exit-code', '--', 'functions/_lib/guard.ts'], { cwd: ROOT });
  step('P-RLS-ONLY: the guard is restored (git diff clean); the guard-off build is never uploaded or deployed (no deploy step in the workflow)', diff.status === 0
    && !/pages\s+deploy|wrangler\s+deploy|wrangler-action/.test(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')));
} catch (e) {
  step('run', false, e.message);
} finally {
  if (server) await server.stop().catch(() => {});
  if (BR) { try { await neon.deleteBranch(PID, BR); writes('deleted'); say(`deleted the run branch ${NAME}`); } catch (e) { say(`branch delete failed here (the always() step retries): ${e.message}`); } }
}
const minutes = Number(((Date.now() - t0) / 60000).toFixed(2));
const ok = steps.length > 0 && steps.every((s) => s.pass);
const summary = JSON.stringify({ run: NAME, suite: SUITE, sha: process.env.GITHUB_SHA || null, when: new Date().toISOString(), minutes, pass: ok, steps }, null, 2);
if (/npg_[A-Za-z0-9]{8,}|postgres(ql)?:\/\/[^\s"]*@/.test(summary)) { console.error('ci: the summary holds a credential shape; not written'); process.exit(1); }
fs.writeFileSync(path.join(OUT, 'ci-summary.json'), summary + '\n');
say(`ci (${SUITE}): ${steps.filter((s) => s.pass).length}/${steps.length} ${ok ? 'PASS' : 'FAIL'} in ${minutes} min`);
process.exit(ok ? 0 : 1);
