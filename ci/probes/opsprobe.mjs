// opsprobe.mjs: P-OPS (F9, ADR-008), on one branch of the CI project (glowdesk-studio-ci only: ./neon.mjs).
// Each block is ONE transaction as neondb_owner that is always ROLLED BACK (the temporary role grants and every write go with it).
//   O1 gd_ops: LOGIN, no BYPASSRLS, not superuser, not in neon_superuser; on every relation in app it has SELECT on exactly
//      events, ops_sandboxes and ops_rate and NO other privilege anywhere (has_table_privilege false on each tenant table);
//      no EXECUTE on any app function; gd_app has no SELECT on events or the ops views
//   O2 the views expose aggregates only: exactly ops_sandboxes(live, unpurged) and ops_rate(keys_1h, hits_1h, sandbox_keys_1h),
//      all integer; no name, email, id or key column
//   O3 as gd_ops: both views give one row; events is readable; app.clients and app.studios are refused (42501)
//   O4 the test step's drill wrote an error event: level error, route /api/ops/drill, msg "DrillError" (name only), no studio
//   O5 retention: events 31 days old go at the purge's claim; 29 days old and new ones stay
//   O6 a purge failure is not silent: a real earlier bug is re-made on this throwaway branch (gd_fn loses SELECT
//      (at) on events; the window's marker is cleared so the next demo/start claims), then POST /api/demo/start runs in process
//      (test/harness.mjs, the test build, as gd_app): it must still answer 201 (the sandbox is created), and exactly one error event "PurgeError 42501" with
//      route /api/demo/start must appear (0 before). The grant is restored in a finally block, then O5's purge runs clean again.
//      These writes are COMMITTED, on the CI run's own branch only (deleted with it). Needs GD_TEST_DATABASE_URL + SESSION_SECRET.
// Controls (once per run): N7 gd_ops gains SELECT on app.clients → O1 must FAIL; N8 gd_ops gains SELECT on ONE column of
// app.users (column grants) → O1 must FAIL.
// Usage (CI, from ci/run.mjs, after the test step): node ci/probes/opsprobe.mjs --branch <name> [--controls].
import { createRequire } from 'node:module';
import * as neon from './neon.mjs';

const pg = createRequire(import.meta.url)('pg');
const argv = process.argv.slice(2);
const BRANCH = argv[argv.indexOf('--branch') + 1], CONTROLS = argv.includes('--controls');
if (!BRANCH || argv.indexOf('--branch') < 0) { console.error('opsprobe: --branch <name> is required'); process.exit(2); }

export const O1 = `do $$ declare r record; bad text := ''; begin
  assert (select rolcanlogin and not rolbypassrls and not rolsuper from pg_roles where rolname = 'gd_ops'), 'FAIL O1: gd_ops must be LOGIN, no BYPASSRLS, not superuser';
  assert not exists (select 1 from pg_auth_members a join pg_roles g on g.oid = a.roleid join pg_roles u on u.oid = a.member
    where u.rolname = 'gd_ops' and g.rolname = 'neon_superuser'), 'FAIL O1: gd_ops is in neon_superuser';
  for r in select c.oid, c.relname, p.priv from pg_class c join pg_namespace s on s.oid = c.relnamespace
      cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) p(priv)
      where s.nspname = 'app' and c.relkind in ('r', 'v', 'm', 'p') loop
    if has_table_privilege('gd_ops', r.oid, r.priv) <> (r.priv = 'select' and r.relname in ('events', 'ops_sandboxes', 'ops_rate')) then
      bad := bad || format('%s on %s; ', r.priv, r.relname); end if;
  end loop;
  -- column-level grants count too (a GRANT SELECT (col) passes has_table_privilege's check), on every relation
  for r in select c.oid, c.relname, p.priv from pg_class c join pg_namespace s on s.oid = c.relnamespace
      cross join unnest(array['select','insert','update','references']) p(priv)
      where s.nspname = 'app' and c.relkind in ('r', 'v', 'm', 'p') loop
    if has_any_column_privilege('gd_ops', r.oid, r.priv) and not (r.priv = 'select' and r.relname in ('events', 'ops_sandboxes', 'ops_rate')) then
      bad := bad || format('column %s on %s; ', r.priv, r.relname); end if;
  end loop;
  assert bad = '', format('FAIL O1: gd_ops privileges off the list: %s', bad);
  assert not has_schema_privilege('gd_ops', 'app', 'create'), 'FAIL O1: gd_ops can CREATE in schema app';
  assert not has_database_privilege('gd_ops', current_database(), 'create'), 'FAIL O1: gd_ops can CREATE schemas in this database';
  assert not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'app' and has_function_privilege('gd_ops', p.oid, 'execute')),
    'FAIL O1: gd_ops can EXECUTE an app function';
  assert not (has_table_privilege('gd_app', 'app.events', 'select') or has_table_privilege('gd_app', 'app.ops_sandboxes', 'select') or has_table_privilege('gd_app', 'app.ops_rate', 'select')),
    'FAIL O1: gd_app reads the feed or an ops view';
end $$`;
const O2 = `do $$ begin
  assert (select string_agg(table_name || '.' || column_name || ':' || data_type, ',' order by table_name, ordinal_position) from information_schema.columns
    where table_schema = 'app' and table_name in ('ops_sandboxes', 'ops_rate'))
    = 'ops_rate.keys_1h:integer,ops_rate.hits_1h:integer,ops_rate.sandbox_keys_1h:integer,ops_sandboxes.live:integer,ops_sandboxes.unpurged:integer',
    'FAIL O2: the ops views are not exactly the 5 integer aggregate columns';
end $$`;
const asOps = ['grant gd_ops to current_user', 'set local role gd_ops'];
const O3 = [...asOps, `do $$ begin
  assert (select count(*) from app.ops_sandboxes) = 1 and (select count(*) from app.ops_rate) = 1, 'FAIL O3: a view did not give one row';
  perform count(*) from app.events;
  begin perform 1 from app.clients limit 1; raise exception 'FAIL O3: gd_ops read app.clients'; exception when insufficient_privilege then null; end;
  begin perform 1 from app.studios limit 1; raise exception 'FAIL O3: gd_ops read app.studios'; exception when insufficient_privilege then null; end;
end $$`];
const O4 = [...asOps, `do $$ begin
  assert (select count(*) from app.events where level = 'error' and route = '/api/ops/drill' and msg = 'DrillError' and studio_id is null and at > now() - interval '1 hour') >= 1,
    'FAIL O4: no DrillError event from the test step (the 500 path did not write app.events)';
  assert not exists (select 1 from app.events where msg ~ '@|\\d{1,3}(\\.\\d{1,3}){3}'), 'FAIL O4: an event message holds an email or IP shape';
end $$`];
const O5 = ['grant gd_app to current_user', 'grant gd_fn to current_user', 'set local role gd_app',
  `insert into app.events (level, route, msg, at) values ('info', '/o5', 'O5old', now() - interval '31 days'), ('info', '/o5', 'O5keep', now() - interval '29 days'), ('info', '/o5', 'O5new', now())`,
  'reset role', 'set local role gd_fn',
  `delete from app.rate_hits where key_hash = repeat('0', 64) and window_start = date_bin(interval '5 minutes', now(), timestamptz '2000-01-01 00:00:00+00')`,
  'reset role', 'set local role gd_app', 'select app.purge_expired()', 'reset role', ...asOps, `do $$ begin
  assert (select string_agg(msg, ',' order by msg) from app.events where route = '/o5') = 'O5keep,O5new', 'FAIL O5: retention removed the wrong events (want O5old gone, O5keep and O5new kept)';
end $$`];

const PID = neon.need();
await neon.guardProject(PID);
const br = (await neon.listBranches(PID)).find((b) => b.name === BRANCH)?.id;
if (!br) { console.error(`opsprobe: no branch ${BRANCH}`); process.exit(2); }
const c = new pg.Client({ connectionString: await neon.uri(PID, br, 'neondb_owner'), ssl: { rejectUnauthorized: true } }); c.on('error', () => {});
await c.connect();
const results = [];
async function o6() {
  const name = 'O6 a purge failure: demo/start still 201 (created), one PurgeError 42501 event (0 before)';
  const purgeEvents = async () => { await c.query('begin'); try { for (const s of asOps) await c.query(s);
    return (await c.query("select count(*)::int n from app.events where route = '/api/demo/start' and msg = 'PurgeError 42501' and level = 'error'")).rows[0].n; }
    finally { await c.query('rollback').catch(() => {}); } };
  let error = null, detail = '';
  try {
    if (!process.env.GD_TEST_DATABASE_URL || !process.env.SESSION_SECRET) throw new Error('needs GD_TEST_DATABASE_URL and SESSION_SECRET');
    const before = await purgeEvents();
    await c.query('begin'); await c.query('set local role gd_owner'); await c.query('revoke select (at) on app.events from gd_fn'); await c.query('reset role');
    await c.query('grant gd_fn to current_user'); await c.query('set local role gd_fn');
    await c.query("delete from app.rate_hits where key_hash = repeat('0', 64) and window_start = date_bin(interval '5 minutes', now(), timestamptz '2000-01-01 00:00:00+00')");
    await c.query('commit');
    const { request } = await import('../../test/harness.mjs');
    const r = await request({ DATABASE_URL: process.env.GD_TEST_DATABASE_URL, SESSION_SECRET: process.env.SESSION_SECRET, RATE_SALT: (await import('node:crypto')).randomBytes(16).toString('hex'), BUILD: 'opsprobe' },
      'POST', '/api/demo/start', { body: {}, headers: { 'cf-connecting-ip': '203.0.113.66' } });
    const after = await purgeEvents();
    detail = `demo/start ${r.status}; PurgeError 42501 events before ${before}, after ${after}`;
    if (!(before === 0 && r.status === 201 && after === 1)) throw new Error(detail);   // 201: the sandbox was still created
  } catch (e) { error = neon.redact(e.message).slice(0, 300); }
  finally {
    await c.query('rollback').catch(() => {});
    try { await c.query('begin'); await c.query('set local role gd_owner'); await c.query('grant select (at) on app.events to gd_fn'); await c.query('commit'); }
    catch (e) { error = (error ? error + '; ' : '') + 'RESTORE FAILED: ' + neon.redact(e.message).slice(0, 200); await c.query('rollback').catch(() => {}); }
  }
  results.push({ name, pass: !error });
  console.log(`${error ? 'FAIL' : 'PASS'} ${name}${error ? ` · ${error}` : ` · ${detail}`}`);
}
async function block(name, stmts, expectFail = false) {
  let error = null;
  try { await c.query('begin'); for (const s of stmts) await c.query(s); } catch (e) { error = neon.redact(e.message).slice(0, 300); }
  finally { await c.query('rollback').catch(() => {}); }
  const pass = expectFail ? !!error : !error;
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${error ? ` · ${error}` : ''}`);
}
try {
  await block('O1 gd_ops scope (no tenant table; SELECT on events + 2 views only; no EXECUTE)', [O1]);
  await block('O2 the ops views: 5 integer aggregate columns only', [O2]);
  await block('O3 as gd_ops: the views and the feed read; clients and studios refused', O3);
  await block('O4 the drill wrote its error event (name only, no studio)', O4);
  await block('O5 retention (31 d gone; 29 d and new kept)', O5);
  await o6();
  await block('O6b after the restore, the purge claims clean again (O5 rerun)', O5);
  if (CONTROLS) await block('control N7 gd_ops gains SELECT on app.clients (O1 must FAIL)', ['set local role gd_owner', 'grant select on app.clients to gd_ops', 'reset role', O1], true);
  if (CONTROLS) await block('control N8 gd_ops gains SELECT (email) on app.users (O1 must FAIL)', ['set local role gd_owner', 'grant select (email) on app.users to gd_ops', 'reset role', O1], true);
} finally { await c.end().catch(() => {}); }
const ok = results.every((r) => r.pass);
console.log(`${ok ? 'P-OPS PASS' : 'P-OPS FAIL'} (${results.filter((r) => r.pass).length}/${results.length})`);
process.exit(ok ? 0 : 1);
