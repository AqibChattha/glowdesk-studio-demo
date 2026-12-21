-- 0011 (ADR-011, the lazy purge). No scheduler, no Actions job with a production
-- credential, no Worker/Cron: demo/start calls purge_expired() before it creates a sandbox, and purge_expired throttles itself
-- in the database. Expired sandboxes linger only until the next visitor; they never count towards the 50-live cap
-- (create_sandbox_studio, last defined in 0007, counts kind = 'sandbox' and expires_at > now()).
--   1. Throttle: the first caller in each 5-minute window (date_bin, epoch 2000-01-01 UTC) claims it by inserting a marker row
--      into rate_hits under the reserved key 64 x '0' (no real key: real keys are SHA-256/HMAC outputs, 'sbx:' + one for
--      sandboxes). ON CONFLICT DO NOTHING on the primary key makes the claim atomic: concurrent callers in the same window get
--      row_count 0 and purge nothing. So at most one purge per 5-minute window.
--   2. The claimer deletes expired sandboxes (their rows go by ON DELETE CASCADE, as in 0004) and returns how many studios went.
--   3. it also deletes rate_hits rows older than 2 hours. Nothing reads them: rate_hit reads this minute and the previous one
--      (0010), create_sandbox_studio this hour (0007), and the markers this 5-minute window. Before 0011 nothing purged rate_hits.
-- Same signature and tenant-reset body shape as 0004's purge_expired (tenant cleared first, restored once, one RETURN), so the definer
-- count (6) and the EXECUTE grant to gd_app are unchanged. gd_fn gets DELETE on rate_hits, its only new privilege.
-- purge_expired stays gd_fn's, so it is replaced AS gd_fn (the ownership block in 0004), like 0010's rate_hit.
set local role gd_owner;
grant delete on app.rate_hits to gd_fn;
reset role;
grant gd_fn to current_user;
grant create on schema app to gd_fn;
set local role gd_fn;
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
  end if;
  perform set_config('app.studio_id', coalesce(_prev, ''), true);
  return _ret;
end $$;
reset role;
revoke create on schema app from gd_fn;
revoke gd_fn from current_user;
