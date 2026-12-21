-- 0013 (F9, ADR-008): the operator role, its read-only views, and retention for app.events.
--   1. gd_ops: LOGIN, no password (like 0001: migrate.mjs never sets one; the local operator view, a tool outside this repository, sets it
--      through Neon's reset_password API on a non-primary branch only). Not BYPASSRLS. It reads:
--        - app.events (the error feed), through a SELECT policy for gd_ops ONLY, and only with NO tenant set (the operator view
--          never sets one; like every policy, it reads the tenant through nullif(…, ''), as P-DEFINER checks). gd_app still cannot read it;
--        - two aggregate views, app.ops_sandboxes and app.ops_rate (counts only, no row, no key, no studio name).
--      NO privilege on any tenant table (has_table_privilege(gd_ops, t, 'select') is false for each), none on rate_hits,
--      studios, probe_keys or schema_migrations, and no EXECUTE on any definer.
--   2. The views are owned by gd_fn (BYPASSRLS, already SELECT on studios and rate_hits), so they count across tenants; they
--      are plain views, not SECURITY DEFINER functions: the definer count is unchanged.
--   3. purge_expired's claimer (0011; at most once per 5-minute window) also deletes events older than 30 days.
--      Same signature, same tenant-reset body shape, same grant. gd_fn gets DELETE on events and SELECT on its "at" column only (a DELETE
--      whose WHERE reads a column needs SELECT on that column: without it every claim would fail, and demo/start with it; CI O5).
-- No role password appears here (0001: pg_stat_statements would record it).
create role gd_ops login;                   -- the operator view (local only, ADR-008): reads the feed and the counts
grant usage on schema app to gd_ops;
alter role gd_ops set search_path = app;

set local role gd_owner;
grant select on app.events to gd_ops;
create policy events_ops on app.events for select to gd_ops using (nullif(current_setting('app.studio_id', true), '') is null);
grant delete, select (at) on app.events to gd_fn;
reset role;

grant gd_fn to current_user;
grant create on schema app to gd_fn;
set local role gd_fn;
-- sandboxes: live now (the 50 cap counts these, 0007) and all not yet purged
create view app.ops_sandboxes as
  select count(*) filter (where expires_at > now())::int as live,
         count(*)::int as unpurged
  from app.studios where kind = 'sandbox';
-- rate limiting over the last hour: how many distinct keys (salted hashes; never shown) and how many hits. The purge's own
-- 5-minute marker (key 64 x '0', 0011) is not a hit.
create view app.ops_rate as
  select count(distinct key_hash)::int as keys_1h,
         coalesce(sum(count), 0)::int as hits_1h,
         count(distinct key_hash) filter (where key_hash like 'sbx:%')::int as sandbox_keys_1h
  from app.rate_hits
  where window_start > now() - interval '1 hour' and key_hash <> repeat('0', 64);
grant select on app.ops_sandboxes, app.ops_rate to gd_ops;

create or replace function app.purge_expired() returns int
language plpgsql volatile security definer set search_path = app, pg_temp as $$
declare _prev text := current_setting('app.studio_id', true); _ret int := 0; claimed int;
begin
  perform set_config('app.studio_id', '', true);
  insert into app.rate_hits (key_hash, window_start, count)
    values (repeat('0', 64), date_bin(interval '5 minutes', now(), timestamptz '2000-01-01 00:00:00+00'), 1)
    on conflict (key_hash, window_start) do nothing;
  get diagnostics claimed = row_count;
  if claimed = 1 then
    delete from app.studios where kind = 'sandbox' and expires_at < now();
    get diagnostics _ret = row_count;
    delete from app.rate_hits where window_start < now() - interval '2 hours';
    delete from app.events where at < now() - interval '30 days';
  end if;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;
reset role;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
