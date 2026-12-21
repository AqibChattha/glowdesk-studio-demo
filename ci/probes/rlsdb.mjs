// rlsdb.mjs: P-RLS-DB parts 1–5 (F1), on one branch of the CI project (glowdesk-studio-ci only: ./neon.mjs).
// Each block is ONE transaction as neondb_owner that is always ROLLED BACK (the temporary `grant gd_app` and every write go with it).
//   (1) every app table with a studio_id column has RLS and FORCE; there are at least 11 (the tenant tables)
//   (2) gd_app: no BYPASSRLS, not superuser, not in neon_superuser, owns nothing in app, no INSERT/UPDATE/DELETE on rate_hits
//   (3) as gd_app with tenant A: SELECT / UPDATE / DELETE on B's rows reach 0 rows, per tenant table; A sees exactly its own count
//   (4) INSERT a client with B's studio_id → 42501; the control INSERT into A succeeds
//   (5) tenant unset → 0 rows from every tenant table
// Tables gd_app cannot SELECT at all (events: INSERT only) are skipped by (3)/(5): no privilege is stronger than a filtered read.
// Controls (with --controls): N1 (one tenant table loses FORCE) and N3 (its policy dropped) must each make the block FAIL.
// Usage (CI, from ci/run.mjs): node ci/probes/rlsdb.mjs --branch <name> [--controls]. Writes ci/out/checks/rlsdb-<branch>.json.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as neon from './neon.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pg = createRequire(path.join(HERE, 'package.json'))('pg');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const BRANCH = arg('--branch'), CONTROLS = process.argv.includes('--controls');
if (!BRANCH) { console.error('rlsdb: --branch <name> is required'); process.exit(2); }

export const C1 = `do $$ declare tb text; n bigint; a uuid; b uuid; own bigint; tabs text[]; nb int;
begin
  -- (1)
  select array_agg(c.relname::text order by c.relname) into tabs from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'app' and c.relkind = 'r' and exists (select 1 from pg_attribute x where x.attrelid = c.oid and x.attname = 'studio_id' and not x.attisdropped);
  assert coalesce(array_length(tabs, 1), 0) >= 11, format('FAIL (1): %s tables with studio_id, expected >= 11', coalesce(array_length(tabs, 1), 0));
  select count(*) into nb from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'app' and c.relname = any(tabs) and not (c.relrowsecurity and c.relforcerowsecurity);
  assert nb = 0, format('FAIL (1): %s tenant table(s) without RLS + FORCE', nb);
  -- (2)
  assert not (select rolbypassrls or rolsuper from pg_roles where rolname = 'gd_app'), 'FAIL (2): gd_app has BYPASSRLS or superuser';
  assert not exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member
    where u.rolname = 'gd_app' and g.rolname = 'neon_superuser'), 'FAIL (2): gd_app is in neon_superuser';
  assert not exists (select 1 from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'app' and pg_get_userbyid(c.relowner) = 'gd_app'),
    'FAIL (2): gd_app owns a relation in app';
  assert not (has_table_privilege('gd_app', 'app.rate_hits', 'insert') or has_table_privilege('gd_app', 'app.rate_hits', 'update')
    or has_table_privilege('gd_app', 'app.rate_hits', 'delete')), 'FAIL (2): gd_app can write rate_hits';
  -- the two seed tenants and A's own counts (as neondb_owner, before switching role)
  select id into a from app.studios where kind = 'seed' order by name limit 1;
  select id into b from app.studios where kind = 'seed' and id <> a order by name limit 1;
  assert a is not null and b is not null, 'FAIL: two seed studios are needed';
  create temp table _own (tname text, cnt bigint) on commit drop;
  foreach tb in array tabs loop
    execute format('select count(*) from app.%I where studio_id = $1', tb) into own using a;
    insert into _own values (tb, own);
  end loop;
  grant select on _own to gd_app;
  perform set_config('role', 'gd_app', true);
  -- (5) tenant unset
  perform set_config('app.studio_id', '', true);
  foreach tb in array tabs loop
    continue when not has_table_privilege('gd_app', format('app.%I', tb), 'select');   -- no SELECT at all (events: insert only) is stronger
    execute format('select count(*) from app.%I', tb) into n;
    assert n = 0, format('FAIL (5): %s rows of %s with the tenant unset', n, tb);
  end loop;
  -- (3) as A: B's rows are invisible and unwritable; A sees exactly its own
  perform set_config('app.studio_id', a::text, true);
  foreach tb in array tabs loop
    continue when not has_table_privilege('gd_app', format('app.%I', tb), 'select');
    execute format('select count(*) from app.%I where studio_id = $1', tb) into n using b;
    assert n = 0, format('FAIL (3): A selects %s of B''s rows in %s', n, tb);
    execute format('select count(*) from app.%I', tb) into n;
    assert n = (select x.cnt from _own x where x.tname = tb), format('FAIL (3): A sees %s rows of %s, its own count is %s', n, tb, (select x.cnt from _own x where x.tname = tb));
    if has_table_privilege('gd_app', format('app.%I', tb), 'update') then
      execute format('update app.%I set studio_id = studio_id where studio_id = $1', tb) using b; get diagnostics n = row_count;
      assert n = 0, format('FAIL (3): A updated %s of B''s rows in %s', n, tb);
    end if;
    if has_table_privilege('gd_app', format('app.%I', tb), 'delete') then
      execute format('delete from app.%I where studio_id = $1', tb) using b; get diagnostics n = row_count;
      assert n = 0, format('FAIL (3): A deleted %s of B''s rows in %s', n, tb);
    end if;
  end loop;
  -- (4) an INSERT naming B is refused (42501); the control INSERT into A works
  begin insert into app.clients (studio_id, name) values (b, 'rlsdb'); raise exception 'FAIL (4): an INSERT with B''s studio_id was accepted';
    exception when insufficient_privilege then null; end;
  insert into app.clients (studio_id, name) values (a, 'rlsdb control');
end $$`;

// Controls N1 / N3, applied in the rolled-back transaction before the main block (as the table owner, gd_owner)
const CONTROLS_SQL = {
  'N1 clients without FORCE': ['grant gd_owner to current_user', 'set local role gd_owner', 'alter table app.clients no force row level security', 'reset role'],
  'N3 clients policy dropped, RLS off': ['grant gd_owner to current_user', 'set local role gd_owner', 'drop policy clients_tenant on app.clients',
    'alter table app.clients disable row level security', 'reset role'],
};

const PID = neon.need();
await neon.guardProject(PID);
const br = (await neon.listBranches(PID)).find((b) => b.name === BRANCH)?.id;
if (!br) { console.error(`rlsdb: no branch ${BRANCH}`); process.exit(2); }
const c = new pg.Client({ connectionString: await neon.uri(PID, br, 'neondb_owner'), ssl: { rejectUnauthorized: true } }); c.on('error', () => {});
await c.connect();
const results = [];
const block = async (name, stmts, expectFail = false) => {
  let error = null;
  try { await c.query('begin'); for (const s of stmts) await c.query(s); } catch (e) { error = neon.redact(e.message).slice(0, 300); }
  finally { await c.query('rollback').catch(() => {}); }
  const pass = expectFail ? !!error && /FAIL/.test(error) : !error;
  results.push({ block: name, pass, ...(error ? { error } : {}) });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${error ? ` · ${error}` : ''}`);
};
try {
  await block('P-RLS-DB parts 1-5', ['grant gd_app to current_user', C1]);
  if (CONTROLS) for (const [name, sql] of Object.entries(CONTROLS_SQL)) await block(`control ${name} (P-RLS-DB must FAIL)`, [...sql, 'grant gd_app to current_user', C1], true);
} finally { await c.end().catch(() => {}); }
const ok = results.every((r) => r.pass);
const dir = path.join(HERE, '../out/checks'); fs.mkdirSync(dir, { recursive: true });
const text = JSON.stringify({ probe: 'P-RLS-DB', branch: BRANCH, when: new Date().toISOString(), controls: CONTROLS, pass: ok, results }, null, 2);
if (/npg_|postgres:\/\//.test(text)) { console.error('rlsdb: the result holds a credential shape; not written'); process.exit(1); }
fs.writeFileSync(path.join(dir, `rlsdb-${BRANCH}.json`), text + '\n');
console.log(`${ok ? 'P-RLS-DB PASS' : 'P-RLS-DB FAIL'}`);
process.exit(ok ? 0 : 1);
