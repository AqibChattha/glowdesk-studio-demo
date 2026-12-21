// migrate.mjs: applies migrations/NNNN_*.sql in order to one Neon branch. Dry run unless --go.
//
//   node scripts/migrate.mjs --branch <name>                       # dry run: the checks and the pending list; no writes
//   node scripts/migrate.mjs --branch <name> --go --log <file>     # apply; every write is appended to <file>
//   ... --go --log <file> --seed [--reset]                          # then the seed tenants (never on the primary branch)
//   ... --branch production --go --log <file> --reviewed "<review ref>"   # the primary: reviewed migrations only
//
// Each file runs as neondb_owner in ONE transaction with its history row (app.schema_migrations: version + sha256), so a file is
// either fully applied and recorded or not at all. An applied file whose bytes changed stops the run (write a new migration).
// F10's proof of the migration history: CI's reset from empty, and the restore drill.
//
// Guards, all checked before the first write:
//   - the Neon project must be glowdesk-studio (or glowdesk-studio-ci); NEON_API_KEY and NEON_PROJECT come from the process env
//     or the Windows user environment, are held in memory and never printed; absent → refuse;
//   - never `broken`: refused by BRANCH ID (the ids of the branches named broken / broken-drill, and every branch descended
//     from one of them), by name, and by content (a gd_broken role, or any table in schema public: the planted app);
//   - no role password goes through SQL (0001 creates roles without one); after 0001 every gd_* role is checked for no
//     neon_superuser membership and the right BYPASSRLS flag.
// Write rules W1–W6 (scripts/migrate-guards.mjs, with seeds; added after 0006/0007 went out uncommitted): before --go,
// migrations/ must be clean and every pending file on origin's branch byte-identical; the primary needs --reviewed and gets only
// what rescue already has with the same sha256; --seed only right after keyRole (mkrescue.mjs sets the marker); broken's id is
// pinned. migrations/ files are LF everywhere (.gitattributes), so the sha256 of the disk file equals origin's blob.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CI_PROJECT, CI_PROJECT_ID, deniedIds, DENY_NAMES, judge, MAIN_PROJECT_IDS } from './migrate-guards.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIG = path.join(ROOT, 'migrations');
const API = 'https://console.neon.tech/api/v2';
const PROJECTS = ['glowdesk-studio', 'glowdesk-studio-ci'];
const ROLES = { gd_owner: { login: true, bypass: false }, gd_app: { login: true, bypass: false }, gd_fn: { login: false, bypass: true }, gd_ops: { login: true, bypass: false } };

const secrets = new Set();
const redact = (s) => { let t = String(s); for (const v of secrets) t = t.split(v).join('[redacted]');
  return t.replace(/postgres(ql)?:\/\/[^\s'"]+/g, 'postgres://[redacted]').replace(/npg_[A-Za-z0-9]+/g, '[redacted]'); };
const stop = (msg, code = 2) => { console.error('migrate: STOPPED: ' + redact(msg)); process.exit(code); };

// ---- arguments
const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const BRANCH = arg('--branch'), GO = argv.includes('--go'), LOG = arg('--log'), REVIEWED = arg('--reviewed');
if (!BRANCH || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(BRANCH)) stop('--branch <name> is required (lower-case letters, digits, dashes)');
if (GO && !LOG) stop('--go needs --log <file>: every Neon write is logged');
const SEED = argv.includes('--seed'), RESET = argv.includes('--reset');
if (SEED && !GO) stop('--seed writes: it needs --go --log <file>');

// ---- credentials: process env, else the Windows user environment (a var set after this shell started); memory only
function fromUserScope(name) {
  if (process.platform !== 'win32') return;
  let out = '';
  try { out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH || process.env.Path } }); } catch { return; }
  const m = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith(name + ' '))?.match(/\sREG_(?:EXPAND_)?SZ\s+(.*)$/);
  if (m && m[1].trim()) process.env[name] = m[1].trim();
}
for (const k of ['NEON_API_KEY', 'NEON_PROJECT']) if (!process.env[k]) fromUserScope(k);
const KEY = process.env.NEON_API_KEY, PID = process.env.NEON_PROJECT;
if (!KEY || !/^[\x21-\x7e]{16,512}$/.test(KEY)) stop('NEON_API_KEY is not set (process or User scope) or is malformed; its value is never printed. Nothing was sent.', 3);
if (!PID || !/^[a-z0-9-]{3,64}$/.test(PID)) stop('NEON_PROJECT is not set (process or User scope) or is not a project id. Nothing was sent.', 3);
secrets.add(KEY);

async function call(method, p) {
  let r;
  try { r = await fetch(API + p, { method, headers: { authorization: `Bearer ${KEY}`, accept: 'application/json' } }); }
  catch (e) { throw new Error(`Neon API ${method} ${p}: request failed (${redact(e.message).slice(0, 200)})`); }
  const text = await r.text();
  if (!r.ok) throw new Error(`Neon API ${method} ${p}: HTTP ${r.status} ${redact(text).slice(0, 300)}`);
  return JSON.parse(text);
}

const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`; };
const logWrite = (what) => appendFileSync(LOG, `${stamp()} · migrate.mjs · project ${PID} · branch ${BRANCH} (${target.id}) · ${what}\n`);
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- the project and the branch, by id
const CI = process.env.GITHUB_ACTIONS === 'true';
if (CI && PID !== CI_PROJECT_ID) stop('W7 refused: CI runs only on the pinned glowdesk-studio-ci project id. Nothing was sent.');
if (CI && MAIN_PROJECT_IDS.includes(PID)) stop('W7 refused: CI runs only on the glowdesk-studio-ci project (NEON_PROJECT is glowdesk-studio). Nothing was sent.');
const project = (await call('GET', `/projects/${PID}`)).project;
if (CI && (project?.name !== CI_PROJECT || MAIN_PROJECT_IDS.includes(project?.id))) stop('W7 refused: CI runs only on the glowdesk-studio-ci project');
if (!PROJECTS.includes(project?.name)) stop(`NEON_PROJECT is "${project?.name ?? '?'}": migrate.mjs runs only on ${PROJECTS.join(' / ')}`);
const branches = (await call('GET', `/projects/${PID}/branches`)).branches;
const target = branches.find((b) => b.name === BRANCH);
if (!target) stop(`no branch named "${BRANCH}" in ${project.name}`);
if (deniedIds(branches).has(target.id))   // W6: broken's pinned id, any branch named broken/broken-drill, and their descendants
  stop(`refused by branch id: "${BRANCH}" is broken's branch or descends from it`);
if (DENY_NAMES.includes(BRANCH)) stop(`refused by name: "${BRANCH}"`);
if (SEED && (target.primary || target.default)) stop('--seed is refused on the primary branch: it holds the schema and the template only');   // a backstop: the id check above runs first

// ---- connect as neondb_owner, direct (DDL needs a session); the URI and its password stay in memory
const q = new URLSearchParams({ branch_id: target.id, role_name: 'neondb_owner', database_name: 'neondb', pooled: 'false' });
const url = new URL((await call('GET', `/projects/${PID}/connection_uri?${q}`)).uri);
secrets.add(decodeURIComponent(url.password)); secrets.add(url.toString());
url.searchParams.delete('sslmode'); url.searchParams.delete('channel_binding');
let pg;
try { pg = createRequire(path.join(ROOT, 'package.json'))('pg'); } catch { stop('the pg driver is missing: run `npm ci` (pinned in package-lock.json)'); }
const c = new pg.Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: true } });
c.on('error', (e) => stop(e.message));
await c.connect().catch((e) => stop(`connect: ${e.message}`));
const rows = async (sql, p) => (await c.query(sql, p)).rows;

try {
  // content guard: the planted app (gd_broken, tables in public) must not be on the target
  const [g] = await rows(`select (select count(*)::int from pg_roles where rolname = 'gd_broken') broken_role,
    (select count(*)::int from pg_tables where schemaname = 'public') public_tables`);
  if (g.broken_role || g.public_tables) stop(`refused by content: "${BRANCH}" has ${g.broken_role ? 'the gd_broken role' : ''}${g.broken_role && g.public_tables ? ' and ' : ''}${g.public_tables ? `${g.public_tables} table(s) in schema public` : ''} (the planted app)`);

  // what would run
  const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) if (!/^[0-9]{4}_[a-z0-9_]+\.sql$/.test(f)) stop(`bad migration file name ${f}`);
  const all = files.map((f) => { const b = readFileSync(path.join(MIG, f)); return { version: f.slice(0, -4), sha256: sha(b), text: b.toString('utf8') }; });
  const [{ ledger }] = await rows(`select to_regclass('app.schema_migrations') is not null ledger`);
  const applied = ledger ? await rows('select version, sha256 from app.schema_migrations order by version') : [];
  for (const a of applied) {
    const f = all.find((x) => x.version === a.version);
    if (!f) stop(`${a.version} is applied on "${BRANCH}" but has no file here`);
    if (f.sha256 !== a.sha256) stop(`${a.version} was edited after it was applied (sha256 ${a.sha256.slice(0, 12)} → ${f.sha256.slice(0, 12)}): write a new migration`);
  }
  const done = new Set(applied.map((a) => a.version));
  const pending = all.filter((m) => !done.has(m.version));
  if (applied.length && pending.some((p) => p.version < applied[applied.length - 1].version)) stop('a pending migration sorts before an applied one');
  console.log(`migrate: project ${project.name} · branch ${BRANCH}${target.primary || target.default ? ' (primary)' : ''} · guards passed (id, name, content)`);
  console.log(`migrate: applied ${applied.length}: ${applied.map((a) => a.version).join(', ') || '-'}`);
  console.log(`migrate: pending ${pending.length}: ${pending.map((p) => `${p.version} (${p.sha256.slice(0, 12)})`).join(', ') || '-'}`);

  // W1–W5, before the first write
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (GO && (pending.length || SEED)) {
    const facts = { go: true, seed: SEED, branches, ci: process.env.GITHUB_ACTIONS === 'true', project: { id: project.id, name: project.name },
      headIsCiSha: process.env.GITHUB_ACTIONS === 'true' && /^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA || '') && git('rev-parse', 'HEAD').trim() === process.env.GITHUB_SHA, target: { id: target.id, name: target.name, primary: !!(target.primary || target.default) },
      pending: pending.map(({ version, sha256 }) => ({ version, sha256 })), reviewed: REVIEWED,
      keyed: process.env.GD_KEYED_BRANCH ? { branch: process.env.GD_KEYED_BRANCH, roles: (process.env.GD_KEYED_ROLES || '').split(',') } : null };
    facts.porcelain = git('status', '--porcelain', '--untracked-files=all', '--', 'migrations');
    let up = null;
    if (!facts.headIsCiSha) try { up = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}').trim(); } catch { console.error('migrate: WARNING: this branch has no upstream'); }
    if (up) { try { git('fetch', '-q', up.split('/')[0]); } catch (e) { console.error(`migrate: WARNING: git fetch failed (${String(e.message).split('\n')[0].slice(0, 120)}): origin can't be checked, so W2 refuses`); up = null; } }   // fail closed
    facts.upstreamSha = {};
    for (const p of pending) { try { facts.upstreamSha[p.version] = up ? sha(execFileSync('git', ['show', `${up}:migrations/${p.version}.sql`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })) : null; } catch { facts.upstreamSha[p.version] = null; } }
    if (facts.target.primary && pending.length) {                 // W4: what rescue already has (read only)
      const rb = branches.find((b) => b.name === 'rescue');
      facts.rescueLedger = null;
      if (rb) {
        const ru = new URL((await call('GET', `/projects/${PID}/connection_uri?${new URLSearchParams({ branch_id: rb.id, role_name: 'neondb_owner', database_name: 'neondb', pooled: 'false' })}`)).uri);
        secrets.add(decodeURIComponent(ru.password)); ru.searchParams.delete('sslmode'); ru.searchParams.delete('channel_binding');
        const rc = new pg.Client({ connectionString: ru.toString(), ssl: { rejectUnauthorized: true } }); rc.on('error', () => {});
        await rc.connect();
        try { facts.rescueLedger = Object.fromEntries((await rc.query('select version, sha256 from app.schema_migrations')).rows.map((r) => [r.version, r.sha256])); }
        finally { await rc.end().catch(() => {}); }
      }
    }
    const why = judge(facts);
    if (why.length) stop(`nothing was written:\n  ${why.join('\n  ')}`);
    console.log(`migrate: write rules passed (W1 clean, W2 ${facts.headIsCiSha ? 'CI path: HEAD is the pushed commit GITHUB_SHA' : 'on ' + up}${facts.target.primary ? `, W3 reviewed "${REVIEWED}", W4 on rescue` : ''}${SEED ? ', W5 keyed in this run' : ''})`);
  }
  if (!GO) { console.log('migrate: dry run: nothing was written (add --go --log <file> to apply)'); }
  else {
    for (const m of pending) {
      try {
        await c.query('begin');
        await c.query(m.text);
        await c.query('reset role');
        await c.query('insert into app.schema_migrations (version, sha256) values ($1, $2)', [m.version, m.sha256]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback').catch(() => {});
        logWrite(`FAILED ${m.version} (rolled back): ${redact(e.message).slice(0, 200)}`);
        stop(`${m.version} failed and was rolled back: ${e.message}`, 1);
      }
      logWrite(`applied ${m.version} sha256 ${m.sha256}${REVIEWED ? ` · reviewed: ${REVIEWED}` : ''}`);
      console.log(`migrate: applied ${m.version}`);
    }
  }

  // role checks, once the roles exist
  const rr = await rows(`select r.rolname, r.rolcanlogin login, r.rolbypassrls bypass, r.rolsuper super,
      exists (select 1 from pg_auth_members a join pg_roles g on g.oid = a.roleid where a.member = r.oid and g.rolname = 'neon_superuser') neon_su
    from pg_roles r where r.rolname = any($1)`, [Object.keys(ROLES)]);
  if (rr.length) {
    const bad = rr.filter((r) => r.neon_su || r.super || r.login !== ROLES[r.rolname].login || r.bypass !== ROLES[r.rolname].bypass);
    if (bad.length) stop(`role check FAILED: ${bad.map((r) => `${r.rolname} (login ${r.login}, bypassrls ${r.bypass}, superuser ${r.super}, neon_superuser ${r.neon_su})`).join('; ')}`, 1);
    console.log(`migrate: roles ok: ${rr.map((r) => `${r.rolname}${r.bypass ? ' (bypassrls)' : ''}${r.login ? '' : ' (nologin)'}`).join(', ')}; none in neon_superuser`);
  }

  // the seed tenants: seed/seed.ts, bundled, run with exactly one secret in its env (the owner URL, memory only)
  if (SEED) {
    const OS = ['SystemRoot', 'SYSTEMROOT', 'windir', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME'];
    const env = (extra) => ({ ...Object.fromEntries(OS.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])), ...extra });
    // esbuild's JS API (on Linux, node_modules/esbuild/bin/esbuild is the native binary, so `node bin/esbuild` fails in CI)
    const esb = spawnSync(process.execPath, ['-e', "require('esbuild').buildSync({ entryPoints: ['seed/seed.ts'], bundle: true, platform: 'node', format: 'esm', outfile: '.seed/seed.mjs', logLevel: 'error' })"],
      { cwd: ROOT, encoding: 'utf8', env: env({}) });
    if (esb.status !== 0) stop(`seed bundle failed: ${esb.stderr.slice(-400)}`, 1);
    const run = spawnSync(process.execPath, ['.seed/seed.mjs', ...(RESET ? ['--reset'] : [])], { cwd: ROOT, encoding: 'utf8',
      env: env({ DATABASE_URL: url.toString() }) });
    const out = redact((run.stdout + run.stderr).trim());
    logWrite(`seed${RESET ? ' --reset' : ''}: exit ${run.status}: ${out.split('\n').pop().slice(0, 200)}`);
    console.log(`migrate: seed: ${out}`);
    if (run.status !== 0) stop('the seed failed', 1);
  }
} finally { await c.end().catch(() => {}); }
