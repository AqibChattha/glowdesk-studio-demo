// definerprobe.mjs: P-DEFINER for the full schema, against a migrated branch (default `rescue`).
//   catalog  every app SECURITY DEFINER: owned by gd_fn, search_path=app, pg_temp in the header, no PUBLIC EXECUTE, EXECUTE for gd_app,
//            plpgsql + VOLATILE + the tenant reset in the body (cleared first, saved once, restored once right before the only RETURN), no
//            app.studio_id in proconfig; COUNT = 6 (the 4 pre-tenant paths + auth_lookup_seed + purge_expired);
//            P-RLS-DB parts 1-2 (every app table with studio_id has RLS + FORCE; gd_app bypasses and owns nothing, no grant on
//            rate_hits or probe_keys); every policy reads the tenant through nullif(…, '').
//   D1       as gd_app, tenant asserted unset at the start and after EVERY call: auth_lookup (sandbox user found, seed not, wrong
//            email 0 rows, bad input 22023), auth_lookup_seed (right key → the seed, wrong key → nothing), session_load (live,
//            revoked, expired, idle, forged, short), rate_hit (the 4th over 3 is false), create_sandbox_studio (the clone equals
//            the template's rows, the seed tenant unchanged), purge_expired (an expired sandbox goes, with its rows), the
//            duplicate email (any case, any studio) → 23505 from users_email_uq.
//   D2       the caps: the 4th sandbox per IP hash in an hour → busy; the 51st live sandbox → busy.
//   D4       0011's lazy purge: with this 5-minute window unclaimed, the first
//            purge_expired() (as gd_app) removes clone X, backdated 1 h, with 0 rows left in all 11 tenant tables; keeps live
//            clone Z with all its rows, the template (and its rows) and the seed count; deletes a 3 h old rate_hits row, keeps
//            this minute's and the previous hour's sbx: bucket; leaves exactly one marker. CONTROL in the block: a second expired
//            sandbox survives the next call in the same window. --controls adds N6: the predicate widened to < now() + 1 day
//            must make D4 FAIL (on "the LIVE sandbox Z was purged").
//   controls (--controls, once, logged): N2a auth_lookup owned by gd_owner,
//            N2b session_load owned by gd_owner, N4 PUBLIC EXECUTE on rate_hit, N5 rate_hit leaving a tenant set with no restore.
//            Each must make the catalog FAIL.
// Every block runs in ONE transaction that is always ROLLED BACK: the probe writes nothing that outlives it (no restore step,
// no leftover sandboxes or rate_hits). Role switches (gd_owner, gd_app, gd_fn) are granted inside that transaction, so they go too.
// Credentials: NEON_API_KEY / NEON_PROJECT via neon.mjs (process env or the Windows user environment, memory only); never `broken` (refused by id).
// Output: ci/out/checks/definerprobe-<branch>-<UTC date>.json (never overwritten: -2, -3 …). Exit 0 only if every block passes.
// Usage: node ci/probes/definerprobe.mjs [--branch rescue] [--controls]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as neon from './neon.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const BRANCH = arg('--branch', 'rescue');
const CONTROLS = process.argv.includes('--controls');
const DEFINERS = 6;
const pg = createRequire(path.join(HERE, 'package.json'))('pg');

const NULLIF = `nullif(current_setting(''app.studio_id''::text, true), ''''::text)`;
export const CATALOG = `do $$ declare n_rls int; r record; tail text; n int;
  c_clear   constant text := $q$perform set_config('app.studio_id', '', true);$q$;
  c_restore constant text := $q$perform set_config('app.studio_id', coalesce(_prev, ''), true);$q$;
  c_prev    constant text := $q$_prev text := current_setting('app.studio_id', true);$q$;
begin
  select count(*) into n_rls from pg_class k join pg_namespace s on s.oid = k.relnamespace
    where s.nspname = 'app' and k.relkind = 'r' and k.relrowsecurity and k.relforcerowsecurity
      and exists (select 1 from pg_attribute a where a.attrelid = k.oid and a.attname = 'studio_id' and not a.attisdropped);
  assert not exists (select 1 from pg_class k join pg_namespace s on s.oid = k.relnamespace
    where s.nspname = 'app' and k.relkind = 'r' and not (k.relrowsecurity and k.relforcerowsecurity)
      and exists (select 1 from pg_attribute a where a.attrelid = k.oid and a.attname = 'studio_id' and not a.attisdropped)), 'FAIL part1: a studio_id table without RLS/FORCE';
  assert n_rls >= 12, format('FAIL part1: %s RLS tables, expected 12 (11 tenant + events)', n_rls);
  -- caps (0006, 0009): exactly 9 ENABLED cap triggers, one per capped table, each calling app.sandbox_cap();
  -- the trigger function is gd_owner's, not a definer, and gd_app has no EXECUTE on it (none is needed)
  select count(distinct c.relname) into n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'app' and not t.tgisinternal and t.tgenabled = 'O' and t.tgfoid = 'app.sandbox_cap()'::regprocedure
      and c.relname in ('users', 'staff', 'shifts', 'services', 'clients', 'bookings', 'invoices', 'invoice_lines', 'reminders');
  assert n = 9, format('FAIL caps: %s of the 9 capped tables have an enabled sandbox_cap trigger', n);
  assert (select count(*) from pg_trigger t where not t.tgisinternal and t.tgfoid = 'app.sandbox_cap()'::regprocedure) = 9, 'FAIL caps: more than 9 sandbox_cap triggers';
  assert not has_function_privilege('gd_app', 'app.sandbox_cap()', 'execute'), 'FAIL caps: gd_app has EXECUTE on the trigger function';
  assert (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'app.studios'::regclass), 'FAIL part1: studios without RLS/FORCE';
  assert not (select rolbypassrls or rolsuper from pg_roles where rolname = 'gd_app'), 'FAIL part2: gd_app bypasses';
  assert not pg_has_role('gd_app', 'neon_superuser', 'member'), 'FAIL part2: gd_app is in neon_superuser';
  assert not exists (select 1 from pg_tables where schemaname = 'app' and tableowner <> 'gd_owner'), 'FAIL part2: an app table not owned by gd_owner';
  assert not has_table_privilege('gd_app', 'app.rate_hits', 'select,insert,update,delete'), 'FAIL part2: gd_app has a grant on rate_hits';
  assert not has_table_privilege('gd_app', 'app.probe_keys', 'select,insert,update,delete'), 'FAIL part2: gd_app has a grant on probe_keys';
  assert not has_table_privilege('gd_app', 'app.events', 'select'), 'FAIL part2: gd_app reads events';
  -- policies: the tenant always through nullif(…, ''); an INSERT-only policy has only a WITH CHECK
  assert not exists (select 1 from pg_policies where schemaname = 'app'
    and not ((cmd = 'INSERT' or coalesce(qual, '') ilike '%${NULLIF}%') and coalesce(with_check, qual) ilike '%${NULLIF}%')), 'FAIL tenant reset: a policy without nullif(…, '''')';
  -- definers
  assert not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'app' and p.prosecdef and pg_get_userbyid(p.proowner) <> 'gd_fn'), 'FAIL: a definer not owned by gd_fn';
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'app' and p.prosecdef and pg_get_userbyid(p.proowner) = 'gd_fn' and 'search_path=app, pg_temp' = any(p.proconfig)
      and p.proacl is not null and not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)
      and has_function_privilege('gd_app', p.oid, 'execute');
  assert n = ${DEFINERS}, format('FAIL: definer catalog: %s good definers, expected ${DEFINERS}', n);
  assert (select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'app' and p.prosecdef) = ${DEFINERS}, 'FAIL: more SECURITY DEFINER functions than the catalog allows';
  for r in select p.proname, p.prosrc, p.proconfig, p.provolatile, l.lanname from pg_proc p
      join pg_namespace s on s.oid = p.pronamespace join pg_language l on l.oid = p.prolang where s.nspname = 'app' and p.prosecdef loop
    assert r.lanname = 'plpgsql', format('FAIL tenant reset: %s is not plpgsql', r.proname);
    assert r.provolatile = 'v', format('FAIL tenant reset: %s is not VOLATILE', r.proname);
    assert not exists (select 1 from unnest(coalesce(r.proconfig, '{}')) c where c like 'app.studio_id%'), format('FAIL tenant reset: %s sets app.studio_id in its header', r.proname);
    assert (length(r.prosrc) - length(replace(r.prosrc, c_clear, ''))) / length(c_clear) = 1, format('FAIL tenant reset: %s does not clear app.studio_id exactly once', r.proname);
    assert ltrim(regexp_replace(r.prosrc, '^.*?\\mbegin\\M', ''), E' \\t\\r\\n') like c_clear || '%', format('FAIL tenant reset: %s does not clear first', r.proname);
    assert (length(r.prosrc) - length(replace(r.prosrc, c_prev, ''))) / length(c_prev) = 1, format('FAIL tenant reset: %s does not save _prev exactly once', r.proname);
    assert (length(r.prosrc) - length(replace(r.prosrc, c_restore, ''))) / length(c_restore) = 1, format('FAIL tenant reset: %s does not restore exactly once', r.proname);
    assert (select count(*) from regexp_matches(r.prosrc, '\\mreturn\\M(?!\\s+(query|next)\\M)', 'gi')) = 1, format('FAIL tenant reset: %s has more than one RETURN that exits', r.proname);
    tail := substr(r.prosrc, position(c_restore in r.prosrc) + length(c_restore));
    assert tail ~* '^\\s*return\\M[^;]*;\\s*end\\s*;?\\s*$', format('FAIL tenant reset: %s: the restore is not right before its only RETURN, at the end', r.proname);
  end loop;
end $$`;

// D1 + D2 as gd_app. $SEED_STUDIO, $SEED_EMAIL, $KEY are filled in by the setup below (all inside the rolled-back transaction).
const UNSET = `assert coalesce(current_setting('app.studio_id', true), '') = ''`;
export const D1 = (seed, seedEmail, key) => `do $$ declare r record; n int; m int; t constant uuid := '${seed}';
  salt constant text := repeat('ab', 16); hash constant text := repeat('cd', 32);
begin
  ${UNSET}, 'FAIL: tenant already set at start';
  select * into r from app.create_sandbox_studio(repeat('a', 64), salt, hash); assert r.studio_id is not null, 'FAIL: sandbox not created';
  ${UNSET}, 'FAIL: create_sandbox_studio leaked a tenant';
  begin perform app.create_sandbox_studio('not-a-hash', salt, hash); raise exception 'FAIL: bad key hash accepted'; exception when invalid_parameter_value then null; end;
  begin perform app.create_sandbox_studio(repeat('a', 64), 'short', hash); raise exception 'FAIL: bad salt accepted'; exception when invalid_parameter_value then null; end;
  -- auth_lookup: the new sandbox user, in its own studio only; seeds never; a wrong email 0 rows
  select count(*) into n from app.auth_lookup(upper(r.login)); assert n = 1, 'FAIL: sandbox login not found (tenant unset, any case)';
  select count(*) into n from app.auth_lookup(r.login) a where a.studio_id <> r.studio_id; assert n = 0, 'FAIL: login resolved to another studio';
  select count(*) into n from app.auth_lookup('${seedEmail}'); assert n = 0, 'FAIL: seed user found by auth_lookup';
  select count(*) into n from app.auth_lookup('nobody@nowhere.test'); assert n = 0, 'FAIL: wrong email returned rows';
  begin perform app.auth_lookup('no-at-sign'); raise exception 'FAIL: bad email accepted'; exception when invalid_parameter_value then null; end;
  ${UNSET}, 'FAIL: auth_lookup leaked a tenant';
  -- auth_lookup_seed: the right key finds the seed; a wrong key, or a sandbox email with the right key, finds nothing
  select count(*) into n from app.auth_lookup_seed('${seedEmail}', '${key}'); assert n = 1, 'FAIL: seed not found with the right key';
  select count(*) into n from app.auth_lookup_seed('${seedEmail}', '${key}') a where a.studio_id <> t; assert n = 0, 'FAIL: seed resolved to another studio';
  select count(*) into n from app.auth_lookup_seed('${seedEmail}', repeat('x', 64)); assert n = 0, 'FAIL: seed found with a wrong key';
  select count(*) into n from app.auth_lookup_seed(r.login, '${key}'); assert n = 0, 'FAIL: a sandbox user via the seed path';
  begin perform app.auth_lookup_seed('${seedEmail}', 'short'); raise exception 'FAIL: short key accepted'; exception when invalid_parameter_value then null; end;
  ${UNSET}, 'FAIL: auth_lookup_seed leaked a tenant';
  -- session_load (rows made by the setup in the seed studio): live only
  select count(*) into n from app.session_load(decode(repeat('11', 32), 'hex')) x where x.studio_id = t; assert n = 1, 'FAIL: live session not resolved to its studio';
  select count(*) into n from app.session_load(decode(repeat('22', 32), 'hex')); assert n = 0, 'FAIL: revoked session resolved';
  select count(*) into n from app.session_load(decode(repeat('33', 32), 'hex')); assert n = 0, 'FAIL: expired session resolved';
  select count(*) into n from app.session_load(decode(repeat('44', 32), 'hex')); assert n = 0, 'FAIL: idle (8 h) session resolved';
  select count(*) into n from app.session_load(decode(md5(random()::text) || md5(random()::text), 'hex')); assert n = 0, 'FAIL: forged session resolved';
  begin perform app.session_load('\\x00'::bytea); raise exception 'FAIL: short id accepted'; exception when invalid_parameter_value then null; end;
  ${UNSET}, 'FAIL: session_load leaked a tenant';
  -- rate_hit
  perform app.rate_hit(repeat('b', 64), 3); perform app.rate_hit(repeat('b', 64), 3); perform app.rate_hit(repeat('b', 64), 3);
  assert app.rate_hit(repeat('b', 64), 3) = false, 'FAIL: rate limit not enforced';
  ${UNSET}, 'FAIL: rate_hit leaked a tenant';
  -- the clone equals the template (bookings), and wrote nothing into the seed studio
  perform set_config('app.studio_id', r.studio_id::text, true); select count(*) into n from app.bookings;
  perform set_config('app.studio_id', '', true);
  assert n = ${'$TEMPLATE_BOOKINGS'}, format('FAIL: clone has %s bookings, the template %s', n, ${'$TEMPLATE_BOOKINGS'});
  perform set_config('app.studio_id', t::text, true); select count(*) into m from app.bookings where studio_id = r.studio_id;
  perform set_config('app.studio_id', '', true); assert m = 0, 'FAIL: the seed tenant sees the sandbox';
  -- a duplicate email, any case, any studio → 23505 (as gd_app, in the sandbox tenant)
  perform set_config('app.studio_id', r.studio_id::text, true);
  begin insert into app.users (studio_id, email, role, pw_salt, pw_hash) values (r.studio_id, upper('${seedEmail}'), 'staff', '!', '!');
    raise exception 'FAIL: duplicate email accepted'; exception when unique_violation then null; end;
  perform set_config('app.studio_id', '', true);
  -- purge_expired is tested in D4 (a throttled call here would prove nothing)
end $$`;
export const D2 = (live0) => `do $$ declare r record; i int; salt constant text := repeat('ab', 16); hash constant text := repeat('cd', 32);
begin
  -- D1 is rolled back, so this block starts with hash 'a' unused: three succeed, the 4th is busy
  select * into r from app.create_sandbox_studio(repeat('a', 64), salt, hash); assert r.studio_id is not null, 'FAIL: 1st per hash refused';
  select * into r from app.create_sandbox_studio(repeat('a', 64), salt, hash); assert r.studio_id is not null, 'FAIL: 2nd per hash refused';
  select * into r from app.create_sandbox_studio(repeat('a', 64), salt, hash); assert r.studio_id is not null, 'FAIL: 3rd per hash refused';
  select * into r from app.create_sandbox_studio(repeat('a', 64), salt, hash); assert r.studio_id is null and r.login = 'busy', 'FAIL: 4th per hash not busy';
  -- the live count comes from the setup (as gd_fn): gd_app cannot count other studios (studios is under RLS)
  for i in 1..(50 - ${live0} - 3) loop
    select * into r from app.create_sandbox_studio(lpad(to_hex(i), 64, '0'), salt, hash); assert r.studio_id is not null, format('FAIL: sandbox refused below the cap (%s)', i);
  end loop;
  select * into r from app.create_sandbox_studio(lpad(to_hex(100000), 64, '0'), salt, hash); assert r.studio_id is null and r.login = 'busy', 'FAIL: 51st live sandbox not busy';
end $$`;
// D3 (the cap trigger, migration 0006): in a fresh sandbox as gd_app, 200 new rows pass and the 201st is refused (54000);
// in another, exactly 64 KB of new text passes and 1 byte more is refused (54000). Seeds are not capped.
export const D3 = (seed) => `do $$ declare r record; i int; salt constant text := repeat('ab', 16); hash constant text := repeat('cd', 32);
begin
  select * into r from app.create_sandbox_studio(repeat('c', 64), salt, hash); assert r.studio_id is not null, 'FAIL: sandbox for the row cap';
  perform set_config('app.studio_id', r.studio_id::text, true);
  for i in 1..200 loop insert into app.clients (studio_id, name) values (r.studio_id, 'x'); end loop;
  begin insert into app.clients (studio_id, name) values (r.studio_id, 'x'); raise exception 'FAIL: the 201st new row was accepted';
    exception when sqlstate 'GD001' then null; end;
  -- the same cap fires on two other tables (users, invoice_lines) at the boundary
  begin insert into app.users (studio_id, email, name, role, pw_salt, pw_hash) values (r.studio_id, 'cap-' || r.studio_id || '@x.test', 'c', 'staff', salt, hash);
    raise exception 'FAIL: a users row past the cap was accepted'; exception when sqlstate 'GD001' then null; end;
  begin insert into app.invoice_lines (studio_id, invoice_id, description, unit_cents)
      select r.studio_id, i.id, 'cap', 1 from app.invoices i where i.studio_id = r.studio_id limit 1;
    if not found then raise exception 'FAIL: the clone has no invoice to add a line to'; end if;
    raise exception 'FAIL: an invoice_lines row past the cap was accepted'; exception when sqlstate 'GD001' then null; end;
  perform set_config('app.studio_id', '', true);
  select * into r from app.create_sandbox_studio(repeat('d', 64), salt, hash); assert r.studio_id is not null, 'FAIL: sandbox for the text cap';
  perform set_config('app.studio_id', r.studio_id::text, true);
  for i in 1..16 loop insert into app.clients (studio_id, name, notes) values (r.studio_id, 'x', repeat('n', 4000)); end loop;  -- 16 x 4001 = 64016
  insert into app.clients (studio_id, name, notes) values (r.studio_id, 'y', repeat('n', 1519));                              -- + 1520 = 65536
  begin update app.clients set notes = notes || 'n' where studio_id = r.studio_id and name = 'y'; raise exception 'FAIL: 1 byte over 64 KB was accepted';
    exception when sqlstate 'GD001' then null; end;
  perform set_config('app.studio_id', '', true);
  perform set_config('app.studio_id', '${seed}', true);
  for i in 1..201 loop insert into app.clients (studio_id, name) values ('${seed}', 'x'); end loop;                           -- seeds: no cap
  perform set_config('app.studio_id', '', true);
end $$`;
// The DB scans (read only): every rate_hits key is a salted hash (^(sbx:)?[0-9a-f]{64}$), and no text column of any app table
// holds an IPv4 or IPv6 shape (D3: no raw IP is ever stored). Runs as neondb_owner (sees every tenant), rolled back.
// D4 (0011). One rolled-back block; ids pass between statements in transaction-local
// settings (d4.*). X and Z are REAL clones (create_sandbox_studio as gd_app); X is then backdated by gd_owner. Checks as gd_fn.
export const TENANT_TABLES = ['users', 'sessions', 'staff', 'shifts', 'services', 'clients', 'bookings', 'invoices', 'invoice_lines', 'reminders', 'audit_log'];
const Y = '00000000-0000-4000-8000-0000000d4a02';
const WINDOW = `date_bin(interval '5 minutes', now(), timestamptz '2000-01-01 00:00:00+00')`;
const ROWS = (idExpr) => TENANT_TABLES.map((t) => `(select count(*) from app.${t} where studio_id = ${idExpr})`).join(' + ');
const X = `current_setting('d4.x')::uuid`, Z = `current_setting('d4.z')::uuid`;
export const D4 = [
  'grant gd_owner to current_user', 'grant gd_app to current_user', 'grant gd_fn to current_user', 'set local role gd_owner',
  `delete from app.rate_hits where key_hash = repeat('0', 64) and window_start = ${WINDOW}`,   // this window unclaimed (rolled back)
  'grant select on app.audit_log to gd_fn',   // ONLY so the gd_fn checks can count all 11 tables; rolled back with the block
  'reset role', 'set local role gd_app',
  `do $$ declare r record; salt constant text := repeat('ab', 16); hash constant text := repeat('cd', 32); begin
    select * into r from app.create_sandbox_studio(repeat('e', 64), salt, hash); assert r.studio_id is not null, 'FAIL D4 setup: clone X refused';
    perform set_config('d4.x', r.studio_id::text, true);
    select * into r from app.create_sandbox_studio(repeat('f', 64), salt, hash); assert r.studio_id is not null, 'FAIL D4 setup: clone Z refused';
    perform set_config('d4.z', r.studio_id::text, true);
  end $$`,
  'reset role', 'set local role gd_fn',
  `do $$ declare n bigint; begin   -- the "before" picture: X and Z are full clones; the live data to keep
    select ${ROWS(X)} into n; assert n > 0 and (select count(*) from app.bookings where studio_id = ${X}) > 0, 'FAIL D4 setup: X is not a real clone';
    select ${ROWS(Z)} into n; perform set_config('d4.z_rows', n::text, true);
    perform set_config('d4.seeds', (select count(*) from app.studios where kind = 'seed')::text, true);
    perform set_config('d4.tpl_rows', (select ${ROWS("(select id from app.studios where kind = 'template')")})::text, true);
  end $$`,
  'reset role', 'set local role gd_owner',
  `select set_config('app.studio_id', current_setting('d4.x'), true)`,
  `update app.studios set expires_at = now() - interval '1 hour' where id = ${X}`,
  // Z stays live but 1 s from expiry: any widening of the predicate past now() catches it. Safe: now() is the
  // transaction's start time, fixed for the whole block, so "expires_at > now()" holds for Z throughout. (A clone's own +24 h equals
  // N6's "+ 1 day" and slipped past it in an earlier version of this check.)
  `select set_config('app.studio_id', current_setting('d4.z'), true)`,
  `update app.studios set expires_at = now() + interval '1 second' where id = ${Z}`,
  `select set_config('app.studio_id', '', true)`,
  `insert into app.rate_hits (key_hash, window_start, count) values (repeat('b', 64), now() - interval '3 hours', 1),
     (repeat('c', 64), date_trunc('minute', now()), 1), ('sbx:' || repeat('d', 64), date_trunc('hour', now()) - interval '1 hour', 1)`,
  'reset role', 'set local role gd_app',
  `do $$ begin ${UNSET}, 'FAIL: tenant set at start'; assert app.purge_expired() >= 1, 'FAIL 0011: the first call in the window purged nothing'; ${UNSET}, 'FAIL: purge_expired leaked a tenant'; end $$`,
  'reset role', 'set local role gd_fn',
  `do $$ declare n bigint; begin
    assert not exists (select 1 from app.studios where id = ${X}), 'FAIL 0011: the expired sandbox X is still there';
    select ${ROWS(X)} into n; assert n = 0, format('FAIL D4: X left %s rows across the 11 tenant tables', n);
    assert exists (select 1 from app.studios where id = ${Z} and expires_at > now()), 'FAIL D4: the LIVE sandbox Z was purged';
    select ${ROWS(Z)} into n; assert n = current_setting('d4.z_rows')::bigint, format('FAIL D4: Z rows %s, were %s', n, current_setting('d4.z_rows'));
    assert (select count(*) from app.studios where kind = 'template') = 1, 'FAIL D4: the template studio went';
    assert (select ${ROWS("(select id from app.studios where kind = 'template')")}) = current_setting('d4.tpl_rows')::bigint, 'FAIL D4: the template lost rows';
    assert (select count(*) from app.studios where kind = 'seed') = current_setting('d4.seeds')::bigint, 'FAIL D4: the seed count changed';
    assert not exists (select 1 from app.rate_hits where key_hash = repeat('b', 64)), 'FAIL D4: a 3 h old rate_hits row is still there';
    assert exists (select 1 from app.rate_hits where key_hash = repeat('c', 64)), 'FAIL D4: this minute''s rate_hits row was purged';
    assert exists (select 1 from app.rate_hits where key_hash = 'sbx:' || repeat('d', 64)), 'FAIL D4: the previous hour''s sbx: bucket (< 2 h) was purged';
    assert (select count(*) from app.rate_hits where key_hash = repeat('0', 64) and window_start = ${WINDOW}) = 1, 'FAIL 0011: not exactly one marker for this window';
  end $$`,
  // CONTROL in the block: a second expired sandbox survives the next call in the same window (throttled → 0)
  'reset role', 'set local role gd_owner', `select set_config('app.studio_id', '${Y}', true)`,
  `insert into app.studios (id, name, kind, expires_at, base_rows, base_text) values ('${Y}', 'd4 probe control', 'sandbox', now() - interval '1 hour', 0, 0)`,
  `select set_config('app.studio_id', '', true)`, 'reset role', 'set local role gd_app',
  `do $$ begin assert app.purge_expired() = 0, 'FAIL 0011: a second call in the same window purged (no throttle)'; end $$`,
  'reset role', 'set local role gd_fn',
  `do $$ begin assert exists (select 1 from app.studios where id = '${Y}'), 'FAIL 0011 CONTROL: the throttled call removed the expired sandbox'; end $$`,
];
// N6 (a control, with --controls): the live purge_expired with its predicate widened to "< now() + 1 day" (the
// regression that would wipe live sandboxes) must make D4 FAIL. Replaced as gd_fn inside the rolled-back block, from the live
// definition (pg_get_functiondef), so it tracks whatever 0011 ships; a missing predicate text fails the setup (not a "FAIL").
export const N6 = ['grant gd_fn to current_user', 'grant create on schema app to gd_fn', 'set local role gd_fn',
  `do $$ declare d text := pg_get_functiondef('app.purge_expired()'::regprocedure); begin
    if position('expires_at < now();' in d) = 0 then raise exception 'N6 setup: the predicate text was not found'; end if;
    execute replace(d, 'expires_at < now();', 'expires_at < now() + interval ''1 day'';'); end $$`, 'reset role'];

export const RATESCAN = `do $$ declare r record; n bigint; total bigint := 0; bad text := '';
begin
  select count(*) into n from app.rate_hits where key_hash !~ '^(sbx:)?[0-9a-f]{64}$';
  assert n = 0, format('FAIL DB scan: %s rate_hits keys are not salted hashes', n);
  for r in select c.table_name, c.column_name from information_schema.columns c join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
      where c.table_schema = 'app' and c.data_type in ('text', 'character varying', 'inet', 'cidr') loop
    execute format($q$select count(*) from app.%I where %I::text ~ '(^|[^0-9.])([0-9]{1,3}\\.){3}[0-9]{1,3}([^0-9.]|$)' or %I::text ~* '(^|[^0-9a-f:])([0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}([^0-9a-f:]|$)'$q$,
      r.table_name, r.column_name, r.column_name) into n;
    if n > 0 then bad := bad || format('%s.%s=%s ', r.table_name, r.column_name, n); end if;
    total := total + n;
  end loop;
  assert total = 0, format('FAIL DB scan: IP-shaped values in %s', bad);
end $$`;
// Negative controls, each applied inside the rolled-back transaction; the catalog must then FAIL
export const CONTROLS_SQL = {
  'N2a auth_lookup owned by gd_owner': [`alter function app.auth_lookup(text) owner to gd_owner`],
  'N2b session_load owned by gd_owner': [`alter function app.session_load(bytea) owner to gd_owner`],
  'N4 PUBLIC EXECUTE on rate_hit': ['grant create on schema app to gd_fn', 'set local role gd_fn', `grant execute on function app.rate_hit(text,int) to public`, 'reset role'],
  'N5 rate_hit sets a tenant, no restore': ['grant create on schema app to gd_fn', 'set local role gd_fn', `create or replace function app.rate_hit(p_key_hash text, p_limit int) returns boolean
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret boolean; n int;
begin
  perform set_config('app.studio_id', '', true);
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 1000 then raise exception 'bad input' using errcode = '22023'; end if;
  insert into app.rate_hits as r (key_hash, window_start, count) values (p_key_hash, date_trunc('minute', now()), 1)
    on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into n;
  _ret := n <= p_limit;
  perform set_config('app.studio_id', '00000000-0000-0000-0000-00000000000a', true);
  return _ret;
end $$`, 'reset role'],
};

// D3b: the cap under PARALLEL writes. This one COMMITS (it needs two sessions), on rescue only: a test sandbox
// row inserted directly as gd_owner (base 0 rows, 0 bytes: no definer, no grant), 199 clients; then two sessions, each as gd_owner
// with the tenant set, insert one client at once. Pass: session 2 WAITS while session 1 holds its transaction (the per-sandbox
// advisory lock), and after session 1 commits row 200, session 2's row 201 is refused (GD001). The sandbox is deleted at the end.
// gd_owner is RLS-bound like gd_app and the trigger treats every role but gd_fn alike. Every write is logged.
async function d3b(PID, br, results) {
  if (BRANCH !== 'rescue') { results.push({ block: 'D3b', pass: false, error: 'D3b commits: rescue only' }); return; }
  const pgc = async () => { const x = new pg.Client({ connectionString: await neon.uri(PID, br, 'neondb_owner'), ssl: { rejectUnauthorized: true } }); x.on('error', () => {}); await x.connect(); return x; };
  const logw = (what) => { const d = new Date(), z = (n) => String(n).padStart(2, '0');
    fs.appendFileSync(path.join(HERE, '../out/checks/neon-writes.log'), `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())} · definerprobe D3b · branch rescue (${br}) · ${what}\n`); };
  const id = crypto.randomUUID();
  const asOwner = async (x) => { await x.query('begin'); await x.query('set local role gd_owner'); await x.query("select set_config('app.studio_id', $1, true)", [id]); };
  const a = await pgc(), b = await pgc(), m = await pgc();
  let error = null, waited = false, second = null;
  try {
    await asOwner(m);
    await m.query("insert into app.studios (id, name, kind, expires_at, base_rows, base_text) values ($1, 'd3b probe', 'sandbox', now() + interval '1 hour', 0, 0)", [id]);
    await m.query("insert into app.clients (studio_id, name) select $1, 'x' from generate_series(1, 199)", [id]);
    await m.query('commit'); logw(`as gd_owner: test sandbox ${id} (base 0) + 199 clients, committed`);
    await asOwner(a); await asOwner(b);
    await a.query("insert into app.clients (studio_id, name) values ($1, 'a')", [id]);                       // row 200: holds the lock
    const pending = b.query("insert into app.clients (studio_id, name) values ($1, 'b')", [id]).then(() => 'ok', (e) => e.code || 'error');
    waited = await Promise.race([pending.then(() => false), new Promise((r) => setTimeout(() => r(true), 2000))]);  // still blocked after 2 s?
    await a.query('commit');
    second = await pending;
    await b.query(second === 'ok' ? 'commit' : 'rollback').catch(() => {});
    logw(`two sessions as gd_owner: row 200 committed (session 1); session 2 waited ${waited}, then ${second === 'ok' ? 'COMMITTED row 201 (FAIL)' : 'refused ' + second + ' (rolled back)'}`);
  } catch (e) { error = neon.redact(e.message).slice(0, 300); }
  finally {
    try { await m.query('rollback').catch(() => {}); await asOwner(m); const n = (await m.query('delete from app.studios where id = $1', [id])).rowCount; await m.query('commit'); logw(`as gd_owner: deleted the test sandbox (${n} studio row, its clients by cascade)`); }
    catch (e) { error = (error ? error + '; ' : '') + 'cleanup: ' + neon.redact(e.message).slice(0, 200); }
    for (const x of [a, b, m]) await x.end().catch(() => {});
  }
  const pass = !error && waited && second === 'GD001';
  results.push({ block: 'D3b (the cap under parallel writes: session 2 waits, then row 201 refused)', pass, waited, second, ...(error ? { error } : {}) });
  console.log(`${pass ? 'PASS' : 'FAIL'} D3b (parallel) · waited ${waited}, second insert ${second}${error ? ' · ' + error : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const PID = neon.need();
  await neon.guardProject(PID);
  const all = await neon.listBranches(PID);
  const br = all.find((b) => b.name === BRANCH)?.id;
  if (!br) { console.error(`Stopped: no branch ${BRANCH}`); process.exit(2); }
  try { await neon.assertNotBroken(PID, br); } catch (e) { console.error(`Stopped: ${e.message}`); process.exit(2); }   // pinned id + names + descendants
  const c = new pg.Client({ connectionString: await neon.uri(PID, br, 'neondb_owner'), ssl: { rejectUnauthorized: true } });
  c.on('error', () => {});
  await c.connect();
  const results = [];
  // one block = one transaction, always rolled back. expectFail: the block must raise (the controls).
  // expectFail: the block must raise a FAIL; mustMatch: and that FAIL must be this one, not any other
  // D5: rate_hit is STRICT. A burst of 8 at the END of the previous minute (a rate_hits row for that minute,
  // written as gd_fn), then this minute as gd_app: drafts (limit 20) take 12 more and refuse the 13th (8 + 13 = 21 in 60 s);
  // logins (limit 10) take 2 and refuse the 3rd. Same transaction, so now() is the function's now().
  const D5 = [
    'grant gd_fn to current_user', 'grant gd_app to current_user', 'set local role gd_fn',
    `insert into app.rate_hits (key_hash, window_start, count) values (repeat('d', 64), date_trunc('minute', now()) - interval '1 minute', 8),
       (repeat('e', 64), date_trunc('minute', now()) - interval '1 minute', 8)`,
    'reset role', 'set local role gd_app',
    `do $d5$ begin
      for i in 1..12 loop assert app.rate_hit(repeat('d', 64), 20), format('FAIL D5: draft %s of 12 after a burst of 8 refused', i); end loop;
      assert not app.rate_hit(repeat('d', 64), 20), 'FAIL D5: a 13th draft after a burst of 8 accepted (21 in 60 s > 20)';
      for i in 1..2 loop assert app.rate_hit(repeat('e', 64), 10), format('FAIL D5: login %s of 2 after a burst of 8 refused', i); end loop;
      assert not app.rate_hit(repeat('e', 64), 10), 'FAIL D5: a 3rd login after a burst of 8 accepted (11 in 60 s > 10)';
    end $d5$`,
  ];
  // control N9: 0010's estimate (n + p x (1 - f)) put back in this rolled-back transaction → D5 must FAIL. It undercounts by
  // 8 x f, so the block starts at f >= 0.2 (12 s into a minute) to make the control deterministic.
  const N9 = ['grant gd_fn to current_user', 'grant create on schema app to gd_fn', 'set local role gd_fn',
    `create or replace function app.rate_hit(p_key_hash text, p_limit int) returns boolean
     language plpgsql volatile security definer set search_path = app, pg_temp as $f$
     declare _prev text := current_setting('app.studio_id', true); _ret boolean; n int; p int; f numeric;
     begin
       perform set_config('app.studio_id', '', true);
       insert into app.rate_hits as r (key_hash, window_start, count) values (p_key_hash, date_trunc('minute', now()), 1)
         on conflict (key_hash, window_start) do update set count = r.count + 1 returning r.count into n;
       select coalesce(max(x.count), 0) into p from app.rate_hits x where x.key_hash = p_key_hash and x.window_start = date_trunc('minute', now()) - interval '1 minute';
       f := extract(epoch from now() - date_trunc('minute', now())) / 60;
       _ret := n + p * (1 - f) <= p_limit;
       perform set_config('app.studio_id', coalesce(_prev, ''), true);
       return _ret;
     end $f$`, 'reset role'];
  const pastSecond = async (s) => { const now = new Date().getSeconds(); if (now < s) await new Promise((r) => setTimeout(r, (s - now) * 1000 + 300)); };
  const block = async (name, stmts, expectFail = false, mustMatch = null) => {
    let error = null;
    try { await c.query('begin'); for (const s of stmts) await c.query(s); }
    catch (e) { error = neon.redact(e.message).slice(0, 300); }
    finally { await c.query('rollback').catch(() => {}); }
    const pass = expectFail ? !!error && /FAIL/.test(error) && (!mustMatch || mustMatch.test(error)) : !error;
    results.push({ block: name, pass, ...(error ? { error } : {}) });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${error ? ` · ${error}` : ''}`);
  };
  try {
    // setup facts (read only): a seed studio + its owner email, and the template's booking count
    await c.query('begin'); await c.query('grant gd_fn to current_user'); await c.query('set local role gd_fn');
    const seed = (await c.query(`select s.id, u.email from app.studios s join app.users u on u.studio_id = s.id
      where s.kind = 'seed' and u.role = 'owner' order by s.name limit 1`)).rows[0];
    const live0 = (await c.query(`select count(*)::int n from app.studios where kind = 'sandbox' and expires_at > now()`)).rows[0].n;
    const tplBookings = (await c.query(`select count(*)::int n from app.bookings b join app.studios s on s.id = b.studio_id where s.kind = 'template'`)).rows[0].n;
    await c.query('rollback');
    if (!seed) { console.error(`Stopped: ${BRANCH} has no seed studio (run migrate.mjs --seed)`); process.exit(2); }
    if (!tplBookings) { console.error(`Stopped: ${BRANCH} has no template bookings (0005)`); process.exit(2); }
    const key = crypto.randomBytes(24).toString('hex');
    const setup = [
      'grant gd_owner to current_user', 'grant gd_app to current_user', 'set local role gd_owner',
      `insert into app.probe_keys (id, key_sha256) values (1, sha256(convert_to('${key}', 'UTF8'))) on conflict (id) do update set key_sha256 = excluded.key_sha256`,
      `select set_config('app.studio_id', '${seed.id}', true)`,
      `insert into app.sessions (id, studio_id, user_id, role, expires_at, last_seen_at, revoked_at)
       select decode(x.h, 'hex'), s.studio_id, s.id, s.role, now() + x.e, now() - x.idle, x.rev
       from (select id, studio_id, role from app.users where studio_id = '${seed.id}' and role = 'owner') s,
            (values (repeat('11', 32), interval '1 hour', interval '0', null::timestamptz), (repeat('22', 32), interval '1 hour', interval '0', now()),
                    (repeat('33', 32), interval '-1 minute', interval '0', null), (repeat('44', 32), interval '10 hours', interval '9 hours', null)) x(h, e, idle, rev)`,
      `select set_config('app.studio_id', '', true)`, 'reset role', 'set local role gd_app',
    ];
    await block('catalog', [CATALOG]);
    await block('D1 (tenant unset, each definer)', [...setup, D1(seed.id, seed.email, key).split('$TEMPLATE_BOOKINGS').join(String(tplBookings))]);
    await block('D2 (caps: 4th per hash, 51st live)', [...setup, D2(live0)]);
    await block('D3 (the cap: 200 rows, 64 KB, then refused)', [...setup, D3(seed.id)]);
    await block('D5 (0014: strict rate_hit; after a burst of 8 at the end of the last minute: 12 more drafts of 20, 2 more logins of 10)', D5);
    if (CONTROLS) { await pastSecond(12); await block("control N9 0010's estimate n + p(1 - f) put back (D5 must FAIL)", [...N9, ...D5], true, /FAIL D5: a 13th draft/); }
    await block('D4 (0011: a claiming purge removes expired clone X and all its rows, keeps live clone Z, the template and the seeds; rate_hits 3 h gone, this minute + last hour\'s sbx kept; control: throttled call keeps an expired sandbox)', D4);
    if (CONTROLS) await block('control N6 purge predicate widened to < now() + 1 day (D4 must FAIL)', [...N6, ...D4], true, /LIVE sandbox Z was purged|Z rows/);
    await block('DB scans (rate keys hashed; 0 IP shapes in any table)', [RATESCAN]);
    if (process.argv.includes('--d3b')) await d3b(PID, br, results);
    if (CONTROLS) for (const [name, sql] of Object.entries(CONTROLS_SQL))
      await block(`control ${name} (catalog must FAIL)`, ['grant gd_fn to current_user', 'grant gd_owner to current_user', ...sql, CATALOG], true);
  } finally { await c.end().catch(() => {}); }
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(HERE, '../out/checks'); fs.mkdirSync(dir, { recursive: true });
  let out = path.join(dir, `definerprobe-${BRANCH}-${day}.json`);
  for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `definerprobe-${BRANCH}-${day}-${i}.json`);
  const ok = results.every((r) => r.pass);
  const text = JSON.stringify({ probe: 'P-DEFINER', branch: BRANCH, when: new Date().toISOString(), definers: DEFINERS, controls: CONTROLS, pass: ok, results }, null, 2);
  if (/npg_|postgres:\/\//.test(text)) { console.error('Stopped: the result text holds a credential shape; not written'); process.exit(1); }
  fs.writeFileSync(out, text + '\n');
  console.log(`${ok ? 'P-DEFINER PASS' : 'P-DEFINER FAIL'} → ${path.relative(path.join(HERE, '../..'), out)}`);
  process.exit(ok ? 0 : 1);
}
